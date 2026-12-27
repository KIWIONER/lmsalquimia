import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
const mockFrom = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    schema: () => ({
      from: mockFrom,
    }),
  })),
}));

import { POST as adminTarjetasPost } from "../app/api/admin/tarjetas/route";
import { GET as lessonTarjetasGet } from "../app/api/lesson/tarjetas/route";

describe("/api/admin/tarjetas RBAC, whitelist y propagación Qdrant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    delete process.env.CEREBRO_PY_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("bloquea con 403 a teacher en delete_card, save_cards y bulk_delete", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "teacher-1",
          email: "docente@alquimia.es",
          app_metadata: { role: "teacher", approved: true },
        },
      },
      error: null,
    });

    for (const payload of [
      { action: "delete_card", id: "c1" },
      { action: "save_cards", documento_id: "doc-1", cards: [] },
      { action: "bulk_delete", ids: ["c1", "c2"] },
    ]) {
      const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const res = await adminTarjetasPost(req);
      expect(res.status).toBe(403);
    }
  });

  it("add_card aplica whitelist estricta y no propaga campos inyectados", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "admin-1",
          email: "admin@alquimia.es",
          app_metadata: { role: "admin", approved: true },
        },
      },
      error: null,
    });

    let insertedRow: Record<string, unknown> | null = null;
    mockFrom.mockImplementation((table: string) => {
      if (table === "tarjetas") {
        return {
          insert: (row: Record<string, unknown>) => {
            insertedRow = row;
            return {
              select: () => ({
                single: async () => ({
                  data: { id: "new-1", ...row },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      if (table === "documentos") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: "doc-1", estado: "borrador" },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "add_card",
        card: {
          id: "forged-id",
          documento_id: "doc-1",
          titulo: "Título válido",
          contenido: "Contenido",
          orden: 2,
          needs_review: true,
          updated_at: "1999-01-01T00:00:00Z",
          evil_column: "DROP TABLE",
        },
      }),
    });

    const res = await adminTarjetasPost(req);
    expect(res.status).toBe(200);
    expect(insertedRow).not.toBeNull();
    expect(Object.keys(insertedRow!).sort()).toEqual([
      "contenido",
      "documento_id",
      "needs_review",
      "orden",
      "titulo",
      "updated_at",
    ]);
    expect(insertedRow!["updated_at"]).not.toBe("1999-01-01T00:00:00Z");
  });

  it("add_card devuelve 400 si needs_review no es boolean u orden no es entero no negativo", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "admin-1",
          email: "admin@alquimia.es",
          app_metadata: { role: "admin", approved: true },
        },
      },
      error: null,
    });

    const invalidCards = [
      { documento_id: "doc-1", needs_review: "true" },
      { documento_id: "doc-1", needs_review: 1 },
      { documento_id: "doc-1", needs_review: null },
      { documento_id: "doc-1", orden: -1 },
      { documento_id: "doc-1", orden: 1.5 },
      { documento_id: "doc-1", orden: "0" },
      { documento_id: "doc-1", orden: null },
    ];

    for (const card of invalidCards) {
      const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add_card", card }),
      });
      const res = await adminTarjetasPost(req);
      expect(res.status).toBe(400);
    }
  });

  it("propaga delete_card, bulk_delete, update_card (si publicado) y save_cards hacia Qdrant", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "admin-1",
          email: "admin@alquimia.es",
          app_metadata: { role: "admin", approved: true },
        },
      },
      error: null,
    });

    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        return new Response(JSON.stringify({ success: true, indexed: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
      if (table === "tarjetas") {
        return {
          delete: () => ({
            eq: async () => ({ error: null }),
            in: async () => ({ error: null }),
          }),
          update: () => ({
            eq: () => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: "c1",
                    documento_id: "doc-pub",
                    titulo: "Editado",
                    contenido: "Nuevo texto",
                    orden: 0,
                  },
                  error: null,
                }),
              }),
            }),
          }),
          insert: (rows: Record<string, unknown>[]) => ({
            select: async () => ({
              data: rows.map((r, i) => ({ id: `saved-${i}`, ...r })),
              error: null,
            }),
          }),
        };
      }
      if (table === "documentos") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "doc-pub",
                  nombre: "Tema 1",
                  carpeta: "nutricion",
                  estado: "publicado",
                  s3_key: null,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const r1 = await adminTarjetasPost(
      new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_card", id: "c1" }),
      })
    );
    expect(r1.status).toBe(200);

    const r2 = await adminTarjetasPost(
      new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bulk_delete", ids: ["c2", "c3"] }),
      })
    );
    expect(r2.status).toBe(200);

    const r3 = await adminTarjetasPost(
      new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_card",
          id: "c1",
          fields: { titulo: "Editado", contenido: "Nuevo texto" },
        }),
      })
    );
    expect(r3.status).toBe(200);

    const r4 = await adminTarjetasPost(
      new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_cards",
          documento_id: "doc-pub",
          cards: [{ titulo: "Nueva", contenido: "Texto", orden: 0 }],
        }),
      })
    );
    expect(r4.status).toBe(200);

    expect(fetchCalls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:8155/api/vector/delete-cards",
      "http://127.0.0.1:8155/api/vector/delete-cards",
      "http://127.0.0.1:8155/api/vector/index-document",
      "http://127.0.0.1:8155/api/vector/delete-document",
      "http://127.0.0.1:8155/api/vector/index-document",
    ]);
  });
});

describe("/api/lesson/tarjetas auth y sanitización de errores", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  });

  it("devuelve 401 si no hay sesión autenticada", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });

    const req = new NextRequest("http://localhost:3100/api/lesson/tarjetas?doc_id=doc-1");
    const res = await lessonTarjetasGet(req);
    expect(res.status).toBe(401);
  });

  it("permite leer tarjetas publicadas a student aprobado", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "student-1",
          email: "alumno@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "documentos") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "doc-1", estado: "publicado" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({
              data: [{ id: "c1", titulo: "Intro", contenido: "Texto" }],
              error: null,
            }),
          }),
        }),
      };
    });

    const req = new NextRequest("http://localhost:3100/api/lesson/tarjetas?doc_id=doc-1");
    const res = await lessonTarjetasGet(req);
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.cards).toHaveLength(1);
  });

  it("sanitiza errores 500 sin exponer error.message crudo", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "student-1",
          email: "alumno@alquimia.es",
          app_metadata: { role: "student", approved: true },
        },
      },
      error: null,
    });

    mockFrom.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: new Error("sensitive postgres connection string leak"),
            }),
          }),
        }),
      }),
    }));

    const req = new NextRequest("http://localhost:3100/api/lesson/tarjetas?doc_id=doc-1");
    const res = await lessonTarjetasGet(req);
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.correlation_id).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("sensitive postgres connection string leak");
  });
});
