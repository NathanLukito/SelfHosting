"""The numbers behind GET /api/telemetry.

This is the only place in the backend that talks to the phone itself, and it is
written to the rule in docs/API.md: *any field the phone cannot report comes back
null*. The dashboard degrades a missing value gracefully; it cannot degrade a
500. So every probe here is wrapped, every failure returns None, and nothing in
the response ever contains a path, an address or a secret.

Cached for 10 seconds, because the dashboard polls every 15 and three visitors
watching it at once should not mean three battery subprocesses.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import threading
import time
from pathlib import Path

from db import connect, count_requests_today, iso

CACHE_SECONDS = 10
BATTERY_TIMEOUT_SECONDS = 3

# When the process started. "Uptime" here means how long this backend has been
# answering, which is what `sv restart backend` resets and what the console is
# actually reporting on -- not how long Android has been booted.
_STARTED_AT = time.time()

_lock = threading.Lock()
_cache: dict | None = None
_cache_at = 0.0

# Remembered after the first probe so a phone without Termux:API does not pay
# for a failed subprocess every ten seconds for the rest of the day.
_battery_available: bool | None = None


# -------------------------------------------------------------- probes ----

def uptime_seconds() -> int:
    return int(time.time() - _STARTED_AT)


def termux_prefix() -> Path:
    """PREFIX is set by Termux itself; the literal is the fallback for a shell
    that lost its environment (a runit service started oddly, for instance)."""
    prefix = (os.environ.get("PREFIX") or "").strip()
    if prefix and Path(prefix).exists():
        return Path(prefix)
    termux = Path("/data/data/com.termux/files/usr")
    if termux.exists():
        return termux
    # Not on a phone: measure wherever the database lives instead.
    return Path(__file__).resolve().parent


def battery() -> tuple[int | None, bool | None]:
    """(percent, charging) from termux-battery-status, or (None, None).

    termux-battery-status is a shell script from the termux-api package that
    talks to the Termux:API app. Three ways it can be unavailable, all handled:
    the package is not installed (no binary), the app is not installed (the
    script hangs or errors), or it prints something unexpected.
    """
    global _battery_available

    if _battery_available is False:
        return None, None

    binary = shutil.which("termux-battery-status")
    if not binary:
        _battery_available = False
        return None, None

    try:
        completed = subprocess.run(
            [binary],
            capture_output=True,
            text=True,
            timeout=BATTERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (subprocess.TimeoutExpired, OSError):
        # A hang means the Termux:API app is missing. Stop asking.
        _battery_available = False
        return None, None

    if completed.returncode != 0 or not completed.stdout.strip():
        _battery_available = False
        return None, None

    try:
        payload = json.loads(completed.stdout)
    except ValueError:
        _battery_available = False
        return None, None

    _battery_available = True

    percent = payload.get("percentage")
    percent = int(percent) if isinstance(percent, (int, float)) else None
    if percent is not None:
        percent = max(0, min(100, percent))

    # Older termux-api reports plugged/status; newer adds more statuses. Treat
    # anything that is not explicitly discharging as charging, since the phone
    # in this project is meant to live on a charger.
    status = str(payload.get("status") or "").upper()
    plugged = str(payload.get("plugged") or "").upper()
    if status in ("CHARGING", "FULL"):
        charging = True
    elif status in ("DISCHARGING", "NOT_CHARGING"):
        charging = False
    elif plugged:
        charging = plugged != "UNPLUGGED"
    else:
        charging = None

    return percent, charging


def storage() -> tuple[int | None, int | None]:
    """(used_bytes, total_bytes) for the filesystem the server lives on."""
    target = termux_prefix()

    statvfs = getattr(os, "statvfs", None)
    if statvfs is not None:
        try:
            stats = statvfs(str(target))
            # f_frsize is the real block size; f_bsize is advisory.
            block = stats.f_frsize or stats.f_bsize
            total = stats.f_blocks * block
            # f_bavail, not f_bfree: reserved blocks are not space we can use.
            free = stats.f_bavail * block
            if total > 0:
                return max(0, total - free), total
        except (OSError, ValueError, AttributeError):
            pass

    # No statvfs (Windows, where this gets developed) or it failed.
    try:
        usage = shutil.disk_usage(str(target))
        return usage.used, usage.total
    except OSError:
        return None, None


def _posts_published(conn: sqlite3.Connection) -> int | None:
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM posts "
            "WHERE deleted_at IS NULL AND published_at IS NOT NULL"
        ).fetchone()
        return int(row["n"]) if row else 0
    except sqlite3.Error:
        return None


# -------------------------------------------------------------- report ----

def _build() -> dict:
    percent, charging = battery()
    used, total = storage()

    posts = None
    requests = None
    conn = None
    try:
        conn = connect()
        posts = _posts_published(conn)
        requests = count_requests_today(conn)
    except sqlite3.Error:
        pass
    finally:
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass

    return {
        "uptime_seconds": uptime_seconds(),
        "battery_percent": percent,
        "battery_charging": charging,
        "storage_used_bytes": used,
        "storage_total_bytes": total,
        "requests_today": requests,
        "posts_published": posts,
        "server_time": iso(),
    }


def snapshot() -> dict:
    """The cached report. Never raises -- that is the whole point of it."""
    global _cache, _cache_at

    with _lock:
        now = time.monotonic()
        if _cache is not None and (now - _cache_at) < CACHE_SECONDS:
            # server_time and uptime are cheap and visibly live; refresh them so
            # the console's amber values keep ticking between full rebuilds.
            fresh = dict(_cache)
            fresh["uptime_seconds"] = uptime_seconds()
            fresh["server_time"] = iso()
            return fresh

        try:
            _cache = _build()
        except Exception:
            # Something unforeseen: answer with the shape, all nulls, rather
            # than breaking the dashboard.
            _cache = {
                "uptime_seconds": uptime_seconds(),
                "battery_percent": None,
                "battery_charging": None,
                "storage_used_bytes": None,
                "storage_total_bytes": None,
                "requests_today": None,
                "posts_published": None,
                "server_time": iso(),
            }
        _cache_at = now
        return dict(_cache)


def reset_cache() -> None:
    """For tests and for the admin panel after a restart."""
    global _cache, _cache_at, _battery_available
    with _lock:
        _cache = None
        _cache_at = 0.0
        _battery_available = None
