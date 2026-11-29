import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import db as dbm
from .config import get_settings
from .routers import auth, data, master, people, sales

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


app = FastAPI(title="Axis Accounts API", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")

for r in (auth.router, data.router, master.router, sales.router, people.router):
    app.include_router(r, prefix="/api")


@app.get("/api/health")
async def health():
    await dbm.db().command("ping")
    return {"ok": True}
