import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from starlette.middleware.gzip import GZipMiddleware

from . import db as dbm
from .config import get_settings
from .routers import auth, exports, master, people, sales, views

log = logging.getLogger("axis")
logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    if len(s.jwt_secret) < 16 or s.jwt_secret == "change-me":
        raise RuntimeError("JWT_SECRET must be set to a long random value (e.g. openssl rand -hex 32).")
    await dbm.init_db()
    if not await dbm.db().users.find_one({"role": "admin"}):
        log.info("No Admin yet: the first person to open the site creates the Admin account.")
    yield
    await dbm.close()


# Writes that don't change anything another screen shows (sign-in, chat, the assistant,
# provider model lists and connection tests) don't bump the change version.
NO_BUMP = ("/api/auth/", "/api/chat", "/api/dm", "/api/assistant/",
           "/api/settings/assistant/models", "/api/settings/assistant/test")


def _bumps(method: str, path: str) -> bool:
    return method not in ("GET", "HEAD", "OPTIONS") and path.startswith("/api/") and not path.startswith(NO_BUMP)


async def bump_version() -> None:
    await dbm.db().meta.update_one({"_id": "version"}, {"$inc": {"v": 1}}, upsert=True)


class VersionMiddleware:
    """After every successful write under /api, bump `meta.version` so clients polling
    GET /api/version know to refetch. The bump happens before the response is sent,
    so a client that refetches on success already sees the new version."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not _bumps(scope["method"], scope["path"]):
            return await self.app(scope, receive, send)

        async def send_wrapper(message):
            if message["type"] == "http.response.start" and message["status"] < 400:
                try:
                    await bump_version()
                except Exception:  # never fail a committed write because the counter could not be bumped
                    log.exception("Could not bump the change version")
            await send(message)

        await self.app(scope, receive, send_wrapper)


app = FastAPI(title="Axis Accounts API", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(VersionMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1000)

for r in (auth.router, views.router, exports.router, exports.statement_router, master.router, sales.router, people.router):
    app.include_router(r, prefix="/api")


@app.get("/api/health")
async def health():
    await dbm.db().command("ping")
    return {"ok": True}
