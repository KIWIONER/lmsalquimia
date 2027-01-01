import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import LibraryExplorer from "@/components/LibraryExplorer";

const mockRequireRole = vi.fn();
const mockS3Send = vi.fn();
const mockMaybeSingle = vi.fn();
const mockInsertSingle = vi.fn();

vi.mock("@/lib/auth/sessionAuth", () => ({
  ADMIN_PANEL_ROLES: new Set(["admin", "teacher"]),
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

vi.mock("@/lib/aws/clients", () => ({
  getS3BucketName: () => "test-bucket",
  getS3Client: () => ({ send: mockS3Send }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    schema: () => ({
      from: () => {
        const queryChain = {
          eq: () => queryChain,
          maybeSingle: mockMaybeSingle,
        };
        return {
          select: () => queryChain,
          insert: () => ({
            select: () => ({
              single: mockInsertSingle,
            }),
          }),
        };
      },
    }),
  }),
}));

describe("PR 4: 409 Conflict idempotente en /api/admin/upload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = "https://mock.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-key";
    mockRequireRole.mockResolvedValue({
      ok: true,
      session: { userId: "teacher-1", role: "teacher" },
    });
  });

  it("devuelve 409 y existingDocument sin subir a S3 si ya existe el documento", async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { tenant_id: "tenant-a" }, error: null })
      .mockResolvedValueOnce({
        data: {
          id: "doc-existing-1",
          nombre: "Tema 1",
          carpeta: "bioquimica",
          url: "s3://test-bucket/old.pdf",
          estado: "borrador",
          tenant_id: "tenant-a",
        },
        error: null,
      });

    const { POST } = await import("@/app/api/admin/upload/route");
    const pdfBytes = Buffer.from("%PDF-1.4\n/Type /Page\n%test content\n");
    const file = new File([pdfBytes], "Tema 1.pdf", { type: "application/pdf" });
    const formData = new FormData();
    formData.append("file", file);
    formData.append("asignatura", "Bioquímica");

    const req = new NextRequest("http://localhost:3100/api/admin/upload", {
      method: "POST",
      body: formData,
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe("DUPLICATE_DOCUMENT");
    expect(body.existingDocument.id).toBe("doc-existing-1");
    expect(body.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(mockInsertSingle).not.toHaveBeenCalled();
  });
});

describe("PR 4: AbortController en polling de useDocumentEditor", () => {
  it("cancela polling al desmontar y maneja 409 con acción Abrir existente", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/admin/editor/hooks/useDocumentEditor.ts"),
      "utf8"
    );

    expect(source).toContain("pollingAbortRef");
    expect(source).toContain("new AbortController()");
    expect(source).toContain("pollingAbortRef.current?.abort()");
    expect(source).toContain("signal.aborted");
    expect(source).toContain("res.status === 409");
    expect(source).toContain("Abrir existente");
    expect(source).not.toContain("alert(");
  });
});

describe("PR 4: LibraryExplorer estado vacío accionable", () => {
  it("renderiza empty state en español con CTA cuando modules está vacío", () => {
    const html = renderToStaticMarkup(LibraryExplorer({ modules: [] }));

    expect(html).toContain("Aún no hay unidades publicadas");
    expect(html).toContain("Volver al inicio");
    expect(html).toContain('href="/dashboard"');
  });
});
