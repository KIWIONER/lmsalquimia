import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthenticatedSession = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockGetCachedJson = vi.fn();
const mockSetCachedJson = vi.fn();

vi.mock("@/lib/auth/sessionAuth", () => ({
  ADMIN_PANEL_ROLES: ["admin", "teacher"],
  ADMIN_ONLY_ROLES: ["admin"],
  getAuthenticatedSession: (...args: unknown[]) => mockGetAuthenticatedSession(...args),
}));

vi.mock("@/lib/redis/rateLimiter", () => ({
  buildKnowledgeCacheKey: () => "cache:test",
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getCachedJson: (...args: unknown[]) => mockGetCachedJson(...args),
  setCachedJson: (...args: unknown[]) => mockSetCachedJson(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: vi.fn(() => ({
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { tenant_id: "default" } }),
          }),
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/aws/clients", () => ({
  getS3BucketName: () => "test-bucket",
  getS3Client: () => ({}),
  getSQSClient: () => ({ send: vi.fn() }),
  getSQSQueueUrl: () => "https://sqs.example.com/q",
}));

import { callCerebroVector, sanitizeTraceId } from "@/lib/shared/cerebroClient";
import { POST as cerebroPost } from "@/app/api/cerebro/route";
import { GET as storageViewGet } from "@/app/api/storage/view/route";
import { POST as jobsPost } from "@/app/api/jobs/route";

describe("AIS Phase 3 — BFF isolation, BOLA fixes & trace_id propagation", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CEREBRO_PY_URL = "http://cerebro.test";
    process.env.ALQUIMIA_BACKEND_API_KEY = "test-m2m-key";
    delete process.env.PAUSE_CEREBRO_AI;
    mockCheckRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockGetCachedJson.mockResolvedValue(null);
    mockSetCachedJson.mockResolvedValue(undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("sanitizeTraceId rejects CRLF injection and >64 chars", () => {
    expect(sanitizeTraceId("ok_trace-123")).toBe("ok_trace-123");
    const bad = sanitizeTraceId("bad\r\ninjected");
    expect(bad).not.toContain("\r");
    expect(bad).not.toContain("\n");
    expect(bad.length).toBeLessThanOrEqual(64);
    expect(sanitizeTraceId("x".repeat(65)).length).toBe(36);
  });

  it("/api/cerebro rejects forged userId (strict schema) and propagates sanitized X-Trace-Id with session.userId", async () => {
    mockGetAuthenticatedSession.mockResolvedValue({
      userId: "user-a-real-uuid",
      email: "a@example.com",
      role: "student",
      approved: true,
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ response: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    global.fetch = fetchMock as typeof fetch;

    // 1. Forged userId is rejected by strict Zod schema
    const forgedReq = new NextRequest("http://localhost:3000/api/cerebro", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Trace-Id": "bff_trace-forged-01",
      },
      body: JSON.stringify({
        query: "Que es el metabolismo?",
        sessionId: "sess-1",
        userId: "user-b-forged-id",
      }),
    });
    const forgedRes = await cerebroPost(forgedReq);
    expect(forgedRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Valid request uses session.userId and propagates X-Trace-Id + X-Correlation-Id
    const req = new NextRequest("http://localhost:3000/api/cerebro", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Trace-Id": "bff_trace-userA-01",
      },
      body: JSON.stringify({
        query: "Que es el metabolismo?",
        sessionId: "sess-1",
      }),
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Trace-Id")).toBe("bff_trace-userA-01");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const sentHeaders = init.headers as Record<string, string>;
    const sentBody = JSON.parse(init.body as string);
    expect(sentHeaders["X-Trace-Id"]).toBe("bff_trace-userA-01");
    expect(sentHeaders["X-Correlation-Id"]).toBe("bff_trace-userA-01");
    expect(sentBody.userId).toBe("user-a-real-uuid");
  });

  it("callCerebroVector propagates X-Trace-Id and X-Correlation-Id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    global.fetch = fetchMock as typeof fetch;

    const result = await callCerebroVector(
      "/api/vector/set-estado",
      { documento_id: "doc-1", estado: "borrador", tenant_id: "default" },
      "/test",
      "actualizar",
      "vec_trace-007"
    );
    expect(result.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    const sentHeaders = init.headers as Record<string, string>;
    expect(sentHeaders["X-Trace-Id"]).toBe("vec_trace-007");
    expect(sentHeaders["X-Correlation-Id"]).toBe("vec_trace-007");
  });

  it("/api/storage/view blocks comma/parentheses PostgREST filter characters (BOLA-4)", async () => {
    mockGetAuthenticatedSession.mockResolvedValue({
      userId: "user-a",
      email: "a@example.com",
      role: "student",
      approved: true,
    });

    for (const badKey of [
      "uploads/pdfs/a,url.eq.secret.pdf",
      "uploads/pdfs/test(1).pdf",
      "uploads/pdfs/test).pdf",
    ]) {
      const req = new NextRequest(
        `http://localhost:3000/api/storage/view?key=${encodeURIComponent(badKey)}`
      );
      const res = await storageViewGet(req);
      expect(res.status).toBe(400);
    }
  });

  it("/api/jobs fails closed when authenticated session has empty userId (BOLA-3)", async () => {
    mockGetAuthenticatedSession.mockResolvedValue({
      userId: "",
      email: "a@example.com",
      role: "teacher",
      approved: true,
    });
    process.env.SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";

    const req = new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobType: "pdf_structure",
        payload: { s3Key: "uploads/pdfs/u/test.pdf" },
      }),
    });

    const res = await jobsPost(req);
    expect(res.status).toBe(500);
  });
});
