import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

describe("PR-RAG-3: paridad history, identidad Profesor Alquimia y citas", () => {
  it("valida history con máximo 6 turnos y roles user/assistant", () => {
    const sixTurns = Array.from({ length: 6 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turno ${i}`,
    }));
    expect(
      CerebroChatRequestSchema.safeParse({
        action: "chat",
        chatInput: "Seguimiento",
        history: sixTurns,
      }).success
    ).toBe(true);

    expect(
      CerebroChatRequestSchema.safeParse({
        action: "chat",
        chatInput: "Demasiados",
        history: [...sixTurns, { role: "user", content: "Extra" }],
      }).success
    ).toBe(false);
  });

  it("chatStore envía historial acotado y persiste citations recibidas", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            response: "Respuesta con cita.",
            citations: [
              {
                documento_id: "doc-1",
                titulo: "1.1 Nutrición",
                unidad: "1.1 Nutrición",
                pagina_inicio: 4,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    useChatStore.setState({
      messages: [
        { role: "assistant", content: "Hola. Soy el Profesor Alquimia." },
        { role: "user", content: "¿Qué es nutrición?" },
        { role: "system_info", content: "Procesando...", status: "done" },
        { role: "assistant", content: "⚠️ Error temporal." },
      ],
    });

    await useChatStore.getState().sendMessage("¿Y alimentación?");

    expect(capturedBodies).toHaveLength(1);
    const history = capturedBodies[0].history as Array<{ role: string; content: string }>;
    expect(history).toEqual([
      { role: "assistant", content: "Hola. Soy el Profesor Alquimia." },
      { role: "user", content: "¿Qué es nutrición?" },
    ]);

    const lastMsg = useChatStore.getState().messages[useChatStore.getState().messages.length - 1];
    expect(lastMsg.citations).toHaveLength(1);
    expect(lastMsg.citations?.[0].pagina_inicio).toBe(4);
  });

  it("ChatSidebar usa Profesor Alquimia (sin Cerebro) y renderiza chips de citations", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/ChatSidebar.tsx"),
      "utf8"
    );

    expect(source).toContain("Profesor Alquimia");
    expect(source).not.toContain("Soy Cerebro");
    expect(source).not.toContain("Agente Alquimia");
    expect(source).toContain("Fuentes citadas");
    expect(source).toContain("msg.citations");
  });
});
