"""Password hashing and session tokens."""
from __future__ import annotations

import hashlib
import hmac
import re
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt

_LEGACY_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def hash_password(password: str, legacy: bool = False) -> str:
    """bcrypt, or the old app's unsalted SHA-256 while it still shares the database."""
    if legacy:
        return hashlib.sha256(password.encode("utf-8")).hexdigest()
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("ascii")


def is_legacy_hash(stored: str) -> bool:
    """The original app stored unsalted SHA-256 hex digests."""
    return bool(stored) and bool(_LEGACY_SHA256.match(stored))


def verify_password(password: str, stored: str) -> bool:
    if not stored:
        return False
    if is_legacy_hash(stored):
        digest = hashlib.sha256(password.encode("utf-8")).hexdigest()
        return hmac.compare_digest(digest, stored)
    try:
        return bcrypt.checkpw(password.encode("utf-8"), stored.encode("ascii"))
    except ValueError:
        return False


def validate_new_password(password: str) -> str | None:
    """Returns an error message, or None if acceptable. Applies to new passwords only."""
    if len(password) < 8:
        return "Password must be at least 8 characters."
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        return "Password must contain letters and numbers."
    return None


def password_version(password_hash: str) -> str:
    """Short fingerprint of the stored hash. Tokens carry it, so changing or
    resetting a password signs out every existing session of that user."""
    return hashlib.sha256((password_hash or "").encode("utf-8")).hexdigest()[:16]


def create_token(user: dict, secret: str, minutes: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": str(user["id"]), "username": user["username"], "role": user.get("role", "User"),
               "pwv": password_version(user.get("password_hash", "")),
               "iat": now, "exp": now + timedelta(minutes=minutes)}
    return jwt.encode(payload, secret, algorithm="HS256")


def decode_token(token: str, secret: str) -> dict:
    return jwt.decode(token, secret, algorithms=["HS256"])
