import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedSession } from "@/lib/auth/sessionAuth";
import { resolveUserTenantId } from "@/lib/auth/bola";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseCerebroRequest } from "@/lib/schemas/cerebro";
import { getCerebroHeaders, getCerebroPyUrl, sanitizeTraceId } from "@/lib/shared/cerebroClient";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";
import {
  buildKnowledgeCacheKey,
  checkRateLimit,
  getCachedJson,
  setCachedJson,
} from "@/lib/redis/rateLimiter";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const traceId = sanitizeTraceId(
    request.headers.get("x-trace-id") ?? request.headers.get("x-correlation-id")
  );
  try {
    if (process.env.PAUSE_CEREBRO_AI === "true") {
      return NextResponse.json(
        { error: "Servicio de IA temporalmente pausado por mantenimiento." },
        {
          status: 503,
          headers: { "Cache-Control": "no-store", "X-Trace-Id": traceId },
        }
      );
    }

    const session = await getAuthenticatedSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "No autorizado. Se requiere sesión autenticada para consultar a Alquimia IA." },
        {
          status: 401,
          headers: { "Cache-Control": "no-store", "X-Trace-Id": traceId },
        }
      );
    }
    const actorId = session.userId;

    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return NextResponse.json(
        { error: "Content-Type no soportado. Se requiere application/json." },
        { status: 415 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = parseCerebroRequest(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Payload inválido para /api/cerebro.",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400, headers: { "X-Trace-Id": traceId, "X-Correlation-Id": traceId } }
      );
    }

    const body = parsed.data;
    const rateKey = actorId;
    const tenantId = await resolveUserTenantId(getSupabaseAdminClient(), actorId);
    if (!tenantId) {
      return NextResponse.json(
        { error: "No se pudo resolver el tenant de la sesión." },
        { status: 503, headers: { "Cache-Control": "no-store", "X-Trace-Id": traceId, "X-Correlation-Id": traceId } }
      );
    }

    const feature = body.action === "generate_quiz" ? "quiz" : "chat";
    const rl = await checkRateLimit(rateKey, feature);

    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: "Has superado el límite temporal de consultas. Inténtalo de nuevo más tarde.",
          retryAfterSeconds: rl.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rl.retryAfterSeconds) },
        }
      );
    }

    const cerebroPyUrl = getCerebroPyUrl();

    // 1. Generación de evaluaciones adaptativas
    if (body.action === "generate_quiz") {
      const topics = body.selectedTopics ?? body.topics ?? [];
      const cacheKey = buildKnowledgeCacheKey({
        tenantId,
        action: "generate_quiz",
        topics,
        difficulty: body.difficulty,
        numQuestions: body.numQuestions,
        mode: body.mode,
        promptVersion: "v2",
      });

      const cached = cacheKey ? await getCachedJson<unknown>(cacheKey) : null;
      if (cached) {
        return NextResponse.json(cached, {
          headers: { "X-Cache-Hit": "true" },
        });
      }

      const pyRes = await fetch(`${cerebroPyUrl}/api/quiz/generate`, {
        method: "POST",
        headers: getCerebroHeaders(traceId),
        body: JSON.stringify({
          tenant_id: tenantId,
          topics,
          difficulty: body.difficulty,
          numQuestions: body.numQuestions,
          mode: body.mode,
          sessionId: body.sessionId || `quiz-${Date.now()}`,
        }),
        signal: AbortSignal.timeout(22000),
      });

      if (!pyRes.ok) {
        return NextResponse.json(
          { error: "No pudimos generar la evaluación adaptativa en este momento.", correlation_id: traceId },
          { status: pyRes.status, headers: { "X-Trace-Id": traceId } }
        );
      }

      const pyData = await pyRes.json();
      const result = pyData.questions || pyData;
      if (cacheKey) {
        await setCachedJson(cacheKey, result, 86400);
      }

      return NextResponse.json(result, {
        headers: { "X-Cache-Hit": "false", "X-Trace-Id": traceId },
      });
    }

    // 2. Chat del Tutor IA (y acciones cerradas de tarjeta)
    const queryText = body.query ?? body.chatInput ?? "";
    const chatMode = body.mode ?? "chat";
    const hasHistory = Array.isArray(body.history) && body.history.length > 0;
    const isBaseQuery =
      chatMode === "chat" &&
      !hasHistory &&
      (!body.sessionId || body.sessionId === "default");
    const chatCacheKey = isBaseQuery
      ? buildKnowledgeCacheKey({
          tenantId,
          action: "chat",
          mode: chatMode,
          cardId: body.card_id,
          topics: body.topics,
          query: queryText,
          promptVersion: "v2",
        })
      : null;

    if (chatCacheKey) {
      const cachedChat = await getCachedJson<unknown>(chatCacheKey);
      if (cachedChat) {
        return NextResponse.json(cachedChat, {
          headers: { "X-Cache-Hit": "true" },
        });
      }
    }

    const logger = createRequestLogger("/api/cerebro", traceId, session.userId);
    const cerebroHeaders = getCerebroHeaders(traceId);

    const pyChatRes = await fetch(`${cerebroPyUrl}/api/chat`, {
      method: "POST",
      headers: cerebroHeaders,
      body: JSON.stringify({
        query: queryText,
        mode: chatMode,
        ...(body.card_id ? { card_id: body.card_id } : {}),
        ...(body.card_text !== undefined ? { card_text: body.card_text } : {}),
        ...(hasHistory ? { history: body.history } : {}),
        sessionId: body.sessionId || "default",
        userId: session.userId,
        tenant_id: tenantId,
        topics: body.topics || [],
        ramaCientifica: body.ramaCientifica || null,
      }),
      signal: AbortSignal.timeout(22000),
    });

    if (!pyChatRes.ok) {
      const errText = await pyChatRes.text().catch(() => "");
      let upstreamDetail = "";
      if (errText) {
        try {
          const parsedErr = JSON.parse(errText) as { detail?: unknown; error?: unknown };
          const rawDetail =
            typeof parsedErr?.detail === "string"
              ? parsedErr.detail
              : typeof parsedErr?.detail === "object" && parsedErr.detail !== null
                ? JSON.stringify(parsedErr.detail)
                : typeof parsedErr?.error === "string"
                  ? parsedErr.error
                  : errText;
          upstreamDetail = rawDetail.replace(/\s+/g, " ").trim().slice(0, 300);
        } catch {
          upstreamDetail = errText.replace(/\s+/g, " ").trim().slice(0, 300);
        }
      }
      logger.error("cerebro-py /api/chat failed", {
        status: pyChatRes.status,
        correlation_id: traceId,
        upstream_detail: upstreamDetail || "empty",
      });
      return NextResponse.json(
        {
          error: "El asistente de estudio no pudo completar la consulta en este momento.",
          correlation_id: traceId,
        },
        { status: pyChatRes.status, headers: { "X-Trace-Id": traceId } }
      );
    }

    const pyChatData = await pyChatRes.json();
    if (chatCacheKey && pyChatData?.response) {
      await setCachedJson(chatCacheKey, pyChatData, 86400);
    }

    return NextResponse.json(pyChatData, {
      headers: { "X-Cache-Hit": "false", "X-Trace-Id": traceId },
    });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/cerebro", traceId);
    logger.error("API Cerebro Route Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "El Cerebro de Alquimia no pudo procesar la solicitud en este momento.",
        correlation_id: traceId,
      },
      { status: 503, headers: { "X-Trace-Id": traceId } }
    );
  }
}
