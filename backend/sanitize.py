"""Server-side HTML sanitiser for `paragraph` blocks.

docs/API.md allows exactly this subset inside a paragraph block's `html`:

    b  i  em  strong  a  code  br

Written by hand on purpose. bleach pulls in html5lib, which is one more thing to
compile and keep working on a phone, and the allowlist here is six tags long --
a dependency for that is not a good trade.

How it works: HTMLParser is the tokeniser, and nothing is ever passed through.
Text is re-escaped, allowed tags are re-emitted from scratch with only the
attributes we decided on, disallowed tags are unwrapped (their text survives,
the tag does not), and a short list of tags has its *contents* dropped as well,
because the text inside a <script> is code, not prose.

The sanitiser is the only thing that writes paragraph HTML into the database, so
anything it does not emit cannot reach a reader.
"""

from __future__ import annotations

from html import escape
from html.parser import HTMLParser

# Tags that survive, with the attributes each is allowed to keep.
ALLOWED: dict[str, frozenset[str]] = {
    "b": frozenset(),
    "i": frozenset(),
    "em": frozenset(),
    "strong": frozenset(),
    "code": frozenset(),
    "a": frozenset({"href"}),
    "br": frozenset(),
}

VOID = frozenset({"br"})

# Unwrapped tags keep their text. These do not: their content is not prose.
DROP_CONTENT = frozenset(
    {
        "script", "style", "template", "iframe", "object", "embed", "applet",
        "noscript", "svg", "math", "frame", "frameset", "title", "head", "base",
    }
)

# Only these URL shapes may appear in an href. Everything else -- javascript:,
# data:, vbscript:, and anything we simply did not think about -- loses the
# attribute, leaving a plain <a> that is inert.
SAFE_URL_PREFIXES = ("http://", "https://", "mailto:", "/", "#")

MAX_DEPTH = 12
MAX_OUTPUT = 20000


class _Sanitiser(HTMLParser):
    def __init__(self) -> None:
        # convert_charrefs makes the parser hand us already-decoded text, so
        # there is exactly one place (_text) where escaping happens.
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.open_tags: list[str] = []
        self.suppress = 0          # depth inside a DROP_CONTENT element

    # -- emitting ---------------------------------------------------------

    def _emit(self, chunk: str) -> None:
        if self.suppress:
            return
        self.out.append(chunk)

    def _text(self, data: str) -> None:
        self._emit(escape(data, quote=False))

    # -- attributes -------------------------------------------------------

    @staticmethod
    def _safe_href(value):
        if not value:
            return None
        # Strip the characters browsers ignore when resolving a scheme, which is
        # how a "java<TAB>script:" URL gets past naive checks.
        cleaned = "".join(
            c for c in value if c.isprintable() and c not in "\t\r\n"
        ).strip()
        if not cleaned:
            return None
        lowered = cleaned.lower()
        if lowered.startswith("//"):     # protocol-relative: not in the list
            return None
        if not lowered.startswith(SAFE_URL_PREFIXES):
            return None
        return cleaned

    def _attrs_for(self, tag, attrs):
        allowed = ALLOWED[tag]
        if not allowed:
            return ""
        rendered: list[str] = []
        seen: set[str] = set()
        for name, value in attrs:
            name = (name or "").lower()
            if name not in allowed or name in seen:
                continue
            seen.add(name)
            if name == "href":
                href = self._safe_href(value)
                if href is None:
                    continue
                rendered.append('href="' + escape(href, quote=True) + '"')
        if tag == "a" and rendered:
            # Not in the contract, but harmless to the frontend and the right
            # default for an outbound link.
            rendered.append('rel="noopener noreferrer"')
        return (" " + " ".join(rendered)) if rendered else ""

    # -- HTMLParser hooks -------------------------------------------------

    def handle_starttag(self, tag, attrs) -> None:
        tag = tag.lower()
        if tag in DROP_CONTENT:
            self.suppress += 1
            return
        if self.suppress or tag not in ALLOWED:
            return                      # unwrap: the text inside still comes
        if tag in VOID:
            self._emit("<br>")
            return
        if len(self.open_tags) >= MAX_DEPTH:
            return
        self._emit("<" + tag + self._attrs_for(tag, attrs) + ">")
        self.open_tags.append(tag)

    def handle_startendtag(self, tag, attrs) -> None:
        tag = tag.lower()
        if self.suppress:
            return
        if tag in VOID:
            self._emit("<br>")
        elif tag in ALLOWED and tag not in DROP_CONTENT:
            self._emit("<" + tag + self._attrs_for(tag, attrs) + "></" + tag + ">")

    def handle_endtag(self, tag) -> None:
        tag = tag.lower()
        if tag in DROP_CONTENT:
            self.suppress = max(0, self.suppress - 1)
            return
        if self.suppress or tag not in ALLOWED or tag in VOID:
            return
        if tag not in self.open_tags:
            return                      # stray close tag
        # Close anything left open inside it, innermost first, so the output is
        # always balanced even when the input was not.
        while self.open_tags:
            open_tag = self.open_tags.pop()
            self._emit("</" + open_tag + ">")
            if open_tag == tag:
                break

    def handle_data(self, data) -> None:
        self._text(data)

    # Comments, doctypes and processing instructions carry nothing a reader
    # needs, and conditional comments are an old XSS vector. Drop them.
    def handle_comment(self, data) -> None:
        pass

    def handle_decl(self, decl) -> None:
        pass

    def handle_pi(self, data) -> None:
        pass

    def unknown_decl(self, data) -> None:
        pass

    def result(self) -> str:
        while self.open_tags:
            self.out.append("</" + self.open_tags.pop() + ">")
        return "".join(self.out)


def sanitize_html(value) -> str:
    """Return `value` reduced to the allowed subset. Never raises."""
    if not isinstance(value, str) or not value.strip():
        return ""
    parser = _Sanitiser()
    try:
        parser.feed(value[: MAX_OUTPUT * 2])
        parser.close()
    except Exception:
        # A parser failure must not become a 500 on autosave; fall back to the
        # safest possible reading of the input, which is "it was all text".
        return escape(value[:MAX_OUTPUT], quote=False)
    return parser.result()[:MAX_OUTPUT]


def safe_url(value, allow_relative: bool = True):
    """The same URL check the sanitiser applies to href, for block fields.

    `card.href`, `carousel.slides[].href` and `video.url` are rendered as links
    by the frontend, so they get the same treatment as a link inside a
    paragraph: anything that is not an http(s), mailto, root-relative or
    fragment URL comes back as None and the field is dropped.
    """
    if not isinstance(value, str):
        return None
    url = _Sanitiser._safe_href(value)
    if url is None:
        return None
    if not allow_relative and url.startswith(("/", "#")):
        return None
    return url[:2000]


class _Strip(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data) -> None:
        self.parts.append(data)


def strip_tags(value, limit: int = 4000) -> str:
    """Plain text with every tag removed -- used for reading-time word counts."""
    if not isinstance(value, str):
        return ""
    stripper = _Strip()
    try:
        stripper.feed(value[:limit])
        stripper.close()
    except Exception:
        return value[:limit]
    return " ".join("".join(stripper.parts).split())
