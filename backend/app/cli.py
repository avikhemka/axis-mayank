"""Admin tasks run inside the backend container.

    docker compose exec backend python -m app.cli reset-password <username>
    docker compose exec backend python -m app.cli list-users
"""
import asyncio
import sys

from . import db as dbm
from .auth import hash_password
from .routers.people import temp_password


async def reset_password(username: str) -> int:
    users = dbm.db().users
    u = await users.find_one({"username_lc": username.lower()})
    if not u:
        print(f"No account called {username!r}. Run list-users to see them.")
        return 1
    pw = temp_password()
    await users.update_one({"_id": u["_id"]}, {"$set": {"password_hash": hash_password(pw), "mustChangePassword": True},
                                               "$inc": {"tokenVersion": 1}})
    await dbm.db().login_failures.delete_many({"key": u["username_lc"]})
    print(f"New one-time password for {u['username']}: {pw}")
    print("They will be asked to choose their own password when they sign in.")
    return 0


async def list_users() -> int:
    async for u in dbm.db().users.find().sort("requestedAt", 1):
        print(f"{u['username']:<30} {u.get('role') or '-':<6} {u.get('status')}")
    return 0


async def main(argv: list[str]) -> int:
    try:
        if len(argv) == 2 and argv[0] == "reset-password":
            return await reset_password(argv[1])
        if argv == ["list-users"]:
            return await list_users()
        print(__doc__)
        return 2
    finally:
        await dbm.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
