import { afterEach, describe, expect, it, vi } from "vitest";
import { CerebroChatRequestSchema } from "@/lib/schemas/cerebro";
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

describe("PR-RAG-2: contrato Zod y separación prompt/UI en chatStore", () => {
  it("CerebroChatRequestSchema acepta mode, card_id y card_text con paridad", () => {
    const valid = CerebroChatRequestSchema.safeParse({
      action: "chat",
      mode: "card_quiz",
      chatInput: "Genera pregunta 1",
      card_id: "card-1",
      card_text: "Texto exclusivo de tarjeta",
    });
    expect(valid.success).toBe(true);

    const invalidMode = CerebroChatRequestSchema.safeParse({
      action: "chat",
      mode: "invalid_mode",
      chatInput: "Hola",
    });
    expect(invalidMode.success).toBe(false);

    const tooLong = CerebroChatRequestSchema.safeParse({
      action: "chat",
      mode: "card_summary",
      chatInput: "Resumen",
      card_text: "x".repeat(12001),
    });
    expect(tooLong.success).toBe(false);
  });

  it("chatStore envía mode/card_id/card_text separados y muestra etiqueta corta sin prompt crudo", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ response: "Pregunta 1\na) A\nb) B\nc) C\nd) D" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    const rawCardText = "La nutrición es el conjunto de procesos involuntarios.";
    await useChatStore.getState().sendMessage("ignored raw prompt", {
      mode: "card_quiz",
      displayLabel: "Mini-test · 1.1 Nutrición",
      isTestRequest: true,
      targetBlockId: "card-1",
      blockContent: rawCardText,
    });

    expect(capturedBodies).toHaveLength(1);
    const capturedBody = capturedBodies[0];
    expect(capturedBody.mode).toBe("card_quiz");
    expect(capturedBody.card_id).toBe("card-1");
    expect(capturedBody.card_text).toBe(rawCardText);
    expect(String(capturedBody.chatInput)).not.toContain(rawCardText);
    expect(String(capturedBody.chatInput)).not.toContain("[[CORRECTA:");
    expect(String(capturedBody.chatInput)).not.toContain("[[REFS:");

    const userMsg = useChatStore.getState().messages.find((m) => m.role === "user");
    expect(userMsg?.content).toBe("Mini-test · 1.1 Nutrición");
    expect(userMsg?.content).not.toContain(rawCardText);
  });
});
