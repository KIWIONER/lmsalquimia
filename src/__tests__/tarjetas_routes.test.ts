import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
const mockFrom = vi.fn();
const mockRpc = vi.fn();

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
      from: (table: string) => {
        const inner = mockFrom(table) || {};
        if (table === "profiles" && !inner.select) {
          const c = {
            select: () => c,
            eq: () => c,
            maybeSingle: async () => ({ data: { tenant_id: "default" }, error: null }),
          };
          return c;
        }
        if (table === "asignatura_collaborators" && !inner.select) {
          const c = {
            select: () => c,
            eq: () => c,
            maybeSingle: async () => ({ data: null, error: null }),
          };
          return c;
        }
        if (table === "tarjetas" && !inner.update) {
          inner.update = () => ({
            in: async () => ({ error: null }),
            eq: () => ({
              select: () => ({
                single: async () => ({ data: null, error: null }),
              }),
            }),
          });
        }
        if (table === "tarjetas" && !inner.select) {
          const makeSelectChain = () => {
            const chain: Record<string, unknown> = {
              eq: () => chain,
              in: () => chain,
              maybeSingle: async () => ({
                data: { id: "c1", documento_id: "doc-pub" },
                error: null,
              }),
              then: (resolve: (v: unknown) => unknown) =>
                resolve({
                  data: [{ id: "c2", documento_id: "doc-pub" }],
                  error: null,
                }),
            };
            return chain;
          };
          inner.select = makeSelectChain;
        }
        if (table === "documentos" && !inner.select) {
          const makeDocChain = () => {
            const chain: Record<string, unknown> = {
              eq: () => chain,
              maybeSingle: async () => ({
                data: {
                  id: "doc-pub",
                  nombre: "Tema 1",
                  carpeta: "nutricion",
                  estado: "publicado",
                  s3_key: null,
                  tenant_id: "default",
                  owner_id: "other-owner",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            };
            return chain;
          };
          inner.select = makeDocChain;
        }
        const wrapChain = (obj: Record<string, unknown>): Record<string, unknown> => {
          const proxy: Record<string, unknown> = { ...obj };
          for (const method of ["select", "eq", "in", "delete", "update", "insert"]) {
            const orig = obj[method];
            if (typeof orig === "function") {
              proxy[method] = (...args: unknown[]) => {
                const res = (orig as (...a: unknown[]) => unknown)(...args);
                if (res && typeof res === "object" && !("then" in res)) {
                  const rObj = res as Record<string, unknown>;
                  if (!rObj.eq) {
                    rObj.eq = () => wrapChain(rObj);
                  }
                  if (!rObj.in) {
                    rObj.in = () => wrapChain(rObj);
                  }
                  return wrapChain(rObj);
                }
                if (res && typeof res === "object" && "then" in res) {
                  const rObj = res as Record<string, unknown>;
                  return {
                    ...rObj,
                    eq: () => res,
                    in: () => res,
                    select: rObj.select || (() => res),
                  };
                }
                return res;
              };
            }
          }
          return proxy;
        };
        return wrapChain(inner);
      },
      rpc: mockRpc,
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
      "owner_id",
      "tenant_id",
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
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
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

    mockRpc.mockResolvedValue({
      data: [
        {
          id: "saved-0",
          documento_id: "doc-pub",
          titulo: "Nueva",
          contenido: "Texto",
          orden: 0,
          needs_review: false,
        },
      ],
      error: null,
    });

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
    expect(mockRpc).toHaveBeenCalledWith("replace_document_cards", {
      p_documento_id: "doc-pub",
      p_cards: [{ titulo: "Nueva", contenido: "Texto", orden: 0 }],
    });

    expect(fetchCalls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:8155/api/vector/delete-cards",
      "http://127.0.0.1:8155/api/vector/delete-cards",
      "http://127.0.0.1:8155/api/vector/index-document",
      "http://127.0.0.1:8155/api/vector/delete-document",
      "http://127.0.0.1:8155/api/vector/index-document",
    ]);
  });

  it("save_cards devuelve 400 ante cards no array, orden inválido o needs_review no booleano sin llamar a RPC ni Qdrant", async () => {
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

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const invalidPayloads = [
      { action: "save_cards", documento_id: "doc-1", cards: "not-an-array" },
      { action: "save_cards", documento_id: "doc-1", cards: null },
      { action: "save_cards", documento_id: "", cards: [] },
      { action: "save_cards", documento_id: "doc-1", cards: [{ titulo: "A", orden: -1 }] },
      { action: "save_cards", documento_id: "doc-1", cards: [{ titulo: "A", orden: 1.5 }] },
      { action: "save_cards", documento_id: "doc-1", cards: [{ titulo: "A", orden: "0" }] },
      { action: "save_cards", documento_id: "doc-1", cards: [{ titulo: "A", needs_review: "true" }] },
      { action: "save_cards", documento_id: "doc-1", cards: [{ titulo: "A", needs_review: 1 }] },
    ];

    for (const payload of invalidPayloads) {
      const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const res = await adminTarjetasPost(req);
      expect(res.status).toBe(400);
    }

    expect(mockRpc).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("save_cards es fail-closed si la RPC falla: error sanitizado y no llama a Qdrant delete ni index", async () => {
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

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    mockFrom.mockImplementation((table: string) => {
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
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    mockRpc.mockResolvedValue({
      data: null,
      error: new Error("function nutricionista.replace_document_cards does not exist leak"),
    });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_cards",
        documento_id: "doc-pub",
        cards: [{ titulo: "T1", contenido: "C1", orden: 0 }],
      }),
    });

    const res = await adminTarjetasPost(req);
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.correlation_id).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain("does not exist leak");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("save_cards en doc publicado llama a delete y luego reindexa con las filas devueltas por la RPC", async () => {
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
        return new Response(JSON.stringify({ success: true, indexed: 2 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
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
                  s3_key: "docs/tema1.pdf",
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const rpcRows = [
      { id: "rpc-1", documento_id: "doc-pub", titulo: "Uno", contenido: "C1", orden: 0, needs_review: false },
      { id: "rpc-2", documento_id: "doc-pub", titulo: "Dos", contenido: "C2", orden: 1, needs_review: true },
    ];
    mockRpc.mockResolvedValue({ data: rpcRows, error: null });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_cards",
        documento_id: "doc-pub",
        cards: [
          { id: "ignored-id", titulo: "Uno", contenido: "C1", orden: 0, needs_review: false },
          { titulo: "Dos", contenido: "C2", orden: 1, needs_review: true },
        ],
      }),
    });

    const res = await adminTarjetasPost(req);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.cards).toEqual(rpcRows);
    expect(body.qdrantSynced).toBe(true);
    expect(body.qdrantWarning).toBeNull();
    expect(mockRpc).toHaveBeenCalledWith("replace_document_cards", {
      p_documento_id: "doc-pub",
      p_cards: [
        { titulo: "Uno", contenido: "C1", orden: 0, needs_review: false },
        { titulo: "Dos", contenido: "C2", orden: 1, needs_review: true },
      ],
    });
    expect(fetchCalls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:8155/api/vector/delete-document",
      "http://127.0.0.1:8155/api/vector/index-document",
    ]);
    expect(fetchCalls[1].body.cards).toEqual(rpcRows);
  });

  it("save_cards en doc borrador llama a delete y NO reindexa", async () => {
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

    const fetchCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchCalls.push(url);
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
      if (table === "documentos") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "doc-draft",
                  nombre: "Borrador",
                  carpeta: "general",
                  estado: "borrador",
                  s3_key: null,
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    mockRpc.mockResolvedValue({
      data: [{ id: "rpc-1", documento_id: "doc-draft", titulo: "T1", contenido: "C1", orden: 0, needs_review: false }],
      error: null,
    });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_cards",
        documento_id: "doc-draft",
        cards: [{ titulo: "T1", contenido: "C1", orden: 0 }],
      }),
    });

    const res = await adminTarjetasPost(req);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.qdrantSynced).toBe(true);
    expect(fetchCalls).toEqual(["http://127.0.0.1:8155/api/vector/delete-document"]);
  });

  it("save_cards con cards: [] llama a delete y NO reindexa", async () => {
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

    const fetchCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchCalls.push(url);
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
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
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    mockRpc.mockResolvedValue({ data: [], error: null });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_cards",
        documento_id: "doc-pub",
        cards: [],
      }),
    });

    const res = await adminTarjetasPost(req);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.cards).toEqual([]);
    expect(body.qdrantSynced).toBe(true);
    expect(fetchCalls).toEqual(["http://127.0.0.1:8155/api/vector/delete-document"]);
  });

  it("save_cards propaga qdrantWarning explícito si falla Qdrant tras confirmar la RPC", async () => {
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

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("delete-document")) {
          return new Response(JSON.stringify({ detail: { error: "Qdrant down" } }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ success: true, indexed: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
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
                  tenant_id: "default",
                  owner_id: "admin-1",
                  asignatura_id: "asig-1",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    mockRpc.mockResolvedValue({
      data: [{ id: "rpc-1", documento_id: "doc-pub", titulo: "T1", contenido: "C1", orden: 0, needs_review: false }],
      error: null,
    });

    const req = new NextRequest("http://localhost:3100/api/admin/tarjetas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_cards",
        documento_id: "doc-pub",
        cards: [{ titulo: "T1", contenido: "C1", orden: 0 }],
      }),
    });

    const res = await adminTarjetasPost(req);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.qdrantSynced).toBe(false);
    expect(body.qdrantWarning).toContain("Qdrant down");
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
