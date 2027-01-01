import { DB_SCHEMA } from '@/lib/supabase/schema';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Esquema real verificado en Supabase para `nutricionista.pasos_completados`:
 *   - id UUID PRIMARY KEY
 *   - user_id UUID NOT NULL
 *   - document_slug TEXT NOT NULL
 *   - completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *
 * Convención de claves en `document_slug`:
 *   - Unidad completa: `<unidad>` (id del documento o slug)
 *   - Tarjeta (minicuestionario): `<unidad>::card:<cardId>`
 *
 * Políticas RLS: SELECT, INSERT y DELETE propios (`auth.uid() = user_id`),
 * sin política UPDATE, por lo que no se usa `upsert`.
 */
export const UNIT_COMPLETE_PASO_ID = 'unit_complete';
export const CARD_COMPLETE_PASO_PREFIX = 'card:';

export type ProgressSaveResult =
  | { ok: true }
  | { ok: false; reason: 'unauthenticated' | 'invalid_input' | 'error'; message: string };

export const UNAUTHENTICATED_PROGRESS_MESSAGE =
  'Inicia sesión para guardar tu progreso en esta lección.';

export const GENERIC_PROGRESS_ERROR_MESSAGE =
  'No se pudo guardar tu progreso en este momento. Inténtalo de nuevo.';

export const CARD_QUIZ_SOFT_LOCK_MESSAGE =
  'Responde todas las preguntas del minicuestionario para avanzar.';

export interface CardQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface SoftLockStatusInput {
  requireQuizToAdvance: boolean;
  isCardCompleted: boolean;
  answeredCount: number;
  totalQuestions: number;
}

/**
 * Evalúa el bloqueo blando por completado de una tarjeta:
 * - Si `requireQuizToAdvance` es `false`, permite avanzar siempre.
 * - Si la tarjeta ya está marcada como completada, permite avanzar.
 * - Si el alumno respondió todas las preguntas (1–3), permite avanzar
 *   aunque haya fallado alguna.
 */
export function canAdvancePastCard({
  requireQuizToAdvance,
  isCardCompleted,
  answeredCount,
  totalQuestions,
}: SoftLockStatusInput): boolean {
  if (!requireQuizToAdvance) return true;
  if (isCardCompleted) return true;
  if (totalQuestions <= 0) return false;
  return answeredCount >= totalQuestions;
}

export function buildCardPasoId(cardId: string): string {
  return `${CARD_COMPLETE_PASO_PREFIX}${cardId.trim()}`;
}

export function buildCardDocumentSlug(unidad: string, cardId: string): string {
  return `${unidad.trim()}::${CARD_COMPLETE_PASO_PREFIX}${cardId.trim()}`;
}

export function isCardDocumentSlug(slug: string): boolean {
  return slug.startsWith(CARD_COMPLETE_PASO_PREFIX) || slug.includes(`::${CARD_COMPLETE_PASO_PREFIX}`);
}

export function resolveUnidadKey(docId?: string | null, unitName?: string | null): string | null {
  const cleanDocId = typeof docId === 'string' ? docId.trim() : '';
  if (cleanDocId) return cleanDocId;
  const cleanUnitName = typeof unitName === 'string' ? unitName.trim() : '';
  return cleanUnitName || null;
}

export async function readUnitCompletion(
  client: SupabaseClient,
  params: { userId?: string | null; unidad?: string | null }
): Promise<boolean> {
  const userId = typeof params.userId === 'string' ? params.userId.trim() : '';
  const unidad = typeof params.unidad === 'string' ? params.unidad.trim() : '';
  if (!userId || !unidad) return false;

  const { data, error } = await client
    .schema(DB_SCHEMA)
    .from('pasos_completados')
    .select('id')
    .eq('user_id', userId)
    .eq('document_slug', unidad)
    .maybeSingle();

  if (error) {
    return false;
  }

  return Boolean(data?.id);
}

export async function saveCardCompletion(
  client: SupabaseClient,
  params: { userId?: string | null; unidad?: string | null; cardId?: string | null }
): Promise<ProgressSaveResult> {
  const userId = typeof params.userId === 'string' ? params.userId.trim() : '';
  if (!userId) {
    return {
      ok: false,
      reason: 'unauthenticated',
      message: UNAUTHENTICATED_PROGRESS_MESSAGE,
    };
  }

  const unidad = typeof params.unidad === 'string' ? params.unidad.trim() : '';
  const cardId = typeof params.cardId === 'string' ? params.cardId.trim() : '';
  if (!unidad || !cardId) {
    return {
      ok: false,
      reason: 'invalid_input',
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    };
  }

  const { error } = await client
    .schema(DB_SCHEMA)
    .from('pasos_completados')
    .insert({
      user_id: userId,
      document_slug: buildCardDocumentSlug(unidad, cardId),
    });

  // Idempotente ante conflicto de unicidad (23505).
  if (error && error.code !== '23505') {
    return {
      ok: false,
      reason: 'error',
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    };
  }

  return { ok: true };
}

export async function readCompletedCardIds(
  client: SupabaseClient,
  params: { userId?: string | null; unidad?: string | null }
): Promise<string[]> {
  const userId = typeof params.userId === 'string' ? params.userId.trim() : '';
  const unidad = typeof params.unidad === 'string' ? params.unidad.trim() : '';
  if (!userId || !unidad) return [];

  const { data, error } = await client
    .schema(DB_SCHEMA)
    .from('pasos_completados')
    .select('document_slug')
    .eq('user_id', userId);

  if (error || !Array.isArray(data)) return [];

  const unitPrefix = `${unidad}::${CARD_COMPLETE_PASO_PREFIX}`;
  return data
    .map((row) => (typeof row?.document_slug === 'string' ? row.document_slug.trim() : ''))
    .filter((slug) => slug.startsWith(unitPrefix))
    .map((slug) => slug.slice(unitPrefix.length))
    .filter(Boolean);
}

export async function saveUnitCompletion(
  client: SupabaseClient,
  params: { userId?: string | null; unidad?: string | null; completed: boolean }
): Promise<ProgressSaveResult> {
  const userId = typeof params.userId === 'string' ? params.userId.trim() : '';
  if (!userId) {
    return {
      ok: false,
      reason: 'unauthenticated',
      message: UNAUTHENTICATED_PROGRESS_MESSAGE,
    };
  }

  const unidad = typeof params.unidad === 'string' ? params.unidad.trim() : '';
  if (!unidad) {
    return {
      ok: false,
      reason: 'invalid_input',
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    };
  }

  if (params.completed) {
    const { error } = await client
      .schema(DB_SCHEMA)
      .from('pasos_completados')
      .insert({
        user_id: userId,
        document_slug: unidad,
      });

    // Si ya existe por restricción de unicidad (23505), consideramos el estado sincronizado.
    if (error && error.code !== '23505') {
      return {
        ok: false,
        reason: 'error',
        message: GENERIC_PROGRESS_ERROR_MESSAGE,
      };
    }

    return { ok: true };
  }

  const { error } = await client
    .schema(DB_SCHEMA)
    .from('pasos_completados')
    .delete()
    .eq('user_id', userId)
    .eq('document_slug', unidad);

  if (error) {
    return {
      ok: false,
      reason: 'error',
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    };
  }

  return { ok: true };
}
