import hmac
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pymongo.errors import DuplicateKeyError

from ..auth import Me, check_password_async, current_user, hash_password_async, make_token
from ..config import get_settings
from ..db import db, new_id, now_ms
from ..schemas import LoginIn, PasswordIn, RegisterIn, SetupIn

router = APIRouter(prefix="/auth", tags=["auth"])


def _secure(request: Request) -> bool:
    # uvicorn --proxy-headers turns X-Forwarded-Proto: https into an https scheme.
    return get_settings().cookie_secure or request.url.scheme == "https"


def _set_cookie(request: Request, resp: Response, token: str) -> None:
    s = get_settings()
    resp.set_cookie(s.cookie_name, token, httponly=True, samesite="lax", secure=_secure(request),
                    max_age=s.jwt_ttl_hours * 3600, path="/")


async def _user_doc(username: str, password: str, **extra) -> dict:
    return {"_id": new_id("u_"), "username": username, "username_lc": username.lower(),
            "password_hash": await hash_password_async(password), "requestedAt": now_ms(), "tokenVersion": 0,
            **extra}


async def _insert_user(doc: dict) -> None:
    try:
        await db().users.insert_one(doc)
    except DuplicateKeyError as e:
        if "one_admin" in str(e):
            raise HTTPException(409, "Axis Accounts already has an Admin. Sign in or request access.")
        raise HTTPException(409, "That username is taken. Choose another.")


# ---------- first run ----------
@router.get("/setup")
async def setup_status():
    """Whether this is a fresh install that still needs its Admin account."""
    has_admin = await db().users.find_one({"role": "admin"}, {"_id": 1}) is not None
    return {"needsSetup": not has_admin, "codeRequired": bool(get_settings().setup_code)}


@router.post("/setup")
async def setup(body: SetupIn, request: Request, resp: Response):
    """Create the first account. It becomes the Admin; nobody else ever can this way."""
    if await db().users.find_one({"role": "admin"}, {"_id": 1}):
        raise HTTPException(409, "Axis Accounts already has an Admin. Sign in or request access.")
    code = get_settings().setup_code
    if code and not hmac.compare_digest(body.setupCode.encode(), code.encode()):
        raise HTTPException(403, "The setup code is not right.")
    doc = await _user_doc(body.username, body.password, designation="head", status="approved", role="admin")
    await _insert_user(doc)  # the one_admin unique index settles a race between two people
    _set_cookie(request, resp, make_token(doc["_id"], 0))
    return Me(doc).public()


# ---------- accounts ----------
@router.post("/register")
async def register(body: RegisterIn, request: Request, resp: Response):
    """Request access. The account stays 'pending' until the Admin approves it."""
    if not await db().users.find_one({"role": "admin"}, {"_id": 1}):
        raise HTTPException(409, "Axis Accounts has not been set up yet. Create the Admin account first.")
    doc = await _user_doc(body.username, body.password, designation=body.designation, status="pending", role=None)
    await _insert_user(doc)
    _set_cookie(request, resp, make_token(doc["_id"], 0))
    return Me(doc).public()


@router.post("/login")
async def login(body: LoginIn, request: Request, resp: Response):
    s = get_settings()
    key = body.username.lower()
    failures = db().login_failures
    if await failures.count_documents({"key": key}) >= s.login_max_failures:
        raise HTTPException(429, "Too many failed sign-ins for this username. Try again in 15 minutes, "
                                 "or ask the Admin to reset your password.")
    doc = await db().users.find_one({"username_lc": key})
    if not doc or not await check_password_async(body.password, doc["password_hash"]):
        await failures.insert_one({"key": key, "at": datetime.now(timezone.utc)})
        raise HTTPException(401, "Wrong username or password.")
    await failures.delete_many({"key": key})
    _set_cookie(request, resp, make_token(doc["_id"], doc.get("tokenVersion", 0)))
    return Me(doc).public()


@router.post("/logout")
async def logout(resp: Response):
    resp.delete_cookie(get_settings().cookie_name, path="/")
    return {"ok": True}


@router.get("/me")
async def me(me: Me = Depends(current_user)):
    return me.public()


@router.post("/password")
async def change_password(body: PasswordIn, request: Request, resp: Response, me: Me = Depends(current_user)):
    doc = await db().users.find_one({"_id": me.id})
    if not await check_password_async(body.current, doc["password_hash"]):
        raise HTTPException(400, "Your current password is not right.")
    if body.current == body.new:
        raise HTTPException(400, "Choose a password different from the current one.")
    tv = doc.get("tokenVersion", 0) + 1  # signs out every other session
    await db().users.update_one({"_id": me.id}, {"$set": {
        "password_hash": await hash_password_async(body.new), "tokenVersion": tv, "mustChangePassword": False}})
    _set_cookie(request, resp, make_token(me.id, tv))
    return {"ok": True}
