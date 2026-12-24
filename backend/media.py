"""Upload handling, storage and serving for images and documents.

Rules from docs/API.md, all enforced here rather than in app.py:

  * 25 MB per file, hard
  * images are re-encoded to WebP, max edge 2000px, with a thumbnail
  * PDFs, office documents and text files are stored byte-for-byte
  * video/* is refused with 415 -- video on this blog is an embed, never an
    upload, because the phone's upload bandwidth is the ceiling for the whole
    site (docs/ARCHITECTURE.md -> Known constraints)

Files live in media/<id>/<filename>, one directory per media row, so a delete is
one rmtree and a filename collision between two uploads is impossible.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
from io import BytesIO
from pathlib import Path

from flask import current_app, send_file
from PIL import Image, ImageOps, UnidentifiedImageError

from db import execute, get_db, iso, query_all, query_one
from errors import ApiError

BACKEND_DIR = Path(__file__).resolve().parent

MAX_UPLOAD_BYTES = 25 * 1024 * 1024        # 25 MB, docs/API.md
MAX_ANIMATED_GIF_BYTES = 10 * 1024 * 1024  # "not gif animation beyond 10 MB"
MAX_EDGE = 2000                            # longest side after re-encoding
THUMB_EDGE = 480
WEBP_QUALITY = 82
THUMB_QUALITY = 70

# A 2000px WebP is ~4 Mpx. This ceiling is well above anything a phone camera
# produces and far below what a decompression bomb needs to exhaust the RAM of a
# device that also has to answer requests.
Image.MAX_IMAGE_PIXELS = 80_000_000

# Images we are willing to decode. Everything is re-encoded to WebP, so this is
# a list of input formats, not of things we serve.
IMAGE_MIMES = {
    "image/jpeg": ".jpg",
    "image/pjpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/bmp": ".bmp",
    "image/tiff": ".tiff",
    "image/avif": ".avif",
    "image/heic": ".heic",
    "image/heif": ".heif",
}

# Documents, stored as uploaded.
DOCUMENT_MIMES = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/csv": ".csv",
    "application/rtf": ".rtf",
    "text/rtf": ".rtf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/vnd.oasis.opendocument.text": ".odt",
    "application/vnd.oasis.opendocument.spreadsheet": ".ods",
    "application/vnd.oasis.opendocument.presentation": ".odp",
}

# Refused outright even if a browser mislabels the MIME type.
EXECUTABLE_EXTENSIONS = {
    ".exe", ".dll", ".so", ".dylib", ".apk", ".aab", ".bat", ".cmd", ".com",
    ".msi", ".scr", ".jar", ".bin", ".deb", ".rpm", ".dmg", ".pkg", ".app",
    ".vbs", ".ps1", ".sh", ".py", ".pl", ".rb", ".php", ".cgi", ".elf", ".run",
}

VIDEO_MESSAGE = (
    "Video is not uploaded to this blog. The phone's upload bandwidth cannot "
    "serve it, so use a video block with a YouTube or Vimeo link instead."
)

_SAFE_NAME = re.compile(r"[^a-z0-9._-]+")
_SERVED_NAME = re.compile(r"^[A-Za-z0-9._-]{1,120}$")


# ---------------------------------------------------------------- paths ----

def media_root() -> Path:
    env = (os.environ.get("MEDIA_ROOT") or "").strip()
    root = Path(env).expanduser() if env else BACKEND_DIR / "media"
    root.mkdir(parents=True, exist_ok=True)
    return root


def media_dir(media_id: int) -> Path:
    return media_root() / str(int(media_id))


def media_url(media_id: int, filename: str) -> str:
    return f"/media/{int(media_id)}/{filename}"


def _safe_stem(original: str) -> str:
    stem = Path(original or "").stem.lower().replace(" ", "-")
    stem = _SAFE_NAME.sub("-", stem).strip("-._")
    stem = re.sub(r"-{2,}", "-", stem)
    return (stem or "file")[:48]


# ------------------------------------------------------------ accepting ----

def _detect_mime(storage) -> str:
    declared = (storage.mimetype or "").split(";")[0].strip().lower()
    if declared:
        return declared
    guess, _ = mimetypes.guess_type(storage.filename or "")
    return (guess or "application/octet-stream").lower()


def _reject_unsupported(mime: str, filename: str) -> None:
    suffix = Path(filename or "").suffix.lower()

    if mime.startswith("video/") or suffix in {
        ".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".3gp", ".wmv", ".flv",
    }:
        raise ApiError(415, "video_not_allowed", VIDEO_MESSAGE)

    if suffix in EXECUTABLE_EXTENSIONS or mime in {
        "application/x-msdownload",
        "application/x-executable",
        "application/vnd.android.package-archive",
        "application/x-sh",
        "application/x-msdos-program",
    }:
        raise ApiError(
            415,
            "file_type_not_allowed",
            "Programs cannot be uploaded. Images, PDFs and documents only.",
        )

    if mime not in IMAGE_MIMES and mime not in DOCUMENT_MIMES:
        raise ApiError(
            415,
            "file_type_not_allowed",
            f"This server does not accept {mime or 'that kind of file'}. "
            "Images, PDFs and documents only.",
        )


def _read_upload(storage) -> bytes:
    """Read the body while holding the 25 MB cap.

    Flask's MAX_CONTENT_LENGTH already rejects an oversized request before we get
    here, but a chunked upload has no Content-Length, so the size is checked
    again against what actually arrived.
    """
    data = storage.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise ApiError(
            413,
            "file_too_large",
            "That file is over the 25 MB limit. Shrink it and try again.",
        )
    if not data:
        raise ApiError(422, "empty_file", "That file is empty.")
    return data


# ------------------------------------------------------------- encoding ----

def _open_image(data: bytes) -> Image.Image:
    try:
        image = Image.open(BytesIO(data))
        image.load()
    except Image.DecompressionBombError:
        raise ApiError(
            422,
            "image_too_large",
            "That image has too many pixels to process on the phone.",
        )
    except (UnidentifiedImageError, OSError, ValueError):
        raise ApiError(
            422,
            "image_unreadable",
            "That image could not be read. Try exporting it as a JPEG or PNG.",
        )
    return image


def _flatten(image: Image.Image) -> Image.Image:
    """Normalise to something WebP can always write, keeping transparency."""
    if image.mode in ("RGBA", "LA"):
        return image.convert("RGBA")
    if image.mode == "P":
        return image.convert("RGBA" if "transparency" in image.info else "RGB")
    if image.mode in ("RGB", "L"):
        return image.convert("RGB")
    return image.convert("RGB")


def _encode_image(data: bytes, directory: Path, stem: str) -> dict:
    """Re-encode to WebP at max edge 2000 plus a thumbnail.

    Re-encoding is also how metadata gets stripped: the output is written from
    pixels, so EXIF -- including GPS coordinates from a phone camera -- does not
    survive the round trip. Orientation is applied first so the image still looks
    the right way up.
    """
    image = _open_image(data)

    is_animated = bool(getattr(image, "is_animated", False) and image.n_frames > 1)
    if is_animated:
        # Animated GIFs are kept as-is: re-encoding animation on a phone is slow
        # and lossy, and the contract caps them at 10 MB instead.
        if len(data) > MAX_ANIMATED_GIF_BYTES:
            raise ApiError(
                413,
                "file_too_large",
                "Animated images are capped at 10 MB. Shorten it or export a still.",
            )
        width, height = image.size
        filename = f"{stem}.gif"
        (directory / filename).write_bytes(data)
        thumb_name = _write_thumb(image, directory)
        return {
            "filename": filename,
            "thumb_filename": thumb_name,
            "mime": "image/gif",
            "bytes": len(data),
            "width": width,
            "height": height,
        }

    image = ImageOps.exif_transpose(image) or image
    image = _flatten(image)
    image.thumbnail((MAX_EDGE, MAX_EDGE), Image.LANCZOS)

    filename = f"{stem}.webp"
    path = directory / filename
    image.save(path, "WEBP", quality=WEBP_QUALITY, method=4)

    thumb_name = _write_thumb(image, directory)
    return {
        "filename": filename,
        "thumb_filename": thumb_name,
        "mime": "image/webp",
        "bytes": path.stat().st_size,
        "width": image.width,
        "height": image.height,
    }


def _write_thumb(image: Image.Image, directory: Path) -> str | None:
    """A small WebP for lists and the editor's media picker."""
    try:
        thumb = image.copy()
        if getattr(thumb, "is_animated", False):
            thumb.seek(0)
        thumb = _flatten(thumb)
        thumb.thumbnail((THUMB_EDGE, THUMB_EDGE), Image.LANCZOS)
        thumb.save(directory / "thumb.webp", "WEBP", quality=THUMB_QUALITY, method=4)
        return "thumb.webp"
    except Exception:
        # A missing thumbnail is a cosmetic problem; a failed upload is not.
        current_app.logger.warning("thumbnail generation failed")
        return None


def _store_document(data: bytes, directory: Path, stem: str, mime: str) -> dict:
    suffix = DOCUMENT_MIMES.get(mime, "")
    filename = f"{stem}{suffix}" if suffix else stem
    (directory / filename).write_bytes(data)
    return {
        "filename": filename,
        "thumb_filename": None,
        "mime": mime,
        "bytes": len(data),
        "width": None,
        "height": None,
    }


# --------------------------------------------------------------- public ----

def row_to_json(row) -> dict:
    return {
        "id": row["id"],
        "url": media_url(row["id"], row["filename"]),
        "thumb_url": (
            media_url(row["id"], row["thumb_filename"]) if row["thumb_filename"] else None
        ),
        "mime": row["mime"],
        "bytes": row["bytes"],
        "width": row["width"],
        "height": row["height"],
    }


def save_upload(storage) -> dict:
    """Validate, encode and record one uploaded file. Returns the API shape."""
    mime = _detect_mime(storage)
    filename = storage.filename or ""
    _reject_unsupported(mime, filename)
    data = _read_upload(storage)

    stem = _safe_stem(filename)
    conn = get_db()

    # The row is created first because the id is the directory name. If encoding
    # then fails, the row and the directory are both removed, so a failed upload
    # leaves nothing behind.
    cursor = conn.execute(
        "INSERT INTO media (filename, mime, bytes, original_name, created_at) "
        "VALUES ('', ?, 0, ?, ?)",
        (mime, filename[:200], iso()),
    )
    media_id = int(cursor.lastrowid)
    directory = media_dir(media_id)
    directory.mkdir(parents=True, exist_ok=True)

    try:
        if mime in IMAGE_MIMES:
            info = _encode_image(data, directory, stem)
        else:
            info = _store_document(data, directory, stem, mime)

        conn.execute(
            "UPDATE media SET filename = ?, thumb_filename = ?, mime = ?, bytes = ?, "
            "width = ?, height = ? WHERE id = ?",
            (
                info["filename"],
                info["thumb_filename"],
                info["mime"],
                info["bytes"],
                info["width"],
                info["height"],
                media_id,
            ),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        try:
            conn.execute("DELETE FROM media WHERE id = ?", (media_id,))
            conn.commit()
        except Exception:
            pass
        shutil.rmtree(directory, ignore_errors=True)
        raise

    return {
        "id": media_id,
        "url": media_url(media_id, info["filename"]),
        "thumb_url": (
            media_url(media_id, info["thumb_filename"]) if info["thumb_filename"] else None
        ),
        "mime": info["mime"],
        "bytes": info["bytes"],
        "width": info["width"],
        "height": info["height"],
    }


def serve(media_id: int, filename: str):
    """GET /media/:id/:filename -- public, cached hard, range-capable.

    send_file(conditional=True) is what provides Range and If-None-Match
    handling, which is what makes a PDF seekable and keeps re-downloads cheap.
    The URL is immutable by construction: re-encoding never reuses an id, so a
    one-year immutable cache is safe.
    """
    if not _SERVED_NAME.match(filename or ""):
        raise ApiError(404, "not_found", "That file is not here.")

    directory = media_dir(media_id)
    path = (directory / filename).resolve()
    # Defence in depth: the regex already forbids separators and dot-dot.
    if not str(path).startswith(str(directory.resolve())) or not path.is_file():
        raise ApiError(404, "not_found", "That file is not here.")

    row = query_one(
        "SELECT mime, filename, thumb_filename FROM media WHERE id = ? AND deleted_at IS NULL",
        (media_id,),
    )
    if row is None:
        raise ApiError(404, "not_found", "That file is not here.")

    mimetype = "image/webp" if filename == row["thumb_filename"] else row["mime"]
    response = send_file(
        path,
        mimetype=mimetype,
        conditional=True,            # Range + If-Range + If-None-Match
        max_age=31536000,
    )
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    response.headers["Accept-Ranges"] = "bytes"
    # Documents open in a tab rather than downloading silently; the filename is
    # quoted so a comma or a space in it cannot split the header.
    if not row["mime"].startswith("image/"):
        response.headers["Content-Disposition"] = f'inline; filename="{filename}"'
    # Served media is never HTML, but a sniffing browser is not worth the risk.
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def collect_media_ids(blocks) -> set[int]:
    """Every media_id referenced anywhere in a blocks array."""
    found: set[int] = set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "media_id" and isinstance(value, (int, str)):
                    try:
                        found.add(int(value))
                    except (TypeError, ValueError):
                        pass
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(blocks)
    return found


def references_to(media_id: int) -> list[str]:
    """Titles of live posts that still use this media, for the 422 message."""

    rows = query_all(
        "SELECT id, title, blocks, cover_media_id FROM posts WHERE deleted_at IS NULL"
    )
    using: list[str] = []
    for row in rows:
        if row["cover_media_id"] == media_id:
            using.append(row["title"] or f"post {row['id']}")
            continue
        try:
            blocks = json.loads(row["blocks"] or "[]")
        except (ValueError, TypeError):
            continue
        if media_id in collect_media_ids(blocks):
            using.append(row["title"] or f"post {row['id']}")
    return using


def delete(media_id: int) -> None:
    """Soft-delete the row and remove the files. 422 while still referenced."""
    row = query_one(
        "SELECT id FROM media WHERE id = ? AND deleted_at IS NULL", (media_id,)
    )
    if row is None:
        raise ApiError(404, "not_found", "That file is not here.")

    used_by = references_to(media_id)
    if used_by:
        shown = ", ".join(used_by[:3])
        raise ApiError(
            422,
            "media_in_use",
            f"That file is still used by {shown}. Remove it from the post first.",
        )

    execute("UPDATE media SET deleted_at = ? WHERE id = ?", (iso(), media_id))
    execute("UPDATE posts SET cover_media_id = NULL WHERE cover_media_id = ?", (media_id,))
    get_db().commit()
    shutil.rmtree(media_dir(media_id), ignore_errors=True)


def serve_canonical(media_id: int, variant: str = "full"):
    """GET /media/:id and /media/:id/thumb -- reference media by id alone.

    Post blocks store only `media_id`, never the stored filename, so a client
    rendering a block has no way to build the canonical /media/:id/:filename
    URL. Rather than leak filenames into every block, resolve the name here and
    serve the same bytes. The id-only form is what blocks use; the named form
    stays the canonical, hard-cached URL for covers and direct links.
    """
    row = query_one(
        "SELECT filename, thumb_filename FROM media WHERE id = ? AND deleted_at IS NULL",
        (media_id,),
    )
    if row is None:
        raise ApiError(404, "not_found", "That file is not here.")

    name = row["thumb_filename"] if variant == "thumb" else row["filename"]
    # Not every file has a thumbnail (PDFs, documents) - fall back to the real
    # file so a thumb URL never dead-ends.
    if not name:
        name = row["filename"]
    return serve(media_id, name)
