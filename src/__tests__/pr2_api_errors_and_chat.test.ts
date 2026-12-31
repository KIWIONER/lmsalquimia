import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatApiErrorForDisplay, parseApiError } from "@/lib/shared/apiError";
import { useChatStore } from "@/store/chatStore";

afterEach(() => {
  vi.restoreAllMocks();
  useChatStore.setState({
    messages: [],
    loading: false,
    isTestActive: false,
    activeTestContent: "",
    activeTestSessionId: null,
    activeTestingCardId: null,
    testQuestionCount: 0,
    completedCardIds: [],
    summarizedCardIds: [],
    cardHighlights: {},
    isOpen: false,
  });
});

describe("PR 2: parseApiError normalización y sanitización", () => {
  it("maneja 429 con cabecera Retry-After y correlation_id", async () => {
    const res = new Response(
      JSON.stringify({ error: "Rate limit", correlation_id: "corr-429" }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "45",
        },
      }
    );

    const parsed = await parseApiError(res);
    expect(parsed.kind).toBe("rate_limit");
    expect(parsed.retryAfterSeconds).toBe(45);
    expect(parsed.correlationId).toBe("corr-429");
    expect(parsed.message).toContain("45 segundos");
    expect(formatApiErrorForDisplay(parsed)).toContain("(Ref.: corr-429)");
  });

  it("maneja 503 de mantenimiento y filtra jerga interna del body", async () => {
    const res = new Response(
      JSON.stringify({ error: "cerebro-py y Qdrant caídos", correlation_id: "corr-503" }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );

    const parsed = await parseApiError(res);
    expect(parsed.kind).toBe("maintenance");
    expect(parsed.message).not.toMatch(/cerebro-py|qdrant/i);
    expect(parsed.message).toMatch(/mantenimiento/i);
  });

  it("maneja 401, 403 y 409 con mensajes claros en español", async () => {
    const err401 = await parseApiError(new Response("{}", { status: 401 }));
    const err403 = await parseApiError(new Response("{}", { status: 403 }));
    const err409 = await parseApiError(new Response("{}", { status: 409 }));

    expect(err401.kind).toBe("unauthorized");
    expect(err401.message).toMatch(/sesión/i);
    expect(err403.kind).toBe("forbidden");
    expect(err403.message).toMatch(/permisos/i);
    expect(err409.kind).toBe("conflict");
    expect(err409.message).toMatch(/conflicto|existe/i);
  });

  it("maneja respuestas con JSON inválido sin lanzar excepciones", async () => {
    const res = new Response("<html>502 Bad Gateway</html>", {
      status: 502,
      headers: { "Content-Type": "text/html", "X-Trace-Id": "trace-html-502" },
    });

    const parsed = await parseApiError(res);
    expect(parsed.kind).toBe("server");
    expect(parsed.correlationId).toBe("trace-html-502");
    expect(parsed.message).not.toContain("<html>");
  });
});

describe("PR 2: QuizEngine sin fallback silencioso", () => {
  it("elimina generateFallbackQuestions y usa parseApiError + Link", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/quiz/QuizEngine.tsx"),
      "utf8"
    );

    expect(source).not.toContain("generateFallbackQuestions");
    expect(source).toContain("parseApiError");
    expect(source).toContain('role="alert"');
    expect(source).toContain("Reintentar en ${retryAfter}s");
    expect(source).toContain('<Link href="/dashboard"');
    expect(source).not.toContain('<a href="/dashboard"');
  });
});

describe("PR 2: chatStore cierra estado de isHighlightRequest y maneja 429/503", () => {
  it("cierra system_info con status='done' tras isHighlightRequest exitoso", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            output: "[[REFS: La pasteurización destruye patógenos | Conserva la calidad nutricional]]",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );

    await useChatStore.getState().sendMessage("subraya", {
      isHidden: true,
      isHighlightRequest: true,
      targetBlockId: "card-1",
      blockContent: "Texto de prueba",
    });

    const state = useChatStore.getState();
    expect(state.loading).toBe(false);
    expect(state.cardHighlights["card-1"]).toHaveLength(2);
    const infoMsg = state.messages.find((m) => m.role === "system_info");
    expect(infoMsg).toBeDefined();
    expect(infoMsg?.status).toBe("done");
  });

  it("muestra mensaje de límite temporal en 429 con segundos de espera", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: "too many requests", retryAfterSeconds: 30 }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "30" } }
        )
      )
    );

    await useChatStore.getState().sendMessage("Hola tutor");

    const state = useChatStore.getState();
    const lastMsg = state.messages[state.messages.length - 1];
    expect(lastMsg.role).toBe("assistant");
    expect(lastMsg.content).toContain("30 segundos");
  });

  it("ChatSidebar deshabilita input/botón de envío mientras carga o vacío", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/ChatSidebar.tsx"),
      "utf8"
    );

    expect(source).toContain("disabled={loading || !input.trim()}");
    expect(source).toContain("disabled={loading}");
    expect(source).toContain("msg.status");
  });
});
