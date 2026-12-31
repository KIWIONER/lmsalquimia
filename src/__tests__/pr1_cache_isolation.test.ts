import { describe, expect, it } from "vitest";
import { buildKnowledgeCacheKey } from "@/lib/redis/rateLimiter";

describe("PR 1: aislamiento de caché en buildKnowledgeCacheKey", () => {
  it("genera claves distintas para tenants distintos con el mismo contenido", () => {
    const keyTenantA = buildKnowledgeCacheKey({
      tenantId: "tenant-alpha",
      action: "chat",
      topics: ["bioquimica/ud01"],
      query: "¿Qué es el ciclo de Krebs?",
      promptVersion: "v2",
    });

    const keyTenantB = buildKnowledgeCacheKey({
      tenantId: "tenant-beta",
      action: "chat",
      topics: ["bioquimica/ud01"],
      query: "¿Qué es el ciclo de Krebs?",
      promptVersion: "v2",
    });

    expect(keyTenantA).toBeTruthy();
    expect(keyTenantB).toBeTruthy();
    expect(keyTenantA).not.toBe(keyTenantB);
    expect(keyTenantA).toContain("tenant-alpha");
    expect(keyTenantB).toContain("tenant-beta");
  });

  it("genera claves distintas para quizzes con diferente numQuestions o mode", () => {
    const base = {
      tenantId: "tenant-alpha",
      action: "generate_quiz",
      topics: ["dietetica/ud02"],
      difficulty: 5,
      promptVersion: "v2",
    };

    const q5Practice = buildKnowledgeCacheKey({ ...base, numQuestions: 5, mode: "practice" });
    const q10Practice = buildKnowledgeCacheKey({ ...base, numQuestions: 10, mode: "practice" });
    const q5Exam = buildKnowledgeCacheKey({ ...base, numQuestions: 5, mode: "exam" });

    expect(q5Practice).not.toBe(q10Practice);
    expect(q5Practice).not.toBe(q5Exam);
    expect(q10Practice).not.toBe(q5Exam);
  });

  it("es fail-closed y devuelve null cuando tenantId es nulo, vacío o solo espacios", () => {
    expect(
      buildKnowledgeCacheKey({
        tenantId: null,
        action: "chat",
        query: "hola",
      })
    ).toBeNull();

    expect(
      buildKnowledgeCacheKey({
        tenantId: undefined,
        action: "generate_quiz",
        topics: ["ud01"],
      })
    ).toBeNull();

    expect(
      buildKnowledgeCacheKey({
        tenantId: "   ",
        action: "chat",
        query: "hola",
      })
    ).toBeNull();
  });
});
