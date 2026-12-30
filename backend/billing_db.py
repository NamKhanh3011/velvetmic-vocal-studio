"""Thread-safe SQLite billing store for VelvetMic 24-Hour Studio VIP passes."""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "billing.db"
PLAN_NAME_1USD = "24-Hour Unlimited Studio VIP ($1.00)"

_DB_LOCK = threading.Lock()


def _resolve_db_path(db_path: str | os.PathLike[str] | None = None) -> Path:
    path = Path(db_path) if db_path is not None else DEFAULT_DB_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _connect(db_path: str | os.PathLike[str] | None = None) -> sqlite3.Connection:
    path = _resolve_db_path(db_path)
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(db_path: str | os.PathLike[str] | None = None) -> None:
    """Initialize SQLite schema for VIP passes."""
    with _DB_LOCK:
        conn = _connect(db_path)
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS vip_passes (
                    token TEXT PRIMARY KEY,
                    email TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    amount_cents INTEGER NOT NULL,
                    mode TEXT NOT NULL,
                    exports_count INTEGER NOT NULL DEFAULT 0
                )
                """
            )
            conn.commit()
        finally:
            conn.close()


def create_pass(
    email: str = "guest@velvetmic.app",
    amount_cents: int = 100,
    mode: str = "sandbox",
    duration_seconds: int = 86400,
    db_path: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    """Create and persist a new 24-hour Studio VIP pass."""
    clean_email = (email or "guest@velvetmic.app").strip() or "guest@velvetmic.app"
    clean_mode = (mode or "sandbox").strip().lower()
    now = int(time.time())
    duration = max(60, int(duration_seconds))
    expires_at = now + duration
    token = f"vm_{secrets.token_urlsafe(24)}"

    with _DB_LOCK:
        conn = _connect(db_path)
        try:
            conn.execute(
                """
                INSERT INTO vip_passes (token, email, created_at, expires_at, amount_cents, mode, exports_count)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                """,
                (token, clean_email, now, expires_at, int(amount_cents), clean_mode),
            )
            conn.commit()
        finally:
            conn.close()

    return {
        "pass_token": token,
        "expires_at": expires_at,
        "remaining_seconds": duration,
        "email": clean_email,
        "plan": PLAN_NAME_1USD,
        "mode": clean_mode,
        "amount_cents": int(amount_cents),
    }


def verify_pass(
    token: str | None,
    db_path: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    """Validate a VIP pass token and return its live entitlement status."""
    clean_token = (token or "").strip()
    if not clean_token:
        return {
            "valid": False,
            "expires_at": None,
            "remaining_seconds": 0,
            "exports_count": 0,
            "email": "",
        }

    now = int(time.time())
    with _DB_LOCK:
        conn = _connect(db_path)
        try:
            row = conn.execute(
                """
                SELECT token, email, expires_at, exports_count
                FROM vip_passes
                WHERE token = ?
                """,
                (clean_token,),
            ).fetchone()
        finally:
            conn.close()

    if row is None:
        return {
            "valid": False,
            "expires_at": None,
            "remaining_seconds": 0,
            "exports_count": 0,
            "email": "",
        }

    expires_at = int(row["expires_at"])
    remaining = max(0, expires_at - now)
    return {
        "valid": remaining > 0,
        "expires_at": expires_at,
        "remaining_seconds": remaining,
        "exports_count": int(row["exports_count"]),
        "email": str(row["email"]),
    }


def increment_export(
    token: str,
    db_path: str | os.PathLike[str] | None = None,
) -> int:
    """Increment the export counter for a VIP pass and return the updated total."""
    clean_token = (token or "").strip()
    if not clean_token:
        return 0

    with _DB_LOCK:
        conn = _connect(db_path)
        try:
            conn.execute(
                "UPDATE vip_passes SET exports_count = exports_count + 1 WHERE token = ?",
                (clean_token,),
            )
            conn.commit()
            row = conn.execute(
                "SELECT exports_count FROM vip_passes WHERE token = ?",
                (clean_token,),
            ).fetchone()
            return int(row["exports_count"]) if row is not None else 0
        finally:
            conn.close()


def get_stats(db_path: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    """Return aggregate revenue and pass usage statistics."""
    now = int(time.time())
    with _DB_LOCK:
        conn = _connect(db_path)
        try:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_passes,
                    COALESCE(SUM(CASE WHEN expires_at > ? THEN 1 ELSE 0 END), 0) AS active_passes,
                    COALESCE(SUM(amount_cents), 0) AS total_cents,
                    COALESCE(SUM(exports_count), 0) AS total_vip_exports
                FROM vip_passes
                """,
                (now,),
            ).fetchone()
        finally:
            conn.close()

    total_cents = int(row["total_cents"]) if row is not None else 0
    return {
        "total_passes": int(row["total_passes"]) if row is not None else 0,
        "active_passes": int(row["active_passes"]) if row is not None else 0,
        "revenue_usd": round(total_cents / 100.0, 2),
        "total_vip_exports": int(row["total_vip_exports"]) if row is not None else 0,
    }


def verify_webhook_signature(
    payload_bytes: bytes,
    signature_header: str | None,
    secret: str | None,
) -> bool:
    """Verify an HMAC-SHA256 webhook signature using constant-time comparison."""
    if not secret or not signature_header:
        return False
    provided = signature_header.strip()
    if provided.lower().startswith("sha256="):
        provided = provided[7:].strip()
    if not provided:
        return False
    expected = hmac.new(
        secret.encode("utf-8"),
        payload_bytes,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected.lower(), provided.lower())
