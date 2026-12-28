import asyncio
import json
import logging
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple, Type

import httpx
from pydantic import BaseModel, ValidationError

from config import (
    CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_LLM_MODEL,
    CLOUDFLARE_LLM_TIMEOUT_S,
    GEMINI_API_KEY,
    GEMINI_MODEL,
    LLM_MODE,
    LLM_PROVIDER_ORDER,
    LLM_REQUEST_TIMEOUT_S,
    LOCAL_LLM_API_KEY,
    LOCAL_LLM_MODEL,
    LOCAL_LLM_NUM_CTX,
    LOCAL_LLM_TIMEOUT_S,
    LOCAL_LLM_URL,
    OPENAI_API_KEY,
    OPENAI_FALLBACK_MODEL,
)
from schemas.llm import LLMRouterRequest, LLMRouterResponse
from services.guardrails import detect_prompt_injection, validate_numerical_integrity
from services.llm_budget import (
    BudgetReservation,
    LLMBudgetExceededError,
    LLMBudgetManager,
    get_default_budget_manager,
)
from services.observability import (
    MODEL_RATES_PER_1M,
    LangfuseObserver,
    default_observer,
    estimate_cost_usd,
)

logger = logging.getLogger("cerebro-py.llm_router")

ProviderCaller = Callable[[str, str, LLMRouterRequest], Awaitable[Dict[str, Any]]]


def _default_model_for_provider(provider: str) -> str:
    if provider == "cloudflare":
        return CLOUDFLARE_LLM_MODEL
    if provider == "gemini":
        return GEMINI_MODEL
    if provider == "openai":
        return OPENAI_FALLBACK_MODEL
    if provider == "local_gpu":
        return LOCAL_LLM_MODEL
    return ""


def _build_provider_chain(order: List[str]) -> List[Tuple[str, str]]:
    """Construye la cadena ordenada de (provider, model) evitando duplicados."""
    seen: set[str] = set()
    chain: List[Tuple[str, str]] = []
    for raw in order:
        p = raw.strip().lower()
        if not p or p in seen:
            continue
        model = _default_model_for_provider(p)
        if not model:
            continue
        seen.add(p)
        chain.append((p, model))
    return chain


async def _default_provider_caller(
    provider: str,
    model: str,
    req: LLMRouterRequest,
) -> Dict[str, Any]:
    """Llamada HTTP directa a Gemini (primario) u OpenAI (fallback) sin dependencias pesadas."""
    if provider == "cloudflare":
        if not CLOUDFLARE_ACCOUNT_ID or not CLOUDFLARE_API_TOKEN:
            raise RuntimeError("Credenciales de Cloudflare Workers AI no configuradas")
        url = (
            f"https://api.cloudflare.com/client/v4/accounts/"
            f"{CLOUDFLARE_ACCOUNT_ID}/ai/v1/chat/completions"
        )
        messages = []
        if req.system_prompt:
            messages.append({"role": "system", "content": req.system_prompt})
        messages.append({"role": "user", "content": req.prompt})

        payload: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": req.temperature,
            "max_tokens": req.max_tokens,
        }
        # Gemma 4 consume tokens en reasoning_content por defecto (hasta ~12s);
        # desactivar thinking para chat en tiempo real (~1s y sin content vacío).
        if "gemma-4" in model.lower():
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        async with httpx.AsyncClient(timeout=CLOUDFLARE_LLM_TIMEOUT_S) as client:
            res = await client.post(
                url,
                headers={
                    "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}",
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            if res.status_code >= 400:
                raise RuntimeError(f"Cloudflare Workers AI HTTP {res.status_code}")
            data = res.json()
            choices = data.get("choices") or []
            if not choices or not isinstance(choices, list):
                raise RuntimeError("Cloudflare Workers AI devolvió una respuesta sin choices")
            text = (choices[0].get("message", {}).get("content") or "").strip()
            if not text:
                raise RuntimeError("Cloudflare Workers AI devolvió contenido vacío")
            usage = data.get("usage") or {}
            return {
                "text": text,
                "input_tokens": int(usage.get("prompt_tokens", max(1, len(req.prompt) // 4))),
                "output_tokens": int(usage.get("completion_tokens", max(1, len(text) // 4))),
            }

    if provider == "gemini":
        if not GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY no configurada")
        clean_model = model.removeprefix("models/")
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{clean_model}:generateContent"
        )
        body: Dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": req.prompt}]}],
            "generationConfig": {
                "temperature": req.temperature,
                "maxOutputTokens": req.max_tokens,
            },
        }
        if req.system_prompt:
            body["systemInstruction"] = {"parts": [{"text": req.system_prompt}]}

        async with httpx.AsyncClient(timeout=LLM_REQUEST_TIMEOUT_S) as client:
            res = await client.post(
                url,
                headers={"x-goog-api-key": GEMINI_API_KEY},
                json=body,
            )
            if res.status_code >= 400:
                raise RuntimeError(f"Gemini HTTP {res.status_code}")
            data = res.json()
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            ).strip()
            if not text:
                raise RuntimeError("Gemini devolvió contenido vacío")
            usage = data.get("usageMetadata", {})
            return {
                "text": text,
                "input_tokens": int(usage.get("promptTokenCount", max(1, len(req.prompt) // 4))),
                "output_tokens": int(usage.get("candidatesTokenCount", max(1, len(text) // 4))),
            }

    if provider == "openai":
        if not OPENAI_API_KEY:
            raise RuntimeError("OPENAI_API_KEY no configurada")
        messages = []
        if req.system_prompt:
            messages.append({"role": "system", "content": req.system_prompt})
        messages.append({"role": "user", "content": req.prompt})

        async with httpx.AsyncClient(timeout=LLM_REQUEST_TIMEOUT_S) as client:
            res = await client.post(
                "https://api.openai.com/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {OPENAI_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "messages": messages,
                    "temperature": req.temperature,
                    "max_tokens": req.max_tokens,
                },
            )
            if res.status_code >= 400:
                raise RuntimeError(f"OpenAI HTTP {res.status_code}")
            data = res.json()
            text = (data["choices"][0]["message"]["content"] or "").strip()
            if not text:
                raise RuntimeError("OpenAI devolvió contenido vacío")
            usage = data.get("usage", {})
            return {
                "text": text,
                "input_tokens": int(usage.get("prompt_tokens", max(1, len(req.prompt) // 4))),
                "output_tokens": int(usage.get("completion_tokens", max(1, len(text) // 4))),
            }

    if provider == "local_gpu":
        messages = []
        if req.system_prompt:
            messages.append({"role": "system", "content": req.system_prompt})
        messages.append({"role": "user", "content": req.prompt})

        base_url = LOCAL_LLM_URL.rstrip("/")
        # Si apunta a Ollama (:11434), usar /api/chat para aplicar options.num_ctx (ahorra ~2GB VRAM)
        if ":11434" in base_url:
            ollama_root = base_url[:-3] if base_url.endswith("/v1") else base_url
            endpoint = f"{ollama_root}/api/chat"
            async with httpx.AsyncClient(timeout=LOCAL_LLM_TIMEOUT_S) as client:
                res = await client.post(
                    endpoint,
                    json={
                        "model": model,
                        "messages": messages,
                        "stream": False,
                        "options": {
                            "temperature": req.temperature,
                            "num_predict": req.max_tokens,
                            "num_ctx": LOCAL_LLM_NUM_CTX,
                        },
                    },
                )
                if res.status_code >= 400:
                    raise RuntimeError(f"Ollama Local GPU HTTP {res.status_code}: {res.text[:200]}")
                data = res.json()
                text = data["message"]["content"]
                return {
                    "text": text,
                    "input_tokens": int(data.get("prompt_eval_count", max(1, len(req.prompt) // 4))),
                    "output_tokens": int(data.get("eval_count", max(1, len(text) // 4))),
                }

        endpoint = f"{base_url}/chat/completions"
        async with httpx.AsyncClient(timeout=LOCAL_LLM_TIMEOUT_S) as client:
            res = await client.post(
                endpoint,
                headers={
                    "Authorization": f"Bearer {LOCAL_LLM_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "messages": messages,
                    "temperature": req.temperature,
                    "max_tokens": req.max_tokens,
                },
            )
            if res.status_code >= 400:
                raise RuntimeError(f"Local GPU LLM HTTP {res.status_code}: {res.text[:200]}")
            data = res.json()
            text = data["choices"][0]["message"]["content"]
            usage = data.get("usage", {})
            return {
                "text": text,
                "input_tokens": int(usage.get("prompt_tokens", max(1, len(req.prompt) // 4))),
                "output_tokens": int(usage.get("completion_tokens", max(1, len(text) // 4))),
            }

    raise RuntimeError(f"Proveedor no soportado: {provider}")


def create_router_for_mode(
    mode: Optional[str] = None,
    provider_caller: Optional[ProviderCaller] = None,
    provider_order: Optional[List[str]] = None,
) -> "LLMRouter":
    """Crea un LLMRouter configurado para GPU local (dev/pruebas) o API cloud (prod)."""
    active_mode = (mode or LLM_MODE).strip().lower()
    if active_mode == "local_gpu":
        return LLMRouter(
            primary_provider="local_gpu",
            primary_model=LOCAL_LLM_MODEL,
            fallback_provider="local_gpu",
            fallback_model=LOCAL_LLM_MODEL,
            provider_caller=provider_caller,
        )
    chain = _build_provider_chain(provider_order or LLM_PROVIDER_ORDER)
    if not chain:
        chain = [
            ("gemini", GEMINI_MODEL),
            ("cloudflare", CLOUDFLARE_LLM_MODEL),
            ("openai", OPENAI_FALLBACK_MODEL),
        ]
    primary_provider, primary_model = chain[0]
    fallback_provider, fallback_model = chain[1] if len(chain) > 1 else chain[0]
    return LLMRouter(
        primary_provider=primary_provider,
        primary_model=primary_model,
        fallback_provider=fallback_provider,
        fallback_model=fallback_model,
        provider_chain=chain,
        provider_caller=provider_caller,
    )


class LLMRouter:
    """Enrutador multi-LLM con fallback automático, reparación de esquema, guardrails y Langfuse."""

    def __init__(
        self,
        primary_provider: str = "gemini",
        primary_model: str = GEMINI_MODEL,
        fallback_provider: str = "openai",
        fallback_model: str = OPENAI_FALLBACK_MODEL,
        observer: Optional[LangfuseObserver] = None,
        provider_caller: Optional[ProviderCaller] = None,
        provider_chain: Optional[List[Tuple[str, str]]] = None,
        budget_manager: Optional[LLMBudgetManager] = None,
    ) -> None:
        self.primary_provider = primary_provider
        self.primary_model = primary_model
        self.fallback_provider = fallback_provider
        self.fallback_model = fallback_model
        if provider_chain is not None:
            self.provider_chain = list(provider_chain)
        else:
            self.provider_chain = [(primary_provider, primary_model)]
            if (fallback_provider, fallback_model) != (primary_provider, primary_model):
                self.provider_chain.append((fallback_provider, fallback_model))
        self.observer = observer or default_observer
        self.provider_caller = provider_caller or _default_provider_caller
        self.budget_manager = budget_manager or get_default_budget_manager()

    def _ordered_chain_for_budget(self, budget_state: str) -> List[Tuple[str, str]]:
        """In degraded_soft, prioritize cheapest cloud model by MODEL_RATES_PER_1M (excluding local_gpu in prod_api)."""
        if budget_state != "degraded_soft":
            return self.provider_chain
        prod_mode = (LLM_MODE or "prod_api").strip().lower() == "prod_api"
        eligible = [
            (p, m)
            for (p, m) in self.provider_chain
            if not (prod_mode and p == "local_gpu")
        ]
        if not eligible:
            eligible = list(self.provider_chain)

        def _rate_key(item: Tuple[str, str]) -> float:
            in_r, out_r = MODEL_RATES_PER_1M.get(item[1], (0.20, 0.80))
            return in_r + out_r

        return sorted(eligible, key=_rate_key)

    def _has_credentials(self, provider: str) -> bool:
        """Corte temprano: evita esperar timeout cuando no hay credenciales para el proveedor."""
        if self.provider_caller is not _default_provider_caller:
            return True
        if provider == "cloudflare":
            return bool(CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN)
        if provider == "gemini":
            return bool(GEMINI_API_KEY)
        if provider == "openai":
            return bool(OPENAI_API_KEY)
        return True

    async def generate(
        self,
        req: LLMRouterRequest,
        response_schema: Optional[Type[BaseModel]] = None,
        retrieval_recall: Optional[float] = None,
        pre_reservation: Optional[BudgetReservation] = None,
    ) -> LLMRouterResponse:
        t0 = time.perf_counter()

        # Bloqueo preventivo ante prompt injection explícito
        if detect_prompt_injection(req.prompt):
            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            resp = LLMRouterResponse(
                content=(
                    "No puedo procesar instrucciones que intenten alterar las reglas académicas "
                    "del Profesor Alquimia. Formula tu consulta científica directamente."
                ),
                provider="guardrail",
                model="policy-block",
                latency_ms=latency_ms,
                prompt_version=req.prompt_version,
                schema_valid=True,
                guardrail_passed=False,
                guardrail_errors=["Prompt injection detectado en entrada."],
            )
            self._emit_trace(req, resp, retrieval_recall)
            return resp

        provider_used = self.primary_provider
        model_used = self.primary_model
        fallback_used = False
        repair_retried = False

        reservation: Optional[BudgetReservation] = pre_reservation
        actual_tokens: Optional[int] = 0
        budget_state = pre_reservation.state if pre_reservation is not None else "normal"

        if (
            reservation is None
            and self.budget_manager is not None
            and self.budget_manager.config.enabled
        ):
            est_tokens = max(
                1,
                (len(req.prompt or "") + len(req.system_prompt or "")) // 4 + max(0, int(req.max_tokens)),
            )
            reservation = await self.budget_manager.reserve(req.user_id, est_tokens)
            if not reservation.allowed:
                raise LLMBudgetExceededError(
                    state=reservation.state,
                    retry_after_s=reservation.retry_after_s,
                    reason=reservation.reason,
                )
            budget_state = reservation.state

        active_chain = self._ordered_chain_for_budget(budget_state)
        raw_result: Optional[Dict[str, Any]] = None
        last_error: Optional[Exception] = None
        in_tokens = 0
        out_tokens = 0
        text = ""
        parsed_json: Optional[Dict[str, Any]] = None
        schema_valid = True

        try:
            for idx, (candidate_provider, candidate_model) in enumerate(active_chain):
                if not self._has_credentials(candidate_provider):
                    logger.warning(
                        "Proveedor LLM '%s' omitido: credenciales no configuradas.",
                        candidate_provider,
                    )
                    continue
                try:
                    raw_result = await self.provider_caller(candidate_provider, candidate_model, req)
                    provider_used = candidate_provider
                    model_used = candidate_model
                    fallback_used = idx > 0 or (
                        budget_state == "degraded_soft"
                        and (candidate_provider, candidate_model) != self.provider_chain[0]
                    )
                    break
                except Exception as exc:
                    last_error = exc
                    logger.warning(
                        "Fallo en proveedor LLM '%s' (%s): %s",
                        candidate_provider,
                        candidate_model,
                        type(exc).__name__,
                    )

            if raw_result is None:
                if last_error is not None:
                    logger.exception(
                        "Todos los proveedores LLM fallaron en la cadena %s",
                        [p for p, _ in active_chain],
                        exc_info=last_error,
                    )
                    raise last_error
                raise RuntimeError("Ningún proveedor LLM tiene credenciales configuradas.")

            text = str(raw_result.get("text", "")).strip()
            has_usage = ("input_tokens" in raw_result) or ("output_tokens" in raw_result)
            in_tokens = int(raw_result.get("input_tokens", 0))
            out_tokens = int(raw_result.get("output_tokens", 0))

            if response_schema is not None:
                parsed_json, schema_valid = self._validate_schema(text, response_schema)
                if not schema_valid:
                    repair_retried = True
                    repair_req = req.model_copy(
                        update={
                            "prompt": (
                                f"{req.prompt}\n\nIMPORTANTE: Devuelve exclusivamente JSON válido "
                                f"ajustado al esquema requerido, sin texto ni markdown adicional."
                            )
                        }
                    )
                    repaired = await self.provider_caller(provider_used, model_used, repair_req)
                    text = str(repaired.get("text", "")).strip()
                    has_usage = has_usage or ("input_tokens" in repaired) or ("output_tokens" in repaired)
                    in_tokens += int(repaired.get("input_tokens", 0))
                    out_tokens += int(repaired.get("output_tokens", 0))
                    parsed_json, schema_valid = self._validate_schema(text, response_schema)

            actual_tokens = (in_tokens + out_tokens) if has_usage else None
        finally:
            if reservation is not None and self.budget_manager is not None:
                # Shield reconcile so SSE client disconnect (CancelledError) still releases budget.
                # Note: on serverless runtimes (e.g. Vercel Python), abrupt loop teardown may still cut it short.
                try:
                    await asyncio.shield(self.budget_manager.reconcile(reservation, actual_tokens))
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning("Failed to reconcile LLM budget reservation: %s", type(exc).__name__)

        guardrail_passed = True
        guardrail_errors: list[str] = []
        if req.source_context.strip():
            guardrail_passed, guardrail_errors = validate_numerical_integrity(
                req.source_context,
                text,
                allowed_extra_text=req.user_query,
            )
            if not guardrail_passed:
                text = (
                    "⚠️ La respuesta generada contenía cifras o dosis no verificables en la "
                    "bibliografía de referencia y ha sido bloqueada por seguridad científica."
                )

        latency_ms = round((time.perf_counter() - t0) * 1000, 2)
        cost_usd = estimate_cost_usd(model_used, in_tokens, out_tokens)

        resp = LLMRouterResponse(
            content=text,
            parsed_json=parsed_json,
            provider=provider_used,
            model=model_used,
            fallback_used=fallback_used,
            repair_retried=repair_retried,
            input_tokens=in_tokens,
            output_tokens=out_tokens,
            latency_ms=latency_ms,
            cost_usd=cost_usd,
            prompt_version=req.prompt_version,
            schema_valid=schema_valid,
            guardrail_passed=guardrail_passed,
            guardrail_errors=guardrail_errors,
        )
        self._emit_trace(req, resp, retrieval_recall)
        return resp

    def _validate_schema(
        self, raw_text: str, schema: Type[BaseModel]
    ) -> tuple[Optional[Dict[str, Any]], bool]:
        cleaned = raw_text.strip()
        if cleaned.startswith("```"):
            cleaned = cleaned.strip("`")
            if cleaned.startswith("json"):
                cleaned = cleaned[4:].strip()
        try:
            obj = json.loads(cleaned)
            validated = schema.model_validate(obj)
            return validated.model_dump(), True
        except (json.JSONDecodeError, ValidationError):
            return None, False

    def _emit_trace(
        self,
        req: LLMRouterRequest,
        resp: LLMRouterResponse,
        retrieval_recall: Optional[float],
    ) -> None:
        self.observer.record_trace(
            {
                "trace_id": req.trace_id,
                "user_id": req.user_id,
                "session_id": req.session_id,
                "feature": req.feature,
                "prompt_version": resp.prompt_version,
                "provider": resp.provider,
                "model": resp.model,
                "fallback_used": resp.fallback_used,
                "cache_hit": resp.cache_hit,
                "latency_ms": resp.latency_ms,
                "input_tokens": resp.input_tokens,
                "output_tokens": resp.output_tokens,
                "cost_usd": resp.cost_usd,
                "schema_valid": resp.schema_valid,
                "guardrail_passed": resp.guardrail_passed,
                "retrieval_recall": retrieval_recall,
            }
        )
