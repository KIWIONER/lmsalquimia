import { describe, it, expect } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { resolvePostLoginPath, sanitizeCallbackNextPath } from "@/lib/auth/redirect";
import { hasPdfMagicBytes, validatePdfUploadMetadata } from "@/lib/security/pdfUploadValidation";
import { MAX_PDF_BYTES } from "@/lib/aws/jobContracts";
import { defaultRemarkPlugins, defaultRehypePlugins } from "@/lib/domain/markdownPlugins";

function collectHastNodes(node: unknown, out: Array<Record<string, unknown>> = []) {
  if (!node || typeof node !== "object") return out;
  const rec = node as Record<string, unknown>;
  out.push(rec);
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      collectHastNodes(child, out);
    }
  }
  return out;
}

describe("Security Sprint 2 — Regression Suite", () => {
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

  it("3. Redirección post-login por rol: bloquea open-redirect y acceso de student a /admin", () => {
    expect(resolvePostLoginPath("admin", null)).toBe("/admin");
    expect(resolvePostLoginPath("admin", "/admin/calendario")).toBe("/admin/calendario");
    expect(resolvePostLoginPath("admin", "//evil.com")).toBe("/dashboard");
    expect(resolvePostLoginPath("demo_teacher", null)).toBe("/admin");
    expect(resolvePostLoginPath("student", "/admin")).toBe("/dashboard");
    expect(resolvePostLoginPath("student", "/biblioteca")).toBe("/biblioteca");
    expect(resolvePostLoginPath("demo_student", null)).toBe("/dashboard");
  });

  it("4. Sanitización XSS: defaultRehypePlugins elimina <script>, <iframe>, <svg> y javascript:", () => {
    const processor = unified()
      .use(remarkParse)
      .use(defaultRemarkPlugins)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(defaultRehypePlugins);

    const maliciousMd = [
      "Texto normal **negrita**",
      "<script>alert(1)</script>",
      '<iframe src="https://evil.com"></iframe>',
      '<svg onload="alert(1)"><circle /></svg>',
      "[click](javascript:alert(1))",
    ].join("\n\n");

    const hast = processor.runSync(processor.parse(maliciousMd));
    const nodes = collectHastNodes(hast);
    const tags = nodes.filter((n) => n.type === "element").map((n) => n.tagName);

    expect(tags).not.toContain("script");
    expect(tags).not.toContain("iframe");
    expect(tags).not.toContain("svg");

    const links = nodes.filter((n) => n.type === "element" && n.tagName === "a");
    for (const link of links) {
      const props = (link.properties || {}) as Record<string, unknown>;
      expect(String(props.href || "")).not.toMatch(/^javascript:/i);
    }
  });
});
