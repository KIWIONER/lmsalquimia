import { MAX_PDF_BYTES } from "@/lib/aws/jobContracts";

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
