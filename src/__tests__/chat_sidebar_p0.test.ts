import { describe, expect, it } from "vitest";
import {
  evaluateOptionSelection,
  extractCorrectOptionId,
  stripInternalTags,
} from "@/components/ChatSidebar";

describe("ChatSidebar P0 evaluation and tag stripping", () => {
  it("strips [[CORRECTA: X]], [[COMPLETADO]] and [[REFS:...]] from display text", () => {
    const raw =
      "Explicación clara.\n[[CORRECTA: b]]\n[[REFS: frase uno | frase dos]]\n[[COMPLETADO]]";
    const cleaned = stripInternalTags(raw);
    expect(cleaned).toBe("Explicación clara.");
    expect(cleaned).not.toContain("[[CORRECTA:");
    expect(cleaned).not.toContain("[[COMPLETADO]]");
    expect(cleaned).not.toContain("[[REFS:");
  });

  it("does NOT mark an option as correct when text says ¡CORRECTO! without [[CORRECTA: X]]", () => {
    const aiTextWithoutTag =
      "✅ ¡CORRECTO! Excelente intento, pero recuerda revisar tu respuesta.";
    expect(extractCorrectOptionId(aiTextWithoutTag)).toBeNull();
    expect(evaluateOptionSelection("a", aiTextWithoutTag)).toEqual({
      correctOptId: null,
      isCorrect: null,
    });
  });

  it("evaluates strictly against explicit [[CORRECTA: X]] tag", () => {
    const aiTextWithTag = "Respuesta evaluada.\n[[CORRECTA: b]]";
    expect(extractCorrectOptionId(aiTextWithTag)).toBe("b");
    expect(evaluateOptionSelection("b", aiTextWithTag)).toEqual({
      correctOptId: "b",
      isCorrect: true,
    });
    expect(evaluateOptionSelection("a", aiTextWithTag)).toEqual({
      correctOptId: "b",
      isCorrect: false,
    });
  });

  it("strips and parses [[CORRECTA: b)]] with optional closing parenthesis", () => {
    const aiTextWithParen = "La respuesta seleccionada es incorrecta.\n\n[[CORRECTA: b)]]\n\nExplicación.";
    expect(extractCorrectOptionId(aiTextWithParen)).toBe("b");
    expect(evaluateOptionSelection("b", aiTextWithParen)).toEqual({
      correctOptId: "b",
      isCorrect: true,
    });
    const cleaned = stripInternalTags(aiTextWithParen);
    expect(cleaned).not.toContain("[[CORRECTA:");
    expect(cleaned).toContain("La respuesta seleccionada es incorrecta.");
    expect(cleaned).toContain("Explicación.");
  });
});
