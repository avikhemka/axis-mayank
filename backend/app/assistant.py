"""The @axis chat assistant: provider settings (kept in MongoDB) and model calls.

Anthropic is called through its own SDK. OpenRouter, OpenAI and any other
OpenAI-compatible service (Groq, Together, Mistral, Gemini's OpenAI endpoint,
a local Ollama or vLLM, ...) go through the OpenAI SDK with a base URL.
"""
import base64
import hashlib
import logging
import re

import anthropic
import openai
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException

from .config import get_settings
from .db import db, now_ms

log = logging.getLogger("axis")

PROVIDERS = {
    "anthropic": {"name": "Anthropic", "baseUrl": ""},
    "openrouter": {"name": "OpenRouter", "baseUrl": "https://openrouter.ai/api/v1"},
    "openai": {"name": "OpenAI", "baseUrl": "https://api.openai.com/v1"},
    "custom": {"name": "Other (OpenAI-compatible)", "baseUrl": ""},
}
TIMEOUT = 90.0
# Anthropic models that take the server-side refusal fallback and the low-effort setting.
_ANTHROPIC_FALLBACK_MODELS = {"claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}


# ---------- stored settings ----------
def _fernet() -> Fernet:
    digest = hashlib.sha256(("axis-assistant-key:" + get_settings().jwt_secret).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(key: str) -> str:
    return _fernet().encrypt(key.encode()).decode()


def decrypt(token: str) -> str | None:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return None  # JWT_SECRET changed since the key was saved


async def load() -> dict:
    return await db().settings.find_one({"_id": "assistant"}) or {}


def public(cfg: dict) -> dict:
    """Settings as the Admin sees them. The API key itself never leaves the server."""
    key_ok = bool(cfg.get("apiKeyEnc")) and decrypt(cfg["apiKeyEnc"]) is not None
    return {
        "provider": cfg.get("provider", "openrouter"), "baseUrl": cfg.get("baseUrl", ""),
        "model": cfg.get("model", ""), "enabled": bool(cfg.get("enabled")),
        "hasKey": key_ok, "keyHint": cfg.get("keyHint", "") if key_ok else "",
        "keyUnreadable": bool(cfg.get("apiKeyEnc")) and not key_ok,
        "updatedAt": cfg.get("updatedAt"), "providers": PROVIDERS,
    }


def is_ready(cfg: dict) -> bool:
    p = public(cfg)
    return p["enabled"] and p["hasKey"] and bool(p["model"])


async def save(provider: str, base_url: str, model: str, api_key: str, enabled: bool, by: str) -> dict:
    cfg = await load()
    upd = {"provider": provider, "baseUrl": _base_url(provider, base_url), "model": model,
           "enabled": enabled, "updatedBy": by, "updatedAt": now_ms()}
    if api_key:
        upd["apiKeyEnc"] = encrypt(api_key)
        upd["keyHint"] = "…" + api_key[-4:] if len(api_key) > 8 else "set"
    elif cfg.get("provider") != provider:
        raise HTTPException(400, "Enter the API key for the new provider.")
    await db().settings.update_one({"_id": "assistant"}, {"$set": upd}, upsert=True)
    return public(await load())


def _base_url(provider: str, base_url: str) -> str:
    if provider == "custom":
        if not base_url.startswith(("http://", "https://")):
            raise HTTPException(400, "Enter the provider's base URL, for example http://ollama:11434/v1.")
        return base_url.rstrip("/")
    return PROVIDERS[provider]["baseUrl"]


async def resolve(provider: str, base_url: str, api_key: str) -> tuple[str, str]:
    """(base_url, api_key) for a request, falling back to the saved key when none is typed."""
    url = _base_url(provider, base_url)
    if api_key:
        return url, api_key
    cfg = await load()
    if cfg.get("provider") == provider and cfg.get("apiKeyEnc"):
        key = decrypt(cfg["apiKeyEnc"])
        if key:
            return url, key
    raise HTTPException(400, "Enter the provider's API key.")


# ---------- provider calls ----------
def _err(e: Exception) -> HTTPException:
    if isinstance(e, (anthropic.AuthenticationError, openai.AuthenticationError)):
        return HTTPException(400, "The provider rejected the API key.")
    if isinstance(e, (anthropic.NotFoundError, openai.NotFoundError)):
        return HTTPException(400, "The provider does not know that model. Pick one from the list.")
    if isinstance(e, (anthropic.BadRequestError, openai.BadRequestError)):
        detail = e.body.get("error", {}).get("message") if isinstance(e.body, dict) and isinstance(e.body.get("error"), dict) else None
        msg = re.sub(r"^Error code: \d+ - ", "", detail or e.message)
        return HTTPException(400, f"The provider refused the request: {msg[:300]}")
    if isinstance(e, (anthropic.RateLimitError, openai.RateLimitError)):
        return HTTPException(503, "The provider is busy or out of credit. Try again in a moment.")
    if isinstance(e, (anthropic.APIConnectionError, openai.APIConnectionError)):
        return HTTPException(502, "Could not reach the provider. Check the base URL and network access.")
    if isinstance(e, (anthropic.APIStatusError, openai.APIStatusError)):
        log.warning("assistant provider error %s: %s", e.status_code, e.message)
        return HTTPException(502, f"The provider returned an error ({e.status_code}).")
    log.exception("assistant error")
    return HTTPException(502, "The assistant could not answer. Try again in a moment.")


async def list_models(provider: str, base_url: str, api_key: str) -> list[str]:
    url, key = await resolve(provider, base_url, api_key)
    try:
        if provider == "anthropic":
            async with anthropic.AsyncAnthropic(api_key=key, timeout=30.0) as c:
                ids = [m.id async for m in c.models.list(limit=100)]
        else:
            async with openai.AsyncOpenAI(api_key=key, base_url=url, timeout=30.0) as c:
                ids = [m.id async for m in c.models.list()]
    except Exception as e:  # noqa: BLE001 - mapped to a readable message
        raise _err(e)
    return sorted(set(ids))


async def complete(provider: str, base_url: str, api_key: str, model: str, system: str, prompt: str) -> str:
    if not model:
        raise HTTPException(400, "Choose a model.")
    url, key = await resolve(provider, base_url, api_key)
    try:
        if provider == "anthropic":
            return await _anthropic(key, model, system, prompt)
        return await _openai_compatible(url, key, model, system, prompt)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise _err(e)


async def _anthropic(key: str, model: str, system: str, prompt: str) -> str:
    async with anthropic.AsyncAnthropic(api_key=key, timeout=TIMEOUT) as c:
        base = dict(model=model, max_tokens=2000, system=system, messages=[{"role": "user", "content": prompt}])
        if model in _ANTHROPIC_FALLBACK_MODELS:
            resp = await c.beta.messages.create(**base, output_config={"effort": "low"},
                                                betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        else:
            resp = await c.messages.create(**base)
    if resp.stop_reason == "refusal":
        return "I can't help with that one. Try asking about customers, stock or expenses."
    return "".join(b.text for b in resp.content if b.type == "text").strip()


async def _openai_compatible(url: str, key: str, model: str, system: str, prompt: str) -> str:
    async with openai.AsyncOpenAI(api_key=key, base_url=url, timeout=TIMEOUT) as c:
        resp = await c.chat.completions.create(
            model=model, messages=[{"role": "system", "content": system}, {"role": "user", "content": prompt}])
    if not resp.choices:
        return ""
    msg = resp.choices[0].message
    return (msg.content or getattr(msg, "refusal", None) or "").strip()
