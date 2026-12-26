import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const mockServerGetUser = vi.fn();
const mockMiddlewareGetUser = vi.fn();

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
import { resolvePostLoginPath } from "@/lib/auth/redirect";
import { GET as datasetsGet } from "@/app/api/admin/datasets/route";
import { POST as uploadPost } from "@/app/api/admin/upload/route";
import { POST as documentsPost } from "@/app/api/admin/documents/route";

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("Fase 2 Cutover — Supabase Auth exclusivo y RBAC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role");
    mockServerGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockMiddlewareGetUser.mockResolvedValue({ data: { user: null }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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

  it("sessionAuth rechaza cualquier cookie legacy alquimia_admin_session", async () => {
    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "alquimia_admin_session=cualquier-token-legacy" },
    });
    const session = await getAuthenticatedSession(req);
    expect(session).toBeNull();
  });

  it("middleware redirige /admin sin sesión, con cookie legacy o con rol student", async () => {
    const resAnon = await updateSession(
      new NextRequest("http://localhost:3100/admin", {
        headers: { cookie: "alquimia_admin_session=token-legacy-invalido" },
      })
    );
    expect(resAnon.status).toBe(307);
    expect(resAnon.headers.get("location")).toContain("/login?next=%2Fadmin");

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

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: { id: "u-admin", email: "director@lmsalquimia.com", app_metadata: { role: "admin" } },
      },
      error: null,
    });
    const resAdmin = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resAdmin.status).toBe(200);
  });

  it("resolvePostLoginPath redirige según rol y evita /admin para alumnos", () => {
    expect(resolvePostLoginPath("admin", null)).toBe("/admin");
    expect(resolvePostLoginPath("demo_teacher", "/admin")).toBe("/admin");
    expect(resolvePostLoginPath("student", "/admin")).toBe("/dashboard");
    expect(resolvePostLoginPath("student", "/login")).toBe("/dashboard");
    expect(resolvePostLoginPath("admin", "/login")).toBe("/admin");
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

  it("no existen llamadas a /api/admin/auth/login en src/ (código cliente/servidor)", () => {
    const files = listSourceFiles(path.resolve(process.cwd(), "src")).filter(
      (file) => !file.includes(`${path.sep}__tests__${path.sep}`)
    );
    const matches = files.filter((file) =>
      readFileSync(file, "utf-8").includes("/api/admin/auth/login")
    );
    expect(matches).toEqual([]);
  });
});
