import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockSignInWithPassword = vi.fn();
const mockSignOut = vi.fn();
const mockInsert = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      signInWithPassword: mockSignInWithPassword,
      signOut: mockSignOut,
    },
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: vi.fn(() => ({
    from: () => ({
      insert: mockInsert,
    }),
  })),
}));

import { POST as demoStudentPost } from "@/app/api/auth/demo-student/route";
import { POST as accessRequestsPost } from "@/app/api/access-requests/route";

describe("Endpoints públicos de acceso formal y Demo Alumno", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSignOut.mockResolvedValue({ error: null });
    mockInsert.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("POST /api/auth/demo-student falla cerrado (403) si ALLOW_DEMO_STUDENT !== 'true'", async () => {
    vi.stubEnv("ALLOW_DEMO_STUDENT", "false");
    const req = new NextRequest("http://localhost:3100/api/auth/demo-student", {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.1" },
    });
    const res = await demoStudentPost(req);
    expect(res.status).toBe(403);
    expect(mockSignInWithPassword).not.toHaveBeenCalled();
  });

  it("POST /api/auth/demo-student devuelve 503 si faltan credenciales en env vars", async () => {
    vi.stubEnv("ALLOW_DEMO_STUDENT", "true");
    vi.stubEnv("DEMO_STUDENT_EMAIL", "");
    vi.stubEnv("DEMO_STUDENT_PASSWORD", "");
    const req = new NextRequest("http://localhost:3100/api/auth/demo-student", {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.2" },
    });
    const res = await demoStudentPost(req);
    expect(res.status).toBe(503);
  });

  it("POST /api/auth/demo-student rechaza y cierra sesión si el usuario no tiene role === 'demo_student'", async () => {
    vi.stubEnv("ALLOW_DEMO_STUDENT", "true");
    vi.stubEnv("DEMO_STUDENT_EMAIL", "demo@example.com");
    vi.stubEnv("DEMO_STUDENT_PASSWORD", "server-secret-password");
    mockSignInWithPassword.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-wrong-role",
          email: "demo@example.com",
          app_metadata: { role: "admin" },
        },
      },
      error: null,
    });

    const req = new NextRequest("http://localhost:3100/api/auth/demo-student", {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.3" },
    });
    const res = await demoStudentPost(req);
    expect(res.status).toBe(403);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it("POST /api/auth/demo-student inicia sesión y evita open-redirect cuando todo es válido", async () => {
    vi.stubEnv("ALLOW_DEMO_STUDENT", "true");
    vi.stubEnv("DEMO_STUDENT_EMAIL", "demo@example.com");
    vi.stubEnv("DEMO_STUDENT_PASSWORD", "server-secret-password");
    mockSignInWithPassword.mockResolvedValueOnce({
      data: {
        user: {
          id: "u-demo-ok",
          email: "demo@example.com",
          app_metadata: { role: "demo_student" },
        },
      },
      error: null,
    });

    const req = new NextRequest("http://localhost:3100/api/auth/demo-student", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.0.4" },
      body: JSON.stringify({ next: "//evil.com" }),
    });
    const res = await demoStudentPost(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.redirectTo).toBe("/dashboard");
  });

  it("POST /api/access-requests valida con Zod y rechaza payloads inválidos con 400", async () => {
    const req = new NextRequest("http://localhost:3100/api/access-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.1.1" },
      body: JSON.stringify({
        fullName: "A",
        email: "no-es-un-email",
        requestedRole: "admin",
      }),
    });
    const res = await accessRequestsPost(req);
    expect(res.status).toBe(400);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("POST /api/access-requests silencia honeypot con 202 sin insertar en BD", async () => {
    const req = new NextRequest("http://localhost:3100/api/access-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.1.2" },
      body: JSON.stringify({
        fullName: "Bot Spammer",
        email: "bot@spam.example",
        requestedRole: "student",
        website: "https://spam-link.example",
      }),
    });
    const res = await accessRequestsPost(req);
    expect(res.status).toBe(202);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("POST /api/access-requests no revela duplicados pendientes (23505 -> 202 genérico)", async () => {
    mockInsert.mockResolvedValueOnce({ error: { code: "23505" } });
    const req = new NextRequest("http://localhost:3100/api/access-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.1.3" },
      body: JSON.stringify({
        fullName: "Ana Docente",
        email: "ana@centro.es",
        requestedRole: "teacher",
        institution: "IES Salud",
      }),
    });
    const res = await accessRequestsPost(req);
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(JSON.stringify(body).toLowerCase()).not.toContain("existe");
  });

  it("POST /api/access-requests persiste solicitud válida y devuelve 202", async () => {
    const req = new NextRequest("http://localhost:3100/api/access-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "10.0.1.4" },
      body: JSON.stringify({
        fullName: "Carlos Alumno",
        email: "Carlos@Alumno.ES",
        requestedRole: "student",
      }),
    });
    const res = await accessRequestsPost(req);
    expect(res.status).toBe(202);
    expect(mockInsert).toHaveBeenCalledWith([
      expect.objectContaining({
        email: "carlos@alumno.es",
        full_name: "Carlos Alumno",
        requested_role: "student",
        status: "pending",
      }),
    ]);
  });
});
