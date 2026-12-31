import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Identificador de paso usado para marcar una unidad completa en
 * `nutricionista.pasos_completados` (columna `paso_id TEXT NOT NULL`).
 *
 * Esquema verificado en `supabase/migrations/2026112501_base_tables.sql`:
 *   - user_id UUID NOT NULL
 *   - unidad TEXT NOT NULL
 *   - paso_id TEXT NOT NULL
 *   - completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *   - UNIQUE (user_id, unidad, paso_id)
 *
 * Políticas RLS en `supabase/migrations/2026112503_rls_policies.sql`:
 *   - SELECT, INSERT y DELETE propios (`auth.uid() = user_id`).
 *   - Sin política UPDATE, por lo que no se debe usar `upsert`.
 */
export const UNIT_COMPLETE_PASO_ID = 'unit_complete';

export type ProgressSaveResult =
  | { ok: true }
  | { ok: false; reason: 'unauthenticated' | 'invalid_input' | 'error'; message: string };

export const UNAUTHENTICATED_PROGRESS_MESSAGE =
  'Inicia sesión para guardar tu progreso en esta lección.';

export const GENERIC_PROGRESS_ERROR_MESSAGE =
  'No se pudo guardar tu progreso en este momento. Inténtalo de nuevo.';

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
    .schema('nutricionista')
    .from('pasos_completados')
    .select('id')
    .eq('user_id', userId)
    .eq('unidad', unidad)
    .eq('paso_id', UNIT_COMPLETE_PASO_ID)
    .maybeSingle();

  if (error) {
    return false;
  }

  return Boolean(data?.id);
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
      .schema('nutricionista')
      .from('pasos_completados')
      .insert({
        user_id: userId,
        unidad,
        paso_id: UNIT_COMPLETE_PASO_ID,
      });

    // Si ya existe por UNIQUE(user_id, unidad, paso_id), consideramos el estado sincronizado.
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
    .schema('nutricionista')
    .from('pasos_completados')
    .delete()
    .eq('user_id', userId)
    .eq('unidad', unidad)
    .eq('paso_id', UNIT_COMPLETE_PASO_ID);

  if (error) {
    return {
      ok: false,
      reason: 'error',
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    };
  }

  return { ok: true };
}
