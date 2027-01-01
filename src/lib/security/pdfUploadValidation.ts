import { MAX_PDF_BYTES } from "@/lib/aws/jobContracts";

export const MAX_PDF_PAGES = 150;

export interface PdfUploadMetadata {
  name: string;
  size: number;
  type?: string;
}

export function validatePdfUploadMetadata(file: PdfUploadMetadata): string | null {
  if (file.size <= 0 || file.size > MAX_PDF_BYTES) {
    return `El archivo PDF debe tener entre 1 byte y ${MAX_PDF_BYTES / (1024 * 1024)} MB.`;
  }
  if (!file.name.toLowerCase().endsWith(".pdf") || (file.type && file.type !== "application/pdf")) {
    return "Solo se permiten archivos con extensión .pdf y MIME application/pdf.";
  }
  return null;
}

export function hasPdfMagicBytes(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

/**
 * Estima de forma determinista el número de páginas de un PDF antes de encolar.
 * Fail-closed: si está cifrado (`/Encrypt`), no tiene marcadores legibles o supera `maxPages`,
 * devuelve un mensaje de error claro.
 */
export function validatePdfStructureAndPages(
  buffer: Buffer,
  maxPages: number = MAX_PDF_PAGES
): string | null {
  if (!hasPdfMagicBytes(buffer)) {
    return "El archivo no contiene una cabecera PDF válida (%PDF-).";
  }

  const latin = buffer.toString("latin1");
  if (/\/Encrypt\b/.test(latin)) {
    return "No se permiten archivos PDF cifrados o protegidos con contraseña.";
  }

  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 0;

  if (pageCount === 0) {
    // Fallback para PDFs con /Count explícito en el árbol /Pages
    const countMatch = latin.match(/\/Count\s+(\d+)/);
    const declaredCount = countMatch ? Number(countMatch[1]) : 0;
    if (!Number.isFinite(declaredCount) || declaredCount <= 0) {
      return "La estructura del PDF no es legible o no contiene páginas válidas.";
    }
    if (declaredCount > maxPages) {
      return `El PDF supera el límite máximo permitido de ${maxPages} páginas (${declaredCount}).`;
    }
    return null;
  }

  if (pageCount > maxPages) {
    return `El PDF supera el límite máximo permitido de ${maxPages} páginas (${pageCount}).`;
  }

  return null;
}
