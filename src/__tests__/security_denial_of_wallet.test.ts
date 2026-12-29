import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(async () => "https://test-bucket.s3.eu-west-1.amazonaws.com/signed.pdf"),
}));

import { POST as cerebroPost } from "../app/api/cerebro/route";
import { GET as storageViewGet } from "../app/api/storage/view/route";

describe("Anti Denial-of-Wallet & Kill-Switches", () => {
  const originalPause = process.env.PAUSE_CEREBRO_AI;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AWS_S3_BUCKET", "test-bucket");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED mock"))
    );
    delete process.env.PAUSE_CEREBRO_AI;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (originalPause === undefined) delete process.env.PAUSE_CEREBRO_AI;
    else process.env.PAUSE_CEREBRO_AI = originalPause;
  });

  it("1. devuelve 503 con Cache-Control: no-store cuando PAUSE_CEREBRO_AI=true", async () => {
    process.env.PAUSE_CEREBRO_AI = "true";
    const req = new NextRequest("http://localhost:3100/api/cerebro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "hola" }),
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("2. devuelve 429 en /api/cerebro cuando un student aprobado supera el rate limit de chat", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "student-chat-rl-test",
          email: "student@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });

    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const req = new NextRequest("http://localhost:3100/api/cerebro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "nutricion" }),
      });
      const res = await cerebroPost(req);
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }

    expect(lastStatus).toBe(429);
  });

  it("3. devuelve 429 en /api/storage/view al superar el límite de descargas", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "student-rate-limit-test",
          email: "student@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });

    let lastStatus = 0;
    for (let i = 0; i < 61; i++) {
      const req = new NextRequest(
        "http://localhost:3100/api/storage/view?key=uploads/pdfs/student-rate-limit-test/doc.pdf"
      );
      const res = await storageViewGet(req);
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }

    expect(lastStatus).toBe(429);
  });
});
