"""Settings read from environment variables (Vercel > Project > Settings > Environment Variables)."""
import os
from dataclasses import dataclass, field


def _flag(name: str, default: str) -> bool:
    return os.environ.get(name, default).strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    supabase_url: str = field(default_factory=lambda: os.environ.get("SUPABASE_URL", ""))
    # Service-role key: server side only, never sent to the browser.
    supabase_key: str = field(default_factory=lambda: os.environ.get("SUPABASE_SERVICE_KEY", ""))
    jwt_secret: str = field(default_factory=lambda: os.environ.get("JWT_SECRET", ""))
    # Encrypts SAP communication-user passwords stored in the database.
    sap_secret: str = field(default_factory=lambda: os.environ.get("SAP_SECRET_KEY", ""))
    session_minutes: int = field(default_factory=lambda: int(os.environ.get("SESSION_MINUTES", "480")))
    max_failed_logins: int = field(default_factory=lambda: int(os.environ.get("MAX_FAILED_LOGINS", "5")))
    # While the old app still runs against the same database, passwords must stay in its
    # SHA-256 format. Set LEGACY_COMPAT=0 at cutover: new passwords then use bcrypt and
    # old hashes are upgraded silently at the next login.
    legacy_compat: bool = field(default_factory=lambda: _flag("LEGACY_COMPAT", "1"))
    # Vercel caps request bodies at 4.5 MB (compressed bodies count compressed).
    max_body_mb: float = field(default_factory=lambda: float(os.environ.get("MAX_BODY_MB", "4.4")))
    cors_origins: tuple[str, ...] = field(default_factory=lambda: tuple(
        o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()))


settings = Settings()
