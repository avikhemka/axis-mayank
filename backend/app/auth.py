import asyncio
import time

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request

from .config import get_settings
from .db import db

ROLE_NAMES = {"admin": "Admin", "head": "Head of Accounts", "acct": "Accountant"}


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode()[:72], bcrypt.gensalt()).decode()


def check_password(pw: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode()[:72], hashed.encode())
    except ValueError:
        return False


async def hash_password_async(pw: str) -> str:
    """hash_password off the event loop: bcrypt takes ~0.2 s of CPU and would stall every other request."""
    return await asyncio.to_thread(hash_password, pw)


async def check_password_async(pw: str, hashed: str) -> bool:
    """check_password off the event loop (see hash_password_async)."""
    return await asyncio.to_thread(check_password, pw, hashed)


def make_token(uid: str, token_version: int) -> str:
    s = get_settings()
    payload = {"sub": uid, "tv": token_version, "exp": int(time.time()) + s.jwt_ttl_hours * 3600}
    return jwt.encode(payload, s.jwt_secret, algorithm="HS256")


class Me:
    """The signed-in user, with their effective permissions."""

    def __init__(self, doc: dict):
        self.id: str = doc["_id"]
        self.username: str = doc["username"]
        self.status: str = doc.get("status", "pending")
        self.role: str = doc.get("role") or doc.get("designation") or "acct"
        self.designation: str = doc.get("designation", "acct")
        self.must_change_password: bool = bool(doc.get("mustChangePassword"))

    @property
    def approved(self) -> bool:
        return self.status == "approved"

    @property
    def is_admin(self) -> bool:
        return self.approved and self.role == "admin"

    @property
    def is_approver(self) -> bool:
        return self.approved and self.role in ("admin", "head")

    def public(self) -> dict:
        return {
            "id": self.id, "username": self.username, "status": self.status,
            "role": self.role if self.approved else None, "designation": self.designation,
            "roleName": ROLE_NAMES.get(self.role, "Accountant") if self.approved else "Not approved",
            "isAdmin": self.is_admin, "isApprover": self.is_approver,
            "mustChangePassword": self.must_change_password,
        }


async def current_user(request: Request) -> Me:
    s = get_settings()
    token = request.cookies.get(s.cookie_name)
    if not token:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            token = auth[7:]
    if not token:
        raise HTTPException(401, "Sign in to continue.")
    try:
        payload = jwt.decode(token, s.jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Your session has expired. Sign in again.")
    doc = await db().users.find_one({"_id": payload.get("sub")})
    if not doc or doc.get("tokenVersion", 0) != payload.get("tv"):
        raise HTTPException(401, "Your session has expired. Sign in again.")
    return Me(doc)


async def approved_user(me: Me = Depends(current_user)) -> Me:
    if not me.approved:
        raise HTTPException(403, "The Admin has to approve your access first.")
    if me.must_change_password:
        raise HTTPException(403, "Choose a new password before continuing.")
    return me


async def approver(me: Me = Depends(approved_user)) -> Me:
    if not me.is_approver:
        raise HTTPException(403, "Only the Head of Accounts or the Admin can do this.")
    return me


async def admin(me: Me = Depends(approved_user)) -> Me:
    if not me.is_admin:
        raise HTTPException(403, "Only the Admin can do this.")
    return me
