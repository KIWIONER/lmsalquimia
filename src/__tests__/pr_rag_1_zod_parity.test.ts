import { describe, expect, it } from "vitest";
import { CerebroQuizRequestSchema, parseCerebroRequest } from "@/lib/schemas/cerebro";

describe("PR-RAG-1: paridad Zod <-> Pydantic en cerebro.ts", () => {
  it("rechaza numQuestions > 25 para igualar QuizGenerationRequest de Pydantic", () => {
    const res = CerebroQuizRequestSchema.safeParse({
      action: "generate_quiz",
      selectedTopics: ["bioquimica/ud1"],
      numQuestions: 26,
      mode: "practice",
    });

    expect(res.success).toBe(false);
  });

  it("acepta numQuestions = 25 y modos válidos practice/exam", () => {
    const practice = parseCerebroRequest({
      action: "generate_quiz",
      selectedTopics: ["bioquimica/ud1"],
      numQuestions: 25,
      mode: "practice",
    });
    const exam = parseCerebroRequest({
      action: "generate_quiz",
      topics: ["bioquimica/ud1"],
      numQuestions: 10,
      mode: "exam",
    });

    expect(practice.success).toBe(true);
    expect(exam.success).toBe(true);
  });

  it("rechaza modo inválido", () => {
    const res = CerebroQuizRequestSchema.safeParse({
      action: "generate_quiz",
      selectedTopics: ["bioquimica/ud1"],
      mode: "invalid",
    });

    expect(res.success).toBe(false);
  });
});
