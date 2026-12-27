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
      if (table === "documentos") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: "doc-1", nombre: "Tema 1", carpeta: "nutricion", s3_key: null },
                error: null,
              }),
            }),
          }),
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      }
      if (table === "tarjetas") {
        return {
          select: () => ({
            eq: () => ({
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
            }),
          }),
          delete: () => ({
            eq: async () => ({ error: null }),
          }),
          insert: () => ({
            select: async () => ({
              data: [{ id: "card-1", titulo: "Intro", contenido: "Contenido válido", orden: 0 }],
              error: null,
            }),
          }),
        };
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
});
