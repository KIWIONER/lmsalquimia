import { getErrorMessage } from "@/lib/shared/errors";
import { createRequestLogger } from "@/lib/shared/logger";

/**
 * URL base del microservicio cerebro-py (puerto local por defecto 8155 solo en desarrollo).
 * En producción / Vercel (fuera de tests), falla cerrado si CEREBRO_PY_URL no está configurada.
 */
export function getCerebroPyUrl(): string {
  const configured = process.env.CEREBRO_PY_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  const isProdRuntime =
    process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
  const isTestRuntime =
    process.env.NODE_ENV === "test" || process.env.VITEST === "true";
  if (isProdRuntime && !isTestRuntime) {
    throw new Error(
      "CEREBRO_PY_URL no está configurada en producción. Prohibido usar fallback local 127.0.0.1:8155."
    );
  }
  return "http://127.0.0.1:8155";
}

/**
 * Timeout configurable para llamadas de indexación/mutación vectorial.
 */
export function getCerebroIndexTimeoutMs(): number {
  const parsed = Number(process.env.CEREBRO_INDEX_TIMEOUT_MS || "30000");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30000;
}

/**
 * Construye las cabeceras M2M para invocar el microservicio cerebro-py.
 */
export function getCerebroHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const apiKey = process.env.ALQUIMIA_BACKEND_API_KEY?.trim();
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  return headers;
}

export interface CerebroVectorCallResult {
  ok: boolean;
  data: Record<string, unknown> | null;
  warning: string | null;
}

/**
 * Invoca un endpoint `/api/vector/*` en cerebro-py y traduce fallos en un warning explícito.
 */
export async function callCerebroVector(
  path: string,
  body: Record<string, unknown>,
  logContext: string,
  actionLabel: string
): Promise<CerebroVectorCallResult> {
  const cerebroPyUrl = getCerebroPyUrl();
  const timeoutMs = getCerebroIndexTimeoutMs();
  const logger = createRequestLogger(logContext);

  try {
    const res = await fetch(`${cerebroPyUrl}${path}`, {
      method: "POST",
      headers: getCerebroHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (data && data.success === false) {
        return {
          ok: false,
          data,
          warning: String(data.error || `cerebro-py no confirmó ${actionLabel} en Qdrant.`),
        };
      }
      return { ok: true, data, warning: null };
    }

    const errBody = await res.json().catch(() => null);
    const detail =
      errBody && typeof errBody === "object"
        ? (errBody as {
            detail?: { error?: string; correlation_id?: string } | string;
            error?: string;
          })
        : null;
    const upstreamError =
      (typeof detail?.detail === "object" && detail.detail?.error) ||
      (typeof detail?.detail === "string" && detail.detail) ||
      detail?.error ||
      `Error al ${actionLabel} en Qdrant.`;
    const corrId =
      typeof detail?.detail === "object" && detail.detail?.correlation_id
        ? ` [correlation_id=${detail.detail.correlation_id}]`
        : "";
    logger.error(`cerebro-py ${path} failed`, { status: res.status });
    return {
      ok: false,
      data: null,
      warning: `HTTP ${res.status} al ${actionLabel} en Qdrant: ${upstreamError}${corrId}`,
    };
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    const warning = isTimeout
      ? `Timeout (${timeoutMs} ms) al ${actionLabel} en Qdrant.`
      : err instanceof Error
        ? `Error al conectar con cerebro-py para ${actionLabel} en Qdrant: ${err.message}`
        : "Qdrant no disponible";
    logger.error(`cerebro-py ${path} request error`, { error: getErrorMessage(err) });
    return { ok: false, data: null, warning };
  }
}
