import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockSend = vi.fn();
const mockGetSignedUrl = vi.fn();
const mockVerifyAdminToken = vi.fn();
const mockGetUser = vi.fn();

vi.mock("@/lib/aws/clients", () => ({
  getS3BucketName: () => "alquimia-test-bucket",
  getS3Client: () => ({ send: mockSend }),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

vi.mock("@/lib/auth/adminAuth", () => ({
  ADMIN_COOKIE_NAME: "alquimia_admin_session",
  verifyAdminToken: (...args: unknown[]) => mockVerifyAdminToken(...args),
}));

import { GET } from "@/app/api/admin/datasets/route";
import { DATASET_INLINE_MAX_BYTES } from "@/lib/aws/jobContracts";

function makeRequest(query: string, withCookie = true): NextRequest {
  const headers: Record<string, string> = {};
  if (withCookie) {
    headers.cookie = "alquimia_admin_session=valid-token";
  }
  return new NextRequest(
    `http://localhost:3100/api/admin/datasets${query}`,
    { headers }
  );
}

function s3TextBody(text: string) {
  return {
    ContentLength: Buffer.byteLength(text, "utf-8"),
    Body: {
      transformToString: async () => text,
    },
  };
}

describe("GET /api/admin/datasets (S3 backend)", () => {
  const originalSource = process.env.DATASETS_SOURCE;
  const originalLegacy = process.env.ALLOW_LEGACY_ADMIN_AUTH;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DATASETS_SOURCE = "s3";
    process.env.ALLOW_LEGACY_ADMIN_AUTH = "true";
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockVerifyAdminToken.mockResolvedValue({
      email: "admin@alquimia.es",
      role: "admin",
    });
    mockGetSignedUrl.mockResolvedValue("https://signed.example.com/file.jsonl");
  });

  afterEach(() => {
    process.env.DATASETS_SOURCE = originalSource;
    process.env.ALLOW_LEGACY_ADMIN_AUTH = originalLegacy;
  });

  it("lista unidades y parsea JSON/JSONL desde S3 para una UD individual", async () => {
    mockSend.mockImplementation(async (cmd: { input: Record<string, unknown> }) => {
      if ("Delimiter" in cmd.input) {
        return {
          CommonPrefixes: [
            { Prefix: "datasets/alimentacion-equilibrada/consolidated/" },
            { Prefix: "datasets/alimentacion-equilibrada/UD2/" },
            { Prefix: "datasets/alimentacion-equilibrada/UD1/" },
          ],
        };
      }
      const key = String(cmd.input.Key || "");
      if (key.endsWith("/manifest.json")) {
        return s3TextBody(JSON.stringify({ unit: "UD1", total_palabras_hijos: 120 }));
      }
      if (key.endsWith("/sft_chatml.jsonl")) {
        return s3TextBody('{"messages":[{"role":"user","content":"hola"}]}\n{"messages":[{"role":"user","content":"adios"}]}\n');
      }
      if (key.endsWith("/rag_embeddings.jsonl")) {
        return s3TextBody('{"id":"c1","text_for_embedding":"Proteínas"}\n');
      }
      if (key.endsWith("/normalized_es.jsonl")) {
        return s3TextBody('{"page":1,"text":"Texto ES"}\n');
      }
      if (key.endsWith("/raw_extracted.jsonl")) {
        return s3TextBody('{"page":1,"text":"Texto GL"}\n');
      }
      const notFound = new Error("NoSuchKey");
      notFound.name = "NoSuchKey";
      throw notFound;
    });

    const res = await GET(makeRequest("?asignatura=alimentacion-equilibrada&unit=UD1"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.source).toBe("s3");
    expect(body.availableUnits).toEqual(["UD1", "UD2", "consolidated"]);
    expect(body.manifest).toEqual({ unit: "UD1", total_palabras_hijos: 120 });
    expect(body.counts).toEqual({ chatml: 2, rag: 1, pages: 1 });
    expect(body.truncated).toBeUndefined();
  });

  it("rechaza con 400 intentos de path traversal en asignatura o unit", async () => {
    const res1 = await GET(makeRequest("?asignatura=../etc&unit=UD1"));
    expect(res1.status).toBe(400);

    const res2 = await GET(makeRequest("?asignatura=alimentacion-equilibrada&unit=UD1/../UD2"));
    expect(res2.status).toBe(400);

    expect(mockSend).not.toHaveBeenCalled();
  });

  it("rechaza con 401 sin cookie y con 403 a demo_teacher", async () => {
    const res401 = await GET(makeRequest("?unit=UD1", false));
    expect(res401.status).toBe(401);

    mockVerifyAdminToken.mockResolvedValueOnce({
      email: "demo@alquimia.es",
      role: "demo_teacher",
    });
    const res403 = await GET(makeRequest("?unit=UD1", true));
    expect(res403.status).toBe(403);
  });

  it("devuelve presignedUrls cuando un archivo consolidado supera el límite inline de Vercel", async () => {
    mockSend.mockImplementation(async (cmd: { input: Record<string, unknown> }) => {
      if ("Delimiter" in cmd.input) {
        return {
          CommonPrefixes: [
            { Prefix: "datasets/alimentacion-equilibrada/consolidated/" },
          ],
        };
      }
      const key = String(cmd.input.Key || "");
      if (key.endsWith("/manifest_subject.json")) {
        return s3TextBody(JSON.stringify({ asignatura: "alimentacion-equilibrada" }));
      }
      if (key.endsWith("/sft_chatml_full.jsonl")) {
        return {
          ContentLength: DATASET_INLINE_MAX_BYTES + 1024,
          Body: { transformToString: async () => "" },
        };
      }
      if (key.endsWith("/rag_embeddings_full.jsonl")) {
        return s3TextBody('{"id":"r1"}\n');
      }
      const notFound = new Error("NoSuchKey");
      notFound.name = "NoSuchKey";
      throw notFound;
    });

    const res = await GET(makeRequest("?asignatura=alimentacion-equilibrada&unit=consolidated"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.truncated).toBe(true);
    expect(body.presignedUrls.chatml).toBe("https://signed.example.com/file.jsonl");
    expect(body.counts.rag).toBe(1);
    expect(body.counts.chatml).toBe(0);
    expect(mockGetSignedUrl).toHaveBeenCalledTimes(1);
  });

  it("devuelve 404 si la unidad no existe en S3", async () => {
    mockSend.mockImplementation(async (cmd: { input: Record<string, unknown> }) => {
      if ("Delimiter" in cmd.input) {
        return {
          CommonPrefixes: [{ Prefix: "datasets/alimentacion-equilibrada/UD1/" }],
        };
      }
      const notFound = new Error("NoSuchKey");
      notFound.name = "NoSuchKey";
      throw notFound;
    });

    const res = await GET(makeRequest("?asignatura=alimentacion-equilibrada&unit=UD99"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.availableUnits).toEqual(["UD1"]);
  });
});
