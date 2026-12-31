export type ApiErrorKind =
  | 'rate_limit'
  | 'maintenance'
  | 'unauthorized'
  | 'forbidden'
  | 'conflict'
  | 'bad_request'
  | 'server'
  | 'unknown';

export interface ParsedApiError {
  status: number;
  kind: ApiErrorKind;
  message: string;
  retryAfterSeconds: number | null;
  correlationId: string | null;
}

const INTERNAL_JARGON_PATTERN =
  /\b(cerebro-py|qdrant|sqs|lambda|supabase|postgres|postgresql|prisma|stack|traceback|econnrefused)\b|\bs3\b/i;

function parseRetryAfterHeader(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diffSeconds = Math.ceil((parsedDate - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : null;
  }

  return null;
}

function sanitizeSafeMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 220) return null;
  if (INTERNAL_JARGON_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function sanitizeCorrelationId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > 80) return null;
  return /^[a-zA-Z0-9._:-]+$/.test(cleaned) ? cleaned : null;
}

export async function parseApiError(response: Response): Promise<ParsedApiError> {
  const status = response.status;
  let body: Record<string, unknown> | null = null;

  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }

  const headerRetry = parseRetryAfterHeader(response.headers.get('retry-after'));
  const bodyRetry =
    typeof body?.retryAfterSeconds === 'number' &&
    Number.isFinite(body.retryAfterSeconds) &&
    body.retryAfterSeconds > 0
      ? Math.ceil(body.retryAfterSeconds)
      : null;
  const retryAfterSeconds = headerRetry ?? bodyRetry;

  const correlationId =
    sanitizeCorrelationId(body?.correlation_id) ??
    sanitizeCorrelationId(response.headers.get('x-trace-id')) ??
    sanitizeCorrelationId(response.headers.get('x-correlation-id'));

  const safeBodyError = sanitizeSafeMessage(body?.error);

  if (status === 429) {
    return {
      status,
      kind: 'rate_limit',
      retryAfterSeconds,
      correlationId,
      message: retryAfterSeconds
        ? `Has alcanzado el límite temporal de consultas. Espera ${retryAfterSeconds} segundos antes de volver a intentarlo.`
        : 'Has alcanzado el límite temporal de consultas. Espera un momento antes de volver a intentarlo.',
    };
  }

  if (status === 503) {
    return {
      status,
      kind: 'maintenance',
      retryAfterSeconds,
      correlationId,
      message:
        safeBodyError ??
        'El servicio no está disponible temporalmente por mantenimiento. Inténtalo de nuevo en unos minutos.',
    };
  }

  if (status === 401) {
    return {
      status,
      kind: 'unauthorized',
      retryAfterSeconds: null,
      correlationId,
      message: 'Tu sesión ha caducado. Vuelve a iniciar sesión para continuar.',
    };
  }

  if (status === 403) {
    return {
      status,
      kind: 'forbidden',
      retryAfterSeconds: null,
      correlationId,
      message: 'No tienes permisos para realizar esta acción.',
    };
  }

  if (status === 409) {
    return {
      status,
      kind: 'conflict',
      retryAfterSeconds: null,
      correlationId,
      message:
        safeBodyError ??
        'Este recurso ya existe o hay un conflicto con su estado actual.',
    };
  }

  if (status === 400 || status === 422) {
    return {
      status,
      kind: 'bad_request',
      retryAfterSeconds: null,
      correlationId,
      message:
        safeBodyError ??
        'No se pudo procesar la solicitud. Revisa los datos e inténtalo de nuevo.',
    };
  }

  if (status >= 500) {
    return {
      status,
      kind: 'server',
      retryAfterSeconds,
      correlationId,
      message:
        'No pudimos completar la solicitud en este momento. Inténtalo de nuevo más tarde.',
    };
  }

  return {
    status,
    kind: 'unknown',
    retryAfterSeconds,
    correlationId,
    message:
      safeBodyError ??
      'No pudimos completar la solicitud en este momento. Inténtalo de nuevo.',
  };
}

export function formatApiErrorForDisplay(error: ParsedApiError): string {
  if (!error.correlationId) return error.message;
  return `${error.message} (Ref.: ${error.correlationId})`;
}
