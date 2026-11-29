from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    mongo_url: str = "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true"
    mongo_db: str = "axis"

    # Signs sessions and encrypts stored provider API keys. Changing it signs
    # everyone out and means the assistant's API key has to be entered again.
    jwt_secret: str = ""
    jwt_ttl_hours: int = 12
    # Cookies are marked Secure automatically when the request came in over HTTPS
    # (X-Forwarded-Proto from your TLS proxy). Set true to force it.
    cookie_secure: bool = False
    cookie_name: str = "axis_session"

    # Optional. When set, creating the first (Admin) account also asks for this code,
    # so nobody who finds a fresh deployment first can claim it.
    setup_code: str = ""

    # Failed sign-ins allowed per username in 15 minutes before it is locked for 15 minutes.
    login_max_failures: int = 10

    company_name: str = "Axis Industry"
    currency_label: str = "Rs (Nepali rupees)"


@lru_cache
def get_settings() -> Settings:
    return Settings()
