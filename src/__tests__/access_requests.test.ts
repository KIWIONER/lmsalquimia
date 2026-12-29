import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockInsert = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: vi.fn(() => ({
    schema: () => ({
      from: () => ({
        insert: mockInsert,
      }),
    }),
    from: () => ({
      insert: mockInsert,
    }),
  })),
}));

import { POST as accessRequestsPost } from "@/app/api/access-requests/route";

describe("POST /api/access-requests (acceso formal con aprobación manual)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsert.mockResolvedValue({ error: null });
  });

  it("valida con Zod y rechaza payloads inválidos o rol admin con 400", async () => {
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

  it("silencia honeypot con 202 sin insertar en BD", async () => {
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

  it("no revela duplicados pendientes (23505 -> 202 genérico)", async () => {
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

  it("persiste solicitud válida normalizando email y devuelve 202", async () => {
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
