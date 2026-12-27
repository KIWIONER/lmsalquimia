import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { callCerebroVector } from '@/lib/shared/cerebroClient';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

interface CardInput {
  id?: string;
  titulo?: string;
  contenido?: string;
  orden?: number;
  needs_review?: boolean;
}

interface DocumentMeta {
  id: string;
  nombre?: string | null;
  carpeta?: string | null;
  estado?: string | null;
  s3_key?: string | null;
}

function getSupabaseAdmin() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Configuración de Supabase de servidor incompleta.');
  }
  return createClient(supabaseUrl, serviceRoleKey);
}

async function syncPublishedCardsToQdrant(
  supabaseAdmin: ReturnType<typeof getSupabaseAdmin>,
  documentoId: string,
  cards: Record<string, unknown>[],
  logContext: string
): Promise<{ synced: boolean; warning: string | null }> {
  if (cards.length === 0) {
    return { synced: true, warning: null };
  }
  const { data: doc } = await supabaseAdmin
    .schema('nutricionista')
    .from('documentos')
    .select('id, nombre, carpeta, estado, s3_key')
    .eq('id', documentoId)
    .maybeSingle();

  const meta = doc as DocumentMeta | null;
  if (!meta || meta.estado !== 'publicado') {
    return { synced: false, warning: null };
  }

  const res = await callCerebroVector(
    '/api/vector/index-document',
    {
      documento_id: meta.id,
      asignatura: meta.carpeta || 'general',
      documento_origen: meta.nombre || meta.id,
      estado: 'publicado',
      s3_key: meta.s3_key || undefined,
      cards,
    },
    logContext,
    'reindexar tarjetas'
  );
  return { synced: res.ok, warning: res.warning };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: 'No autorizado',
    });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const docId = searchParams.get('doc_id');
    if (!docId) return NextResponse.json({ cards: [] });

    const supabaseAdmin = getSupabaseAdmin();

    const { data, error } = await supabaseAdmin
      .schema('nutricionista')
      .from('tarjetas')
      .select('*')
      .eq('documento_id', docId)
      .order('orden', { ascending: true });

    if (error) throw error;
    return NextResponse.json({ success: true, cards: data || [] });
  } catch (error: unknown) {
    const logger = createRequestLogger('/api/admin/tarjetas [GET]');
    logger.error('Admin Tarjetas GET Error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'No se pudieron obtener las tarjetas.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: 'No autorizado',
    });
    if (!auth.ok) return auth.response;
    const { session } = auth;

    const body = await request.json();
    const { action, documento_id, cards, id, fields, card, ids } = body;

    const supabaseAdmin = getSupabaseAdmin();

    // Borrados y reemplazo completo de tarjetas quedan restringidos exclusivamente a admin
    if (
      (action === 'bulk_delete' || action === 'delete_card' || action === 'save_cards') &&
      session.role !== 'admin'
    ) {
      return NextResponse.json(
        { error: 'Solo el administrador puede eliminar o reemplazar tarjetas.' },
        { status: 403 }
      );
    }

    if (action === 'update_card' && id && fields && typeof fields === 'object') {
      const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (fields.titulo !== undefined) updateData.titulo = fields.titulo;
      if (fields.contenido !== undefined) updateData.contenido = fields.contenido;
      if (fields.orden !== undefined) updateData.orden = fields.orden;
      if (fields.needs_review !== undefined) updateData.needs_review = Boolean(fields.needs_review);

      const { data, error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .update(updateData)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;

      let qdrantSynced = false;
      let qdrantWarning: string | null = null;
      if (data && typeof data.documento_id === 'string') {
        const syncRes = await syncPublishedCardsToQdrant(
          supabaseAdmin,
          data.documento_id,
          [data as Record<string, unknown>],
          '/api/admin/tarjetas [POST:update_card]'
        );
        qdrantSynced = syncRes.synced;
        qdrantWarning = syncRes.warning;
      }

      return NextResponse.json({ success: true, card: data, qdrantSynced, qdrantWarning });
    }

    if (action === 'upsert_cards' && documento_id && Array.isArray(cards)) {
      if (cards.length === 0) return NextResponse.json({ success: true, cards: [] });
      const now = new Date().toISOString();
      const rows = (cards as CardInput[]).map((c, i) => ({
        id: c.id,
        documento_id,
        titulo: c.titulo || `Tema #${i + 1}`,
        contenido: c.contenido || '',
        orden: c.orden !== undefined ? c.orden : i,
        updated_at: now,
      }));
      const { data, error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .upsert(rows)
        .select();
      if (error) throw error;

      const syncRes = await syncPublishedCardsToQdrant(
        supabaseAdmin,
        String(documento_id),
        (data || []) as Record<string, unknown>[],
        '/api/admin/tarjetas [POST:upsert_cards]'
      );

      return NextResponse.json({
        success: true,
        cards: data,
        qdrantSynced: syncRes.synced,
        qdrantWarning: syncRes.warning,
      });
    }

    if (action === 'add_card' && card && typeof card === 'object' && card.documento_id) {
      if (card.needs_review !== undefined && typeof card.needs_review !== 'boolean') {
        return NextResponse.json(
          { error: 'El campo needs_review debe ser booleano.' },
          { status: 400 }
        );
      }
      if (
        card.orden !== undefined &&
        (typeof card.orden !== 'number' || !Number.isInteger(card.orden) || card.orden < 0)
      ) {
        return NextResponse.json(
          { error: 'El campo orden debe ser un entero no negativo.' },
          { status: 400 }
        );
      }

      // Whitelist estricta de campos permitidos (evita mass assignment)
      const row: Record<string, unknown> = {
        documento_id: card.documento_id,
        titulo: card.titulo !== undefined ? card.titulo : 'Nueva tarjeta',
        contenido: card.contenido !== undefined ? card.contenido : '',
        orden: card.orden !== undefined ? card.orden : 0,
        updated_at: new Date().toISOString(),
      };
      if (card.needs_review !== undefined) {
        row.needs_review = card.needs_review;
      }

      const { data, error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .insert(row)
        .select()
        .single();
      if (error) throw error;

      let qdrantSynced = false;
      let qdrantWarning: string | null = null;
      if (data && typeof data.documento_id === 'string') {
        const syncRes = await syncPublishedCardsToQdrant(
          supabaseAdmin,
          data.documento_id,
          [data as Record<string, unknown>],
          '/api/admin/tarjetas [POST:add_card]'
        );
        qdrantSynced = syncRes.synced;
        qdrantWarning = syncRes.warning;
      }

      return NextResponse.json({ success: true, card: data, qdrantSynced, qdrantWarning });
    }

    if (action === 'delete_card' && id) {
      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .delete()
        .eq('id', id);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        '/api/vector/delete-cards',
        { tarjeta_ids: [String(id)] },
        '/api/admin/tarjetas [POST:delete_card]',
        'eliminar la tarjeta'
      );

      return NextResponse.json({
        success: true,
        qdrantSynced: vecRes.ok,
        qdrantWarning: vecRes.warning,
      });
    }

    if (action === 'bulk_delete' && Array.isArray(ids) && ids.length > 0) {
      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .delete()
        .in('id', ids);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        '/api/vector/delete-cards',
        { tarjeta_ids: ids.map(String) },
        '/api/admin/tarjetas [POST:bulk_delete]',
        'eliminar las tarjetas'
      );

      return NextResponse.json({
        success: true,
        qdrantSynced: vecRes.ok,
        qdrantWarning: vecRes.warning,
      });
    }

    if (action === 'bulk_verify' && Array.isArray(ids) && ids.length > 0) {
      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .update({ needs_review: Boolean(body.needs_review), updated_at: new Date().toISOString() })
        .in('id', ids);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action === 'save_cards' && documento_id && Array.isArray(cards)) {
      const docId = String(documento_id);
      // Nota transaccional: delete + insert no es atómico vía PostgREST sin una RPC/transacción SQL.
      // Si el insert falla tras borrar, el documento quedaría vacío y los vectores previos eliminados.
      await supabaseAdmin.schema('nutricionista').from('tarjetas').delete().eq('documento_id', docId);
      const delRes = await callCerebroVector(
        '/api/vector/delete-document',
        { documento_id: docId },
        '/api/admin/tarjetas [POST:save_cards]',
        'limpiar vectores previos'
      );

      let qdrantWarning: string | null = delRes.warning;
      let qdrantSynced = delRes.ok;

      if (cards.length > 0) {
        const rows = (cards as CardInput[]).map((c, i) => ({
          documento_id: docId,
          titulo: c.titulo || `Tema #${i + 1}`,
          contenido: c.contenido || '',
          orden: c.orden !== undefined ? c.orden : i,
          updated_at: new Date().toISOString(),
        }));
        const { data, error } = await supabaseAdmin.schema('nutricionista').from('tarjetas').insert(rows).select();
        if (error) throw error;

        const syncRes = await syncPublishedCardsToQdrant(
          supabaseAdmin,
          docId,
          (data || []) as Record<string, unknown>[],
          '/api/admin/tarjetas [POST:save_cards]'
        );
        if (syncRes.warning) {
          qdrantWarning = qdrantWarning ? `${qdrantWarning}; ${syncRes.warning}` : syncRes.warning;
          qdrantSynced = false;
        }

        return NextResponse.json({
          success: true,
          cards: data,
          qdrantSynced,
          qdrantWarning,
        });
      }
      return NextResponse.json({
        success: true,
        cards: [],
        qdrantSynced,
        qdrantWarning,
      });
    }

    return NextResponse.json({ error: 'Acción no válida' }, { status: 400 });
  } catch (error: unknown) {
    const logger = createRequestLogger('/api/admin/tarjetas [POST]');
    logger.error('Admin Tarjetas POST Error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'No se pudo procesar la operación sobre tarjetas.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
