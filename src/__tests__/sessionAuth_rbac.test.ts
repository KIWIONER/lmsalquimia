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
      from: (table: string) => {
        const makeChain = () => {
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => chain,
            maybeSingle: async () => {
              if (table === "profiles") return { data: { tenant_id: "default" } };
              if (table === "asignatura_collaborators") return { data: null };
              if (table === "asignaturas") {
                return {
                  data: {
                    id: "asig-1",
                    tenant_id: "default",
                    slug: "nutricion",
                    owner_id: "another-owner",
                  },
                };
              }
              if (table === "tarjetas") {
                return { data: { id: "card-1", documento_id: "doc-123" } };
              }
              return {
                data: {
                  id: "doc-123",
                  carpeta: "alimentacion-equilibrada",
                  tenant_id: "default",
                  owner_id: "another-owner",
                  asignatura_id: "asig-1",
                },
              };
            },
            then: (resolve: (val: unknown) => unknown) =>
              resolve({
                data:
                  table === "tarjetas"
                    ? [{ id: "card-1", documento_id: "doc-123" }]
                    : [],
                error: null,
              }),
          };
          return chain;
        };
        return makeChain();
      },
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
import { POST as documentsPost } from "@/app/api/admin/documents/route";
import { POST as tarjetasPost } from "@/app/api/admin/tarjetas/route";
import { GET as accessRequestsGet } from "@/app/api/admin/access-requests/route";
import { POST as accessRequestDecisionPost } from "@/app/api/admin/access-requests/[id]/decision/route";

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

describe("Fase 3 — Dual Login, Approval Gate y RBAC Formal (sin cuentas demo)", () => {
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

  it("extractRoleFromSupabaseUser solo admite student, teacher y admin (rechaza roles demo/desconocidos)", () => {
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "admin" } })).toBe("admin");
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "teacher" } })).toBe("teacher");
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "student" } })).toBe("student");
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "demo_student" } })).toBeNull();
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "demo_teacher" } })).toBeNull();
    expect(extractRoleFromSupabaseUser({ app_metadata: { role: "superadmin" } })).toBeNull();
    expect(extractRoleFromSupabaseUser({})).toBe("student");
  });

  it("sessionAuth rechaza cookie legacy, roles demo y cuentas sin approved=true; admin pasa sin approved", async () => {
    const reqLegacy = new NextRequest("http://localhost:3100/api/admin/documents", {
      headers: { cookie: "alquimia_admin_session=cualquier-token-legacy" },
    });
    expect(await getAuthenticatedSession(reqLegacy)).toBeNull();

    for (const invalidRole of ["demo_teacher", "demo_student"]) {
      mockServerGetUser.mockResolvedValueOnce({
        data: {
          user: {
            id: `u-${invalidRole}`,
            email: `${invalidRole}@alquimia.es`,
            app_metadata: { role: invalidRole, approved: true },
          },
        },
        error: null,
      });
      expect(await getAuthenticatedSession()).toBeNull();
    }

    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-unapproved-student",
          email: "pending@alquimia.es",
          app_metadata: { role: "student" },
        },
      },
      error: null,
    });
    expect(await getAuthenticatedSession()).toBeNull();

    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-unapproved-teacher",
          email: "teacher@alquimia.es",
          app_metadata: { role: "teacher", approved: false },
        },
      },
      error: null,
    });
    expect(await getAuthenticatedSession()).toBeNull();

    // Admin permitido sin necesitar flag approved
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-admin",
          email: "director@lmsalquimia.com",
          app_metadata: { role: "admin" },
        },
      },
      error: null,
    });
    const adminSession = await getAuthenticatedSession();
    expect(adminSession?.role).toBe("admin");

    // Student y teacher aprobados pasan correctamente
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-student-ok",
          email: "student@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });
    expect((await getAuthenticatedSession())?.role).toBe("student");
  });

  it("middleware aplica fail-closed en /admin/* y /dashboard", async () => {
    const resAnon = await updateSession(
      new NextRequest("http://localhost:3100/admin", {
        headers: { cookie: "alquimia_admin_session=token-legacy-invalido" },
      })
    );
    expect(resAnon.status).toBe(307);
    expect(resAnon.headers.get("location")).toContain("/login/profesor?next=%2Fadmin");

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-dt",
          email: "old@alquimia.es",
          app_metadata: { role: "demo_teacher", approved: true },
        },
      },
      error: null,
    });
    const resDemoTeacher = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resDemoTeacher.status).toBe(307);
    expect(resDemoTeacher.headers.get("location")).toContain("error=unauthorized");

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-ds",
          email: "old-student@alquimia.es",
          app_metadata: { role: "demo_student", approved: true },
        },
      },
      error: null,
    });
    const resDemoStudent = await updateSession(new NextRequest("http://localhost:3100/dashboard"));
    expect(resDemoStudent.status).toBe(307);
    expect(resDemoStudent.headers.get("location")).toContain("error=unauthorized");

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-t-pend",
          email: "prof@alquimia.es",
          app_metadata: { role: "teacher", approved: false },
        },
      },
      error: null,
    });
    const resTeacherPending = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resTeacherPending.status).toBe(307);
    expect(resTeacherPending.headers.get("location")).toContain("error=pending_approval");

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-t-ok",
          email: "prof@alquimia.es",
          app_metadata: { role: "teacher", approved: true },
        },
      },
      error: null,
    });
    const resTeacherOk = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resTeacherOk.status).toBe(200);

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-s-pend",
          email: "alumno@alquimia.es",
          app_metadata: { role: "student" },
        },
      },
      error: null,
    });
    const resStudentPending = await updateSession(
      new NextRequest("http://localhost:3100/dashboard")
    );
    expect(resStudentPending.status).toBe(307);
    expect(resStudentPending.headers.get("location")).toContain("/login/alumno");
    expect(resStudentPending.headers.get("location")).toContain("error=pending_approval");

    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-admin",
          email: "director@lmsalquimia.com",
          app_metadata: { role: "admin" },
        },
      },
      error: null,
    });
    const resAdmin = await updateSession(new NextRequest("http://localhost:3100/admin"));
    expect(resAdmin.status).toBe(200);
  });

  it("resolvePostLoginPath redirige según rol formal y evita /login/*", () => {
    expect(resolvePostLoginPath("admin", null)).toBe("/admin");
    expect(resolvePostLoginPath("teacher", "/admin")).toBe("/admin");
    expect(resolvePostLoginPath("teacher", "/login/profesor")).toBe("/admin");
    expect(resolvePostLoginPath("student", "/admin")).toBe("/dashboard");
    expect(resolvePostLoginPath("student", "/login/alumno")).toBe("/dashboard");
    expect(resolvePostLoginPath("demo_teacher", "/admin")).toBe("/dashboard");
    expect(resolvePostLoginPath("demo_student", "/admin")).toBe("/dashboard");
  });

  it("teacher aprobado recibe 403 en endpoints exclusivos de admin", async () => {
    mockServerGetUser.mockResolvedValue({
      data: {
        user: {
          id: "u-teacher",
          email: "prof@alquimia.es",
          app_metadata: { role: "teacher", approved: true },
        },
      },
      error: null,
    });

    const resDatasets = await datasetsGet(
      new NextRequest("http://localhost:3100/api/admin/datasets?unit=UD1")
    );
    expect(resDatasets.status).toBe(403);

    const resListRequests = await accessRequestsGet(
      new NextRequest("http://localhost:3100/api/admin/access-requests")
    );
    expect(resListRequests.status).toBe(403);

    const resDecision = await accessRequestDecisionPost(
      new NextRequest(
        "http://localhost:3100/api/admin/access-requests/00000000-0000-4000-8000-000000000001/decision",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approve" }),
        }
      ),
      { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) }
    );
    expect(resDecision.status).toBe(403);

    const resDeleteDoc = await documentsPost(
      new NextRequest("http://localhost:3100/api/admin/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_document", id: "doc-123" }),
      })
    );
    expect(resDeleteDoc.status).toBe(403);

    const resDeleteFolder = await documentsPost(
      new NextRequest("http://localhost:3100/api/admin/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_asignatura", folder: "nutricion" }),
      })
    );
    expect(resDeleteFolder.status).toBe(403);

    const resBulkDelete = await tarjetasPost(
      new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bulk_delete", ids: ["card-1"] }),
      })
    );
    expect(resBulkDelete.status).toBe(403);
  });

  it("no existen referencias runtime a auth legacy ni cuentas demo en src/", () => {
    const files = listSourceFiles(path.resolve(process.cwd(), "src")).filter(
      (file) => !file.includes(`${path.sep}__tests__${path.sep}`)
    );
    const forbidden = [
      "/api/admin/auth/login",
      "ALLOW_LEGACY_ADMIN_AUTH",
      "alquimia_admin_session",
      "demo_student",
      "demo-student",
      "ALLOW_DEMO_STUDENT",
      "DEMO_STUDENT_EMAIL",
      "DEMO_STUDENT_PASSWORD",
      "demo_teacher",
      "DemoAlumno2026",
    ];
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf-8");
      for (const token of forbidden) {
        if (content.includes(token)) {
          violations.push(`${file} contains ${token}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("src/proxy.ts existe y no queda middleware.ts ignorado en la raíz", () => {
    const repoRoot = path.resolve(process.cwd());
    expect(existsSync(path.join(repoRoot, "src", "proxy.ts"))).toBe(true);
    expect(existsSync(path.join(repoRoot, "middleware.ts"))).toBe(false);
  });
});
