import json
from typing import Any, Dict, List

import httpx
import pytest

from schemas.llm import LLMRouterRequest
from services import llm_router
from services.llm_router import LLMRouter, create_router_for_mode
from services.observability import LangfuseObserver


@pytest.mark.asyncio
async def test_cloudflare_workers_ai_direct_success(monkeypatch):
    monkeypatch.setattr(llm_router, "CLOUDFLARE_ACCOUNT_ID", "acc-test-123")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_API_TOKEN", "cf-token-secret")
    monkeypatch.setattr(
        llm_router, "CLOUDFLARE_LLM_MODEL", "@cf/google/gemma-4-26b-a4b-it"
    )

    captured: List[Dict[str, Any]] = []

    class FakeResponse:
        status_code = 200

        def json(self) -> Dict[str, Any]:
            return {
                "choices": [
                    {"message": {"content": "La glucólisis ocurre en el citosol."}}
                ],
                "usage": {"prompt_tokens": 18, "completion_tokens": 9},
            }

    class FakeAsyncClient:
        def __init__(self, timeout: float) -> None:
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(
            self,
            url: str,
            headers: Dict[str, str] | None = None,
            json: Dict[str, Any] | None = None,
        ):
            captured.append(
                {"url": url, "headers": headers or {}, "json": json or {}, "timeout": self.timeout}
            )
            return FakeResponse()

    monkeypatch.setattr(llm_router.httpx, "AsyncClient", FakeAsyncClient)

    observer = LangfuseObserver(public_key="", secret_key="")
    router = create_router_for_mode(
        mode="prod_api",
        provider_order=["cloudflare", "gemini", "openai"],
    )
    router.observer = observer

    res = await router.generate(LLMRouterRequest(prompt="¿Dónde ocurre la glucólisis?"))

    assert len(captured) == 1
    assert (
        captured[0]["url"]
        == "https://api.cloudflare.com/client/v4/accounts/acc-test-123/ai/v1/chat/completions"
    )
    assert captured[0]["headers"]["Authorization"] == "Bearer cf-token-secret"
    assert captured[0]["json"]["model"] == "@cf/google/gemma-4-26b-a4b-it"
    assert captured[0]["json"]["chat_template_kwargs"] == {"enable_thinking": False}
    assert captured[0]["timeout"] == llm_router.LLM_REQUEST_TIMEOUT_S

    assert res.provider == "cloudflare"
    assert res.model == "@cf/google/gemma-4-26b-a4b-it"
    assert res.fallback_used is False
    assert "citosol" in res.content
    assert observer.traces[-1]["provider"] == "cloudflare"
    assert observer.traces[-1]["fallback_used"] is False


@pytest.mark.asyncio
async def test_fallback_to_cloudflare_when_gemini_fails(monkeypatch):
    monkeypatch.setattr(llm_router, "GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_ACCOUNT_ID", "acc-test-123")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_API_TOKEN", "cf-token-secret")
    monkeypatch.setattr(
        llm_router, "CLOUDFLARE_LLM_MODEL", "@cf/google/gemma-4-26b-a4b-it"
    )

    calls: List[str] = []

    class FakeResponse:
        def __init__(self, status_code: int, payload: Dict[str, Any]) -> None:
            self.status_code = status_code
            self._payload = payload
            self.text = json.dumps(payload)

        def json(self) -> Dict[str, Any]:
            return self._payload

    class FakeAsyncClient:
        def __init__(self, timeout: float) -> None:
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url: str, headers=None, json=None):
            if "generativelanguage.googleapis.com" in url:
                calls.append("gemini")
                raise httpx.ReadTimeout("Gemini timeout")
            calls.append("cloudflare")
            return FakeResponse(
                200,
                {
                    "choices": [{"message": {"content": "Respuesta desde Gemma 4."}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 6},
                },
            )

    monkeypatch.setattr(llm_router.httpx, "AsyncClient", FakeAsyncClient)

    observer = LangfuseObserver(public_key="", secret_key="")
    router = create_router_for_mode(
        mode="prod_api",
        provider_order=["gemini", "cloudflare", "openai"],
    )
    router.observer = observer

    res = await router.generate(LLMRouterRequest(prompt="Explica el ATP."))

    assert calls == ["gemini", "cloudflare"]
    assert res.provider == "cloudflare"
    assert res.model == "@cf/google/gemma-4-26b-a4b-it"
    assert res.fallback_used is True
    assert observer.traces[-1]["provider"] == "cloudflare"
    assert observer.traces[-1]["fallback_used"] is True


@pytest.mark.asyncio
async def test_skips_cloudflare_cleanly_when_credentials_missing(monkeypatch):
    monkeypatch.setattr(llm_router, "CLOUDFLARE_ACCOUNT_ID", "")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_API_TOKEN", "")
    monkeypatch.setattr(llm_router, "GEMINI_API_KEY", "")
    monkeypatch.setattr(llm_router, "OPENAI_API_KEY", "fake-openai")

    called_urls: List[str] = []

    class FakeResponse:
        status_code = 200

        def json(self) -> Dict[str, Any]:
            return {
                "choices": [{"message": {"content": "Respuesta desde OpenAI."}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5},
            }

    class FakeAsyncClient:
        def __init__(self, timeout: float) -> None:
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url: str, headers=None, json=None):
            called_urls.append(url)
            return FakeResponse()

    monkeypatch.setattr(llm_router.httpx, "AsyncClient", FakeAsyncClient)

    observer = LangfuseObserver(public_key="", secret_key="")
    router = create_router_for_mode(
        mode="prod_api",
        provider_order=["cloudflare", "gemini", "openai"],
    )
    router.observer = observer

    res = await router.generate(LLMRouterRequest(prompt="Hola"))

    assert len(called_urls) == 1
    assert "api.openai.com" in called_urls[0]
    assert res.provider == "openai"
    assert res.fallback_used is True


@pytest.mark.asyncio
async def test_cloudflare_empty_content_raises_and_falls_back(monkeypatch):
    monkeypatch.setattr(llm_router, "CLOUDFLARE_ACCOUNT_ID", "acc-test-123")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_API_TOKEN", "cf-token-secret")
    monkeypatch.setattr(llm_router, "OPENAI_API_KEY", "fake-openai")

    class FakeResponse:
        def __init__(self, content: str) -> None:
            self.status_code = 200
            self._content = content

        def json(self) -> Dict[str, Any]:
            return {
                "choices": [{"message": {"content": self._content}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 1},
            }

    class FakeAsyncClient:
        def __init__(self, timeout: float) -> None:
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url: str, headers=None, json=None):
            if "api.cloudflare.com" in url:
                return FakeResponse("   ")
            return FakeResponse("Respuesta válida desde OpenAI.")

    monkeypatch.setattr(llm_router.httpx, "AsyncClient", FakeAsyncClient)

    router = LLMRouter(
        provider_chain=[
            ("cloudflare", "@cf/google/gemma-4-26b-a4b-it"),
            ("openai", "gpt-4o-mini"),
        ],
        observer=LangfuseObserver(public_key="", secret_key=""),
    )
    res = await router.generate(LLMRouterRequest(prompt="Pregunta"))

    assert res.provider == "openai"
    assert res.fallback_used is True
    assert "OpenAI" in res.content
