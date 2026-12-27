"""
Cliente fail-closed de embeddings para BAAI/bge-m3 (1024d).
Prohibido cualquier fallback silencioso a vectores cero, aleatorios, hash o mock.
"""
import math
import time
from typing import Any, List, Optional, Protocol

import httpx

from config import (
    EMBEDDING_DIMENSION,
    EMBEDDING_MODEL,
    EMBEDDING_PROVIDER,
    EMBEDDINGS_API_KEY,
    EMBEDDINGS_BASE_URL,
    EMBEDDINGS_TIMEOUT_S,
)


class EmbeddingServiceError(RuntimeError):
    """Error base del servicio de embeddings."""


class EmbeddingUnavailableError(EmbeddingServiceError):
    """El proveedor de embeddings no está configurado, no responde o expiró (HTTP 503)."""


class EmbeddingDimensionError(EmbeddingServiceError):
    """La respuesta del proveedor es inválida o no coincide con la dimensión esperada (HTTP 502)."""


class EmbeddingClient(Protocol):
    dimension: int
    model: str

    def embed_query(self, text: str) -> List[float]:
        ...

    def embed_documents(self, texts: List[str]) -> List[float] | List[List[float]]:
        ...


def validate_embedding_vector(vector: Any, expected_dim: int = EMBEDDING_DIMENSION) -> List[float]:
    """Valida que el vector sea una lista numérica finita con la dimensión exacta esperada."""
    if not isinstance(vector, list) or len(vector) != expected_dim:
        actual = len(vector) if isinstance(vector, list) else type(vector).__name__
        raise EmbeddingDimensionError(
            f"Dimensión de embedding inválida: esperada={expected_dim}, recibida={actual}."
        )
    out: List[float] = []
    for v in vector:
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise EmbeddingDimensionError("El embedding contiene valores no numéricos.")
        fv = float(v)
        if not math.isfinite(fv):
            raise EmbeddingDimensionError("El embedding contiene valores no finitos (NaN/Inf).")
        out.append(fv)
    return out


_RETRYABLE_STATUS_CODES = frozenset({502, 503, 504})


class HttpEmbeddingClient:
    """
    Cliente HTTP fail-closed compatible con:
    - openai_compat: POST {base_url}/embeddings (Ollama /v1, vLLM, LiteLLM, etc.)
    - ollama: POST {base_url}/api/embed
    - tei: POST {base_url}/embed (HuggingFace Text Embeddings Inference)
    """

    def __init__(
        self,
        provider: str = EMBEDDING_PROVIDER,
        base_url: str = EMBEDDINGS_BASE_URL,
        model: str = EMBEDDING_MODEL,
        dimension: int = EMBEDDING_DIMENSION,
        api_key: str = EMBEDDINGS_API_KEY,
        timeout_s: float = EMBEDDINGS_TIMEOUT_S,
        http_client: Optional[httpx.Client] = None,
        max_retries: int = 2,
        retry_backoff_s: float = 0.2,
    ) -> None:
        self.provider = (provider or "").strip().lower()
        self.base_url = (base_url or "").strip().rstrip("/")
        self.model = (model or "").strip()
        self.dimension = int(dimension)
        self.api_key = (api_key or "").strip()
        self.timeout_s = float(timeout_s)
        self._http_client = http_client
        self._owned_client: Optional[httpx.Client] = None
        self.max_retries = max(0, int(max_retries))
        self.retry_backoff_s = max(0.0, float(retry_backoff_s))

    def _get_client(self) -> httpx.Client:
        if self._http_client is not None:
            return self._http_client
        if self._owned_client is None or self._owned_client.is_closed:
            self._owned_client = httpx.Client(timeout=self.timeout_s)
        return self._owned_client

    def close(self) -> None:
        if self._owned_client is not None and not self._owned_client.is_closed:
            self._owned_client.close()
        self._owned_client = None

    def __enter__(self) -> "HttpEmbeddingClient":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _build_request(self, texts: List[str]) -> tuple[str, dict[str, Any]]:
        if not self.base_url:
            raise EmbeddingUnavailableError(
                "EMBEDDINGS_BASE_URL no está configurado para inferencia de embeddings."
            )
        if self.provider == "openai_compat":
            url = (
                self.base_url
                if self.base_url.endswith("/embeddings")
                else f"{self.base_url}/embeddings"
            )
            return url, {"model": self.model, "input": texts}
        if self.provider == "ollama":
            url = (
                self.base_url
                if self.base_url.endswith("/api/embed")
                else f"{self.base_url}/api/embed"
            )
            return url, {"model": self.model, "input": texts}
        if self.provider == "tei":
            url = self.base_url if self.base_url.endswith("/embed") else f"{self.base_url}/embed"
            return url, {"inputs": texts, "truncate": True}

        raise EmbeddingUnavailableError(
            f"EMBEDDING_PROVIDER no soportado: '{self.provider}'. "
            "Usa 'openai_compat', 'ollama' o 'tei'."
        )

    def _parse_response(self, data: Any, expected_count: int) -> List[List[float]]:
        raw_vectors: Any
        if self.provider == "openai_compat":
            if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                raise EmbeddingDimensionError("Respuesta openai_compat sin campo 'data' válido.")
            items = sorted(data["data"], key=lambda item: item.get("index", 0))
            raw_vectors = [item.get("embedding") for item in items]
        elif self.provider == "ollama":
            if not isinstance(data, dict) or not isinstance(data.get("embeddings"), list):
                raise EmbeddingDimensionError("Respuesta ollama sin campo 'embeddings' válido.")
            raw_vectors = data["embeddings"]
        elif self.provider == "tei":
            if not isinstance(data, list):
                raise EmbeddingDimensionError("Respuesta tei inválida (se esperaba lista de vectores).")
            raw_vectors = data
        else:
            raise EmbeddingUnavailableError(f"EMBEDDING_PROVIDER no soportado: '{self.provider}'.")

        if len(raw_vectors) != expected_count:
            raise EmbeddingDimensionError(
                f"Número de embeddings inesperado: esperados={expected_count}, recibidos={len(raw_vectors)}."
            )

        return [validate_embedding_vector(v, expected_dim=self.dimension) for v in raw_vectors]

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        url, body = self._build_request(texts)
        client = self._get_client()
        last_exc: Optional[Exception] = None
        res: Optional[httpx.Response] = None

        for attempt in range(self.max_retries + 1):
            try:
                res = client.post(url, headers=self._headers(), json=body)
                if res.status_code in _RETRYABLE_STATUS_CODES and attempt < self.max_retries:
                    if self.retry_backoff_s > 0:
                        time.sleep(self.retry_backoff_s * (2 ** attempt))
                    continue
                break
            except (httpx.ConnectError, httpx.TimeoutException) as exc:
                last_exc = exc
                if attempt < self.max_retries:
                    if self.retry_backoff_s > 0:
                        time.sleep(self.retry_backoff_s * (2 ** attempt))
                    continue
                if isinstance(exc, httpx.TimeoutException):
                    raise EmbeddingUnavailableError(
                        f"Timeout llamando al servicio de embeddings ({self.timeout_s}s)."
                    ) from exc
                raise EmbeddingUnavailableError(
                    f"Error de red/HTTP llamando al servicio de embeddings: {exc}"
                ) from exc
            except httpx.HTTPError as exc:
                raise EmbeddingUnavailableError(
                    f"Error de red/HTTP llamando al servicio de embeddings: {exc}"
                ) from exc

        if res is None:
            raise EmbeddingUnavailableError(
                f"Error de red/HTTP llamando al servicio de embeddings: {last_exc}"
            )

        try:
            res.raise_for_status()
            data = res.json()
        except EmbeddingServiceError:
            raise
        except httpx.HTTPError as exc:
            hint = ""
            if (
                self.provider == "openai_compat"
                and isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code == 404
                and "/v1" not in self.base_url
                and not self.base_url.endswith("/embeddings")
            ):
                hint = " Verifica si EMBEDDINGS_BASE_URL debe incluir '/v1' para este proveedor openai_compat (o usa EMBEDDING_PROVIDER=ollama)."
            raise EmbeddingUnavailableError(
                f"Error de red/HTTP llamando al servicio de embeddings: {exc}{hint}"
            ) from exc
        except ValueError as exc:
            raise EmbeddingDimensionError(
                "El servicio de embeddings devolvió JSON inválido."
            ) from exc

        return self._parse_response(data, expected_count=len(texts))

    def embed_query(self, text: str) -> List[float]:
        if not text or not text.strip():
            raise EmbeddingDimensionError("El texto de consulta para embedding está vacío.")
        return self.embed_documents([text])[0]
