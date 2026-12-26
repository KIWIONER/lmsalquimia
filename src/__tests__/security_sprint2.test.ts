import { describe, it, expect, afterEach } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { sanitizeCallbackNextPath } from "@/lib/auth/redirect";
import { hasPdfMagicBytes, validatePdfUploadMetadata } from "@/lib/security/pdfUploadValidation";
import { MAX_PDF_BYTES } from "@/lib/aws/jobContracts";
import { signAdminToken } from "@/lib/auth/adminAuth";
import { defaultRemarkPlugins, defaultRehypePlugins } from "@/lib/domain/markdownPlugins";

function collectHastNodes(node: any, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectHastNodes(child, out);
    }
  }
  return out;
}

describe("Security Sprint 2 — Regression Suite", () => {
  const originalJwtSecret = process.env.ADMIN_JWT_SECRET;

  afterEach(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.ADMIN_JWT_SECRET;
    } else {
      process.env.ADMIN_JWT_SECRET = originalJwtSecret;
    }
  });

  it("1. Open Redirect: bloquea rutas externas o maliciosas y preserva rutas internas válidas", () => {
    expect(sanitizeCallbackNextPath("//evil.com")).toBe("/dashboard");
    expect(sanitizeCallbackNextPath("https://evil.com")).toBe("/dashboard");
    expect(sanitizeCallbackNextPath("\\evil.com")).toBe("/dashboard");
    expect(sanitizeCallbackNextPath("javascript:alert(1)")).toBe("/dashboard");
    expect(sanitizeCallbackNextPath("/leccion/ud1")).toBe("/leccion/ud1");
    expect(sanitizeCallbackNextPath("/")).toBe("/");
  });

  it("2. Upload PDF: rechaza archivos sin cabecera %PDF- o mayores de 25 MB y acepta PDF válido", () => {
    expect(hasPdfMagicBytes(Buffer.from("MZ\x90\x00not-a-pdf", "ascii"))).toBe(false);
    expect(hasPdfMagicBytes(Buffer.from("%PDF-1.7\n...", "ascii"))).toBe(true);

    expect(
      validatePdfUploadMetadata({ name: "tema.pdf", size: MAX_PDF_BYTES + 1, type: "application/pdf" })
    ).not.toBeNull();
    expect(
      validatePdfUploadMetadata({ name: "tema.pdf", size: 1024, type: "application/pdf" })
    ).toBeNull();
  });

  it("3. Entropía ADMIN_JWT_SECRET: falla cerrado si la clave tiene menos de 32 caracteres", async () => {
    process.env.ADMIN_JWT_SECRET = "clave-corta-16ch";
    await expect(signAdminToken("admin@alquimia.es", "admin")).rejects.toThrow(/32 caracteres/);

    process.env.ADMIN_JWT_SECRET = "a".repeat(32);
    await expect(signAdminToken("admin@alquimia.es", "admin")).resolves.toBeTruthy();
  });

  it("4. Sanitización XSS: defaultRehypePlugins elimina <script>, <iframe>, <svg> y javascript:", () => {
    const processor = unified()
      .use(remarkParse)
      .use(defaultRemarkPlugins)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(defaultRehypePlugins);

    const maliciousMd = [
      'Texto normal **negrita**',
      '<script>alert(1)</script>',
      '<iframe src="https://evil.com"></iframe>',
      '<svg onload="alert(1)"><circle /></svg>',
      '[click](javascript:alert(1))',
    ].join("\n\n");

    const hast = processor.runSync(processor.parse(maliciousMd));
    const nodes = collectHastNodes(hast);
    const tags = nodes.filter((n) => n.type === "element").map((n) => n.tagName);

    expect(tags).not.toContain("script");
    expect(tags).not.toContain("iframe");
    expect(tags).not.toContain("svg");

    const links = nodes.filter((n) => n.type === "element" && n.tagName === "a");
    for (const link of links) {
      expect(String(link.properties?.href || "")).not.toMatch(/^javascript:/i);
    }
  });
});
