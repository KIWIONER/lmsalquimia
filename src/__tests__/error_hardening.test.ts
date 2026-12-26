import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
const mockVerifyAdminToken = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

vi.mock("@/lib/auth/adminAuth", () => ({
  ADMIN_COOKIE_NAME: "admin_session",
  verifyAdminToken: (...args: unknown[]) => mockVerifyAdminToken(...args),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(async () => {
    throw new Error("SECRET_DB_TOKEN_S3_INTERNAL");
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    schema: () => ({
      from: () => ({
        select: () => ({
          order: () => ({
            order: async () => {
              throw new Error("SECRET_DB_TOKEN_SUPABASE_INTERNAL");
            },
          }),
        }),
      }),
    }),
  })),
}));

import { POST as cerebroPost } from "../app/api/cerebro/route";
import { GET as storageViewGet } from "../app/api/storage/view/route";
import { GET as adminDocumentsGet } from "../app/api/admin/documents/route";

describe("Error Hardening (No Internal Error Leakage)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("AWS_S3_BUCKET", "test-bucket");
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role");
    vi.stubEnv("ALLOW_LEGACY_ADMIN_AUTH", "true");
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("SECRET_DB_TOKEN_CEREBRO_INTERNAL"))
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("1. /api/cerebro returns opaque 503 with correlation_id and no details", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: { id: "user-1", email: "student@alquimia.es" } },
      error: null,
    });
    mockVerifyAdminToken.mockResolvedValue(null);

    const req = new NextRequest("http://localhost:3100/api/cerebro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "nutricion" }),
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.details).toBeUndefined();
    expect(body.correlation_id).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("SECRET_DB_TOKEN");
  });

  it("2. /api/storage/view returns opaque 500 with correlation_id and no details", async () => {
    mockVerifyAdminToken.mockResolvedValue({ email: "admin@alquimia.es", role: "admin" });

    const req = new NextRequest(
      "http://localhost:3100/api/storage/view?key=uploads/pdfs/doc.pdf",
      {
        headers: { cookie: "admin_session=valid-token" },
      }
    );

    const res = await storageViewGet(req);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.details).toBeUndefined();
    expect(body.correlation_id).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("SECRET_DB_TOKEN");
  });

  it("3. /api/admin/documents GET returns opaque 500 with correlation_id and no error.message leak", async () => {
    mockVerifyAdminToken.mockResolvedValue({ email: "admin@alquimia.es", role: "admin" });

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "admin_session=valid-token" },
    });

    const res = await adminDocumentsGet(req);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.details).toBeUndefined();
    expect(body.correlation_id).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("SECRET_DB_TOKEN");
  });
});
