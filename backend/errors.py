"""The one error shape in docs/API.md, and the exception that produces it.

    {"error": {"code": "slug", "message": "human text"}}

The message is shown to a visitor, so it follows docs/DESIGN.md's voice: plain,
active, says what broke and what to do next. Codes are stable slugs the frontend
can branch on; messages are not.
"""

from __future__ import annotations

from flask import jsonify


class ApiError(Exception):
    """Raised anywhere; turned into the contract's error envelope in app.py."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after

    def response(self):
        return error_response(self.status, self.code, self.message, self.retry_after)


def error_response(status: int, code: str, message: str, retry_after: int | None = None):
    resp = jsonify({"error": {"code": code, "message": message}})
    resp.status_code = status
    if retry_after is not None:
        resp.headers["Retry-After"] = str(max(1, int(retry_after)))
    return resp
