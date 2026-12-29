import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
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

import { POST as cerebroPost } from "../app/api/cerebro/route";

describe("Fase 3: /api/cerebro filtro publicado y fail-closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "student-rag-v2-test",
          email: "student@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rechaza con 400 cualquier intento de pasar includeDrafts o estado desde el cliente", async () => {
    const req = new NextRequest("http://localhost:3100/api/cerebro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "¿Qué es el ATP?",
        includeDrafts: true,
        estado: "borrador",
      }),
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(400);
  });

  it("reenvía X-Correlation-Id y propaga 502/503 con mensaje genérico y correlation_id", async () => {
    let seenCorrelationId: string | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined;
        seenCorrelationId = headers?.["X-Correlation-Id"] ?? null;
        return new Response(JSON.stringify({ detail: "internal embedding error" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    const req = new NextRequest("http://localhost:3100/api/cerebro", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-correlation-id": "corr-rag-503",
      },
      body: JSON.stringify({ query: "glucemia basal" }),
    });

    const res = await cerebroPost(req);
    const data = await res.json();

    expect(res.status).toBe(503);
    expect(seenCorrelationId).toBe("corr-rag-503");
    expect(data.correlation_id).toBe("corr-rag-503");
    expect(JSON.stringify(data)).not.toContain("internal embedding error");
  });
});
