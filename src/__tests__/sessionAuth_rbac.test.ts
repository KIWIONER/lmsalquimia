import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockServerGetUser = vi.fn();
const mockMiddlewareGetUser = vi.fn();
const mockVerifyAdminToken = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockServerGetUser,
    },
  })),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mockMiddlewareGetUser,
    },
  })),
}));

vi.mock("@/lib/auth/adminAuth", () => ({
  ADMIN_COOKIE_NAME: "alquimia_admin_session",
  verifyAdminToken: (...args: unknown[]) => mockVerifyAdminToken(...args),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    schema: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { carpeta: "alimentacion-equilibrada" } }),
          }),
        }),
      }),
    }),
  })),
}));

import {
  extractRoleFromSupabaseUser,
  getAuthenticatedSession,
} from "@/lib/auth/sessionAuth";
import { updateSession } from "@/lib/supabase/middleware";
import { GET as datasetsGet } from "@/app/api/admin/datasets/route";
import { POST as uploadPost } from "@/app/api/admin/upload/route";
import { POST as documentsPost } from "@/app/api/admin/documents/route";

describe("Fase 2 — RBAC Supabase y modo dual", () => {
  const originalLegacy = process.env.ALLOW_LEGACY_ADMIN_AUTH;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ALLOW_LEGACY_ADMIN_AUTH;
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role");
    mockServerGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockMiddlewareGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockVerifyAdminToken.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalLegacy === undefined) {
      delete process.env.ALLOW_LEGACY_ADMIN_AUTH;
    } else {
      process.env.ALLOW_LEGACY_ADMIN_AUTH = originalLegacy;
    }
  });

  it("extractRoleFromSupabaseUser solo confía en app_metadata.role", () => {
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "admin" } })).toBe("admin");
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "demo_teacher" } })).toBe(
      "demo_teacher"
    );
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "demo_student" } })).toBe(
      "demo_student"
    );
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "superadmin" } })).toBe(
      "student"
    );
    expect(extractRoleFromSupabaseUser({})).toBe("student");
  });

  it("sessionAuth prioriza Supabase sobre la cookie legacy aunque ALLOW_LEGACY_ADMIN_AUTH=true", async () => {
    process.env.ALLOW_LEGACY_ADMIN_AUTH = "true";
    mockServerGetUser.mockResolvedValue({
      data: {
        user: {
          id: "supa-user-1",
          email: "director@agencialquimia.com",
          app_metadata: { role: "admin" },
        },
      },
      error: null,
    });
    mockVerifyAdminToken.mockResolvedValue({
      email: "legacy@alquimia.es",
      role: "demo_teacher",
    });

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "alquimia_admin_session=legacy-token" },
    });
    const session = await getAuthenticatedSession(req);
    expect(session).toEqual({
      userId: "supa-user-1",
      email: "director@agencialquimia.com",
      role: "admin",
      source: "supabase",
    });
    expect(mockVerifyAdminToken).not.toHaveBeenCalled();
  });

  it("sessionAuth rechaza cookie legacy si ALLOW_LEGACY_ADMIN_AUTH no es true", async () => {
    process.env.ALLOW_LEGACY_ADMIN_AUTH = "false";
    mockVerifyAdminToken.mockResolvedValue({
      email: "director@agencialquimia.com",
      role: "admin",
    });

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "alquimia_admin_session=legacy-token" },
    });
    const session = await getAuthenticatedSession(req);
    expect(session).toBeNull();
    expect(mockVerifyAdminToken).not.toHaveBeenCalled();
  });

  it("sessionAuth acepta cookie legacy únicamente cuando ALLOW_LEGACY_ADMIN_AUTH=true", async () => {
    process.env.ALLOW_LEGACY_ADMIN_AUTH = "true";
    mockVerifyAdminToken.mockResolvedValue({
      email: "director@agencialquimia.com",
      role: "admin",
    });

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "alquimia_admin_session=legacy-token" },
    });
    const session = await getAuthenticatedSession(req);
    expect(session).toEqual({
      userId: "legacy:director@agencialquimia.com",
      email: "director@agencialquimia.com",
      role: "admin",
      source: "legacy_cookie",
    });
  });

  it("middleware redirige /admin a /login?next=/admin sin sesión y con rol student", async () => {
    // 1. Sin sesión
    const resAnon = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resAnon.status).toBe(307);
    expect(resAnon.headers.get("location")).toContain("/login?next=%2Fadmin");

    // 2. Sesión Supabase con rol student
    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: { id: "u-student", email: "alumno@alquimia.es", app_metadata: { role: "student" } },
      },
      error: null,
    });
    const resStudent = await updateSession(
      new NextRequest("http://localhost:3100/admin/calendario")
    );
    expect(resStudent.status).toBe(307);
    expect(resStudent.headers.get("location")).toContain(
      "/login?next=%2Fadmin%2Fcalendario"
    );

    // 3. Sesión Supabase con rol admin -> permitido
    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: { id: "u-admin", email: "director@agencialquimia.com", app_metadata: { role: "admin" } },
      },
      error: null,
    });
    const resAdmin = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resAdmin.status).toBe(200);
  });

  it("demo_teacher recibe 403 en /api/admin/datasets, /api/admin/upload y borrado en /api/admin/documents", async () => {
    mockServerGetUser.mockResolvedValue({
      data: {
        user: {
          id: "u-demo-teacher",
          email: "profesor.demo@alquimia.es",
          app_metadata: { role: "demo_teacher" },
        },
      },
      error: null,
    });

    const resDatasets = await datasetsGet(
      new NextRequest("http://localhost:3100/api/admin/datasets?unit=UD1")
    );
    expect(resDatasets.status).toBe(403);

    const resUpload = await uploadPost(
      new NextRequest("http://localhost:3100/api/admin/upload", { method: "POST" })
    );
    expect(resUpload.status).toBe(403);

    const resDelete = await documentsPost(
      new NextRequest("http://localhost:3100/api/admin/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: "doc-123" }),
      })
    );
    expect(resDelete.status).toBe(403);
  });
});
