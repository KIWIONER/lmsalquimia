export interface OcrQualityBadgeInfo {
  needsReview: boolean;
  score: number | null;
  reasons: string[];
}

export interface OcrMetadataLike {
  ocr_needs_review?: unknown;
  ocr_quality_score?: unknown;
  ocr_reasons?: unknown;
  review_notes?: Record<string, unknown> | null;
  verification_report?: Record<string, unknown> | null;
}

/**
 * Extrae metadatos de calidad OCR emitidos por `health_pdf_pipeline.py`
 * (ya sea en la raíz del objeto o anidados en `review_notes` / `verification_report`).
 * Nunca inventa `needsReview=true` si el indicador no es estrictamente booleano `true`.
 */
export function extractOcrBadgeInfo(
  source: OcrMetadataLike | null | undefined
): OcrQualityBadgeInfo {
  if (!source || typeof source !== 'object') {
    return { needsReview: false, score: null, reasons: [] };
  }

  const nested =
    source.review_notes && typeof source.review_notes === 'object'
      ? source.review_notes
      : source.verification_report && typeof source.verification_report === 'object'
        ? source.verification_report
        : null;

  const rawFlag =
    source.ocr_needs_review === true || nested?.ocr_needs_review === true;

  const rawScore =
    typeof source.ocr_quality_score === 'number'
      ? source.ocr_quality_score
      : typeof nested?.ocr_quality_score === 'number'
        ? nested.ocr_quality_score
        : null;

  const candidateReasons = Array.isArray(source.ocr_reasons)
    ? source.ocr_reasons
    : Array.isArray(nested?.ocr_reasons)
      ? nested.ocr_reasons
      : [];

  const reasons = candidateReasons
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());

  return {
    needsReview: rawFlag,
    score: rawScore,
    reasons,
  };
}

export function formatOcrBadgeTooltip(info: OcrQualityBadgeInfo): string {
  const parts: string[] = [];
  if (info.score !== null) {
    parts.push(`Calidad OCR: ${Math.round(info.score * 100)}%`);
  }
  if (info.reasons.length > 0) {
    parts.push(`Motivos: ${info.reasons.join(', ')}`);
  }
  return parts.length > 0
    ? parts.join(' · ')
    : 'Se detectaron posibles erratas de OCR. Conviene revisar el texto contra el PDF original.';
}
