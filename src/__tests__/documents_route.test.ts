import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
const mockFrom = vi.fn();
const mockS3Send = vi.fn();

vi.mock("@/lib/aws/clients", () => ({
  getS3BucketName: vi.fn(() => "test-alquimia-bucket"),
  getS3Client: vi.fn(() => ({
    send: mockS3Send,
  })),
}));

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

import { POST as documentsPost } from "../app/api/admin/documents/route";

describe("/api/admin/documents puerto default 8155 y avisos Qdrant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    delete process.env.CEREBRO_PY_URL;
    delete process.env.CEREBRO_INDEX_TIMEOUT_MS;

    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "admin-test",
          email: "admin@alquimia.es",
          app_metadata: { role: "admin", approved: true },
        },
      },
      error: null,
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "profiles") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: { tenant_id: "default" }, error: null }),
        };
        return chain;
      }
      if (table === "documentos") {
        const docRow = {
          id: "doc-1",
          nombre: "Tema 1",
          carpeta: "nutricion",
          s3_key: null,
          tenant_id: "default",
          owner_id: "admin-test",
          asignatura_id: "asig-1",
        };
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: docRow, error: null }),
          single: async () => ({ data: docRow, error: null }),
          update: () => chain,
          delete: () => chain,
          then: (resolve: (v: unknown) => unknown) => resolve({ data: [docRow], error: null }),
        };
        return chain;
      }
      if (table === "tarjetas") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: async () => ({
            data: [
              {
                id: "card-1",
                titulo: "Intro",
                contenido: "Contenido válido",
                orden: 0,
                needs_review: false,
                content_hash: null,
              },
            ],
            error: null,
          }),
          delete: () => chain,
          insert: () => ({
            select: async () => ({
              data: [{ id: "card-1", titulo: "Intro", contenido: "Contenido válido", orden: 0 }],
              error: null,
            }),
          }),
          then: (resolve: (v: unknown) => unknown) => resolve({ error: null }),
        };
        return chain;
      }
      return {};
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("structure usa 127.0.0.1:8155 por defecto cuando CEREBRO_PY_URL no está definida", async () => {
    let seenUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seenUrl = url;
        return new Response(
          JSON.stringify({ cards: [{ titulo: "Intro", contenido: "Texto", orden: 0, pagina: 1 }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "structure",
        doc_id: "doc-1",
        pdf_url: "https://example.com/tema1.pdf",
      }),
    });

    const res = await documentsPost(req);
    expect(res.status).toBe(200);
    expect(seenUrl).toBe("http://127.0.0.1:8155/api/pdf/structure");
  });

  it("publish_document devuelve qdrantWarning explícito si index-document responde !ok", async () => {
    let seenUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seenUrl = url;
        return new Response(
          JSON.stringify({
            detail: { error: "Índice vectorial no disponible.", correlation_id: "corr-idx-503" },
          }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "publish_document", id: "doc-1" }),
    });

    const res = await documentsPost(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(seenUrl).toBe("http://127.0.0.1:8155/api/vector/index-document");
    expect(data.qdrantIndexed).toBe(false);
    expect(data.qdrantWarning).toContain("HTTP 503");
    expect(data.qdrantWarning).toContain("corr-idx-503");
  });

  it("publish_document informa timeout explícito en qdrantWarning", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("The operation timed out.");
        err.name = "TimeoutError";
        throw err;
      })
    );

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "publish_document", id: "doc-1" }),
    });

    const res = await documentsPost(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.qdrantIndexed).toBe(false);
    expect(data.qdrantWarning).toContain("Timeout (30000 ms)");
  });

  it("unpublish_document pasa a borrador y propaga set-estado a Qdrant", async () => {
    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "unpublish_document", id: "doc-1" }),
    });

    const res = await documentsPost(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.estado).toBe("borrador");
    expect(data.qdrantSynced).toBe(true);
    expect(fetchCalls).toEqual([
      {
        url: "http://127.0.0.1:8155/api/vector/set-estado",
        body: {
          documento_id: "doc-1",
          estado: "borrador",
          tenant_id: "default",
          owner_id: "admin-test",
          asignatura_id: "asig-1",
          actor_user_id: "admin-test",
        },
      },
    ]);
  });

  it("delete_document elimina vectores en Qdrant y borra s3_key solo si existe", async () => {
    mockS3Send.mockResolvedValue({});
    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    // Caso 1: sin s3_key
    mockFrom.mockImplementation((table: string) => {
      if (table === "profiles") {
        const c = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: { tenant_id: "default" }, error: null }) };
        return c;
      }
      if (table === "documentos") {
        const doc = {
          id: "doc-no-s3",
          s3_key: null,
          tenant_id: "default",
          owner_id: "admin-test",
          asignatura_id: "asig-1",
        };
        const c = {
          select: () => c,
          eq: () => c,
          maybeSingle: async () => ({ data: doc, error: null }),
          delete: () => c,
          then: (resolve: (v: unknown) => unknown) => resolve({ error: null }),
        };
        return c;
      }
      const c = { delete: () => c, eq: () => c, then: (resolve: (v: unknown) => unknown) => resolve({ error: null }) };
      return c;
    });

    const req1 = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_document", id: "doc-no-s3" }),
    });
    const res1 = await documentsPost(req1);
    expect(res1.status).toBe(200);
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(fetchCalls[0]).toEqual({
      url: "http://127.0.0.1:8155/api/vector/delete-document",
      body: {
        documento_id: "doc-no-s3",
        tenant_id: "default",
        owner_id: "admin-test",
        asignatura_id: "asig-1",
        actor_user_id: "admin-test",
      },
    });

    // Caso 2: con s3_key
    mockFrom.mockImplementation((table: string) => {
      if (table === "profiles") {
        const c = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: { tenant_id: "default" }, error: null }) };
        return c;
      }
      if (table === "documentos") {
        const doc = {
          id: "doc-with-s3",
          s3_key: "uploads/pdfs/doc.pdf",
          tenant_id: "default",
          owner_id: "admin-test",
          asignatura_id: "asig-1",
        };
        const c = {
          select: () => c,
          eq: () => c,
          maybeSingle: async () => ({ data: doc, error: null }),
          delete: () => c,
          then: (resolve: (v: unknown) => unknown) => resolve({ error: null }),
        };
        return c;
      }
      const c = { delete: () => c, eq: () => c, then: (resolve: (v: unknown) => unknown) => resolve({ error: null }) };
      return c;
    });

    const req2 = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_document", id: "doc-with-s3" }),
    });
    const res2 = await documentsPost(req2);
    const data2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(data2.s3Warning).toBeNull();
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    expect(mockS3Send.mock.calls[0][0].input).toEqual({
      Bucket: "test-alquimia-bucket",
      Key: "uploads/pdfs/doc.pdf",
    });
  });

  it("delete_asignatura propaga borrado a Qdrant y limpia s3_keys de la carpeta", async () => {
    mockS3Send.mockResolvedValue({});
    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );

    mockFrom.mockImplementation((table: string) => {
      if (table === "profiles") {
        const c = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: { tenant_id: "default" }, error: null }) };
        return c;
      }
      if (table === "asignaturas") {
        const c = {
          select: () => c,
          eq: () => c,
          maybeSingle: async () => ({
            data: { id: "asig-1", tenant_id: "default", slug: "nutricion", owner_id: "admin-test" },
            error: null,
          }),
          delete: () => c,
          then: (resolve: (v: unknown) => unknown) => resolve({ error: null }),
        };
        return c;
      }
      if (table === "documentos") {
        const c = {
          select: () => c,
          eq: () => c,
          delete: () => c,
          then: (resolve: (v: unknown) => unknown) =>
            resolve({
              data: [
                { id: "d1", s3_key: "uploads/pdfs/a.pdf" },
                { id: "d2", s3_key: null },
              ],
              error: null,
            }),
        };
        return c;
      }
      const c = { delete: () => c, eq: () => c, then: (resolve: (v: unknown) => unknown) => resolve({ error: null }) };
      return c;
    });

    const req = new NextRequest("http://localhost:3100/api/admin/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_asignatura", folder: "nutricion" }),
    });
    const res = await documentsPost(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.qdrantSynced).toBe(true);
    expect(data.s3Warning).toBeNull();
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    expect(fetchCalls).toEqual([
      {
        url: "http://127.0.0.1:8155/api/vector/delete-asignatura",
        body: {
          tenant_id: "default",
          asignatura_id: "asig-1",
          asignatura: "nutricion",
          owner_id: "admin-test",
          actor_user_id: "admin-test",
        },
      },
    ]);
  });
});
