import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import {
  assertDocumentAccess,
  resolveUserTenantId,
  type DocumentOwnershipRow,
} from '@/lib/auth/bola';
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

function getSupabaseAdmin() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Configuración de Supabase de servidor incompleta.');
  }
  return createClient(supabaseUrl, serviceRoleKey);
}

async function syncPublishedCardsToQdrant(
  docMeta: DocumentOwnershipRow,
  actorUserId: string,
  cards: Record<string, unknown>[],
  logContext: string
): Promise<{ synced: boolean; warning: string | null }> {
  if (cards.length === 0) {
    return { synced: true, warning: null };
  }
  if (docMeta.estado !== 'publicado') {
    return { synced: false, warning: null };
  }

  const res = await callCerebroVector(
    '/api/vector/index-document',
    {
      documento_id: docMeta.id,
      tenant_id: docMeta.tenant_id,
      owner_id: docMeta.owner_id,
      asignatura_id: docMeta.asignatura_id,
      actor_user_id: actorUserId,
      asignatura: docMeta.carpeta || 'general',
      documento_origen: docMeta.nombre || docMeta.id,
      estado: 'publicado',
      s3_key: docMeta.s3_key || undefined,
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
    const { session } = auth;

    const { searchParams } = new URL(request.url);
    const docId = searchParams.get('doc_id');
    if (!docId) return NextResponse.json({ cards: [] });

    const supabaseAdmin = getSupabaseAdmin();
    const tenantId = await resolveUserTenantId(supabaseAdmin, session.userId);

    const access = await assertDocumentAccess(supabaseAdmin, session, tenantId, docId, 'read');
    if (!access.ok) return access.response;

    const { data, error } = await supabaseAdmin
      .schema('nutricionista')
      .from('tarjetas')
      .select('*')
      .eq('documento_id', docId)
      .eq('tenant_id', tenantId)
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
    const tenantId = await resolveUserTenantId(supabaseAdmin, session.userId);

    if (action === 'update_card' && id && fields && typeof fields === 'object') {
      const { data: existingCard, error: lookupErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .select('id, documento_id')
        .eq('id', id)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (lookupErr) throw lookupErr;
      if (!existingCard?.documento_id) {
        return NextResponse.json({ error: 'Tarjeta no encontrada.' }, { status: 404 });
      }

      const access = await assertDocumentAccess(
        supabaseAdmin,
        session,
        tenantId,
        String(existingCard.documento_id),
        'write'
      );
      if (!access.ok) return access.response;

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
        .eq('tenant_id', tenantId)
        .select()
        .single();
      if (error) throw error;

      const syncRes = await syncPublishedCardsToQdrant(
        access.document,
        session.userId,
        data ? [data as Record<string, unknown>] : [],
        '/api/admin/tarjetas [POST:update_card]'
      );

      return NextResponse.json({
        success: true,
        card: data,
        qdrantSynced: syncRes.synced,
        qdrantWarning: syncRes.warning,
      });
    }

    if (action === 'upsert_cards' && documento_id && Array.isArray(cards)) {
      const access = await assertDocumentAccess(
        supabaseAdmin,
        session,
        tenantId,
        String(documento_id),
        'write'
      );
      if (!access.ok) return access.response;

      if (cards.length === 0) return NextResponse.json({ success: true, cards: [] });
      const now = new Date().toISOString();
      const rows = (cards as CardInput[]).map((c, i) => ({
        id: c.id,
        documento_id,
        tenant_id: access.document.tenant_id,
        owner_id: access.document.owner_id,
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
        access.document,
        session.userId,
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
      const access = await assertDocumentAccess(
        supabaseAdmin,
        session,
        tenantId,
        String(card.documento_id),
        'write'
      );
      if (!access.ok) return access.response;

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

      const row: Record<string, unknown> = {
        documento_id: card.documento_id,
        tenant_id: access.document.tenant_id,
        owner_id: access.document.owner_id,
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

      const syncRes = await syncPublishedCardsToQdrant(
        access.document,
        session.userId,
        data ? [data as Record<string, unknown>] : [],
        '/api/admin/tarjetas [POST:add_card]'
      );

      return NextResponse.json({
        success: true,
        card: data,
        qdrantSynced: syncRes.synced,
        qdrantWarning: syncRes.warning,
      });
    }

    if (action === 'delete_card' && id) {
      const { data: existingCard, error: lookupErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .select('id, documento_id')
        .eq('id', id)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (lookupErr) throw lookupErr;
      if (!existingCard?.documento_id) {
        return NextResponse.json({ error: 'Tarjeta no encontrada.' }, { status: 404 });
      }

      const access = await assertDocumentAccess(
        supabaseAdmin,
        session,
        tenantId,
        String(existingCard.documento_id),
        'delete'
      );
      if (!access.ok) return access.response;

      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .delete()
        .eq('id', id)
        .eq('tenant_id', tenantId);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        '/api/vector/delete-cards',
        {
          tarjeta_ids: [String(id)],
          tenant_id: access.document.tenant_id,
          owner_id: access.document.owner_id,
          asignatura_id: access.document.asignatura_id,
          actor_user_id: session.userId,
        },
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
      const { data: rows, error: lookupErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .select('id, documento_id')
        .in('id', ids)
        .eq('tenant_id', tenantId);
      if (lookupErr) throw lookupErr;
      if (!rows || rows.length === 0) {
        return NextResponse.json({ error: 'Tarjetas no encontradas.' }, { status: 404 });
      }

      const uniqueDocIds = [...new Set(rows.map((r) => String(r.documento_id)))];
      let firstDoc: DocumentOwnershipRow | null = null;
      for (const dId of uniqueDocIds) {
        const access = await assertDocumentAccess(supabaseAdmin, session, tenantId, dId, 'delete');
        if (!access.ok) return access.response;
        if (!firstDoc) firstDoc = access.document;
      }

      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .delete()
        .in('id', ids)
        .eq('tenant_id', tenantId);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        '/api/vector/delete-cards',
        {
          tarjeta_ids: ids.map(String),
          tenant_id: firstDoc?.tenant_id ?? tenantId,
          owner_id: uniqueDocIds.length === 1 ? firstDoc?.owner_id : undefined,
          actor_user_id: session.userId,
        },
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
      const { data: rows, error: lookupErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .select('id, documento_id')
        .in('id', ids)
        .eq('tenant_id', tenantId);
      if (lookupErr) throw lookupErr;
      if (!rows || rows.length === 0) {
        return NextResponse.json({ error: 'Tarjetas no encontradas.' }, { status: 404 });
      }

      const uniqueDocIds = [...new Set(rows.map((r) => String(r.documento_id)))];
      for (const dId of uniqueDocIds) {
        const access = await assertDocumentAccess(supabaseAdmin, session, tenantId, dId, 'write');
        if (!access.ok) return access.response;
      }

      const { error } = await supabaseAdmin
        .schema('nutricionista')
        .from('tarjetas')
        .update({ needs_review: Boolean(body.needs_review), updated_at: new Date().toISOString() })
        .in('id', ids)
        .eq('tenant_id', tenantId);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action === 'save_cards') {
      if (typeof documento_id !== 'string' || documento_id.trim().length === 0) {
        return NextResponse.json(
          { error: 'El campo documento_id es obligatorio.' },
          { status: 400 }
        );
      }
      if (!Array.isArray(cards)) {
        return NextResponse.json(
          { error: 'El campo cards debe ser un array.' },
          { status: 400 }
        );
      }

      const docId = documento_id.trim();
      const sanitizedCards: Array<{
        titulo: string;
        contenido: string;
        orden: number;
        needs_review?: boolean;
      }> = [];

      for (let i = 0; i < cards.length; i++) {
        const raw = cards[i];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          return NextResponse.json(
            { error: `La tarjeta en posición ${i} no es un objeto válido.` },
            { status: 400 }
          );
        }
        const c = raw as Record<string, unknown>;
        if (c.titulo !== undefined && typeof c.titulo !== 'string') {
          return NextResponse.json(
            { error: `El campo titulo en la tarjeta ${i} debe ser texto.` },
            { status: 400 }
          );
        }
        if (c.contenido !== undefined && typeof c.contenido !== 'string') {
          return NextResponse.json(
            { error: `El campo contenido en la tarjeta ${i} debe ser texto.` },
            { status: 400 }
          );
        }
        if (
          c.orden !== undefined &&
          (typeof c.orden !== 'number' ||
            !Number.isFinite(c.orden) ||
            !Number.isInteger(c.orden) ||
            c.orden < 0)
        ) {
          return NextResponse.json(
            { error: `El campo orden en la tarjeta ${i} debe ser un entero no negativo.` },
            { status: 400 }
          );
        }
        if (c.needs_review !== undefined && typeof c.needs_review !== 'boolean') {
          return NextResponse.json(
            { error: `El campo needs_review en la tarjeta ${i} debe ser booleano.` },
            { status: 400 }
          );
        }
        const sanitized: {
          titulo: string;
          contenido: string;
          orden: number;
          needs_review?: boolean;
        } = {
          titulo: typeof c.titulo === 'string' && c.titulo.length > 0 ? c.titulo : `Tema #${i + 1}`,
          contenido: typeof c.contenido === 'string' ? c.contenido : '',
          orden: typeof c.orden === 'number' ? c.orden : i,
        };
        if (c.needs_review !== undefined) {
          sanitized.needs_review = c.needs_review;
        }
        sanitizedCards.push(sanitized);
      }

      const access = await assertDocumentAccess(supabaseAdmin, session, tenantId, docId, 'delete');
      if (!access.ok) return access.response;
      const docMeta = access.document;

      const { data: rpcData, error: rpcError } = await supabaseAdmin
        .schema('nutricionista')
        .rpc('replace_document_cards', {
          p_documento_id: docId,
          p_cards: sanitizedCards,
        });
      if (rpcError) throw rpcError;

      const insertedCards = (Array.isArray(rpcData) ? rpcData : []) as Record<string, unknown>[];

      // Preservar tenant_id y owner_id reales en las tarjetas recién creadas por la RPC
      if (insertedCards.length > 0) {
        const newIds = insertedCards.map((c) => String(c.id));
        await supabaseAdmin
          .schema('nutricionista')
          .from('tarjetas')
          .update({ tenant_id: docMeta.tenant_id, owner_id: docMeta.owner_id })
          .in('id', newIds);
      }

      const delRes = await callCerebroVector(
        '/api/vector/delete-document',
        {
          documento_id: docId,
          tenant_id: docMeta.tenant_id,
          owner_id: docMeta.owner_id,
          asignatura_id: docMeta.asignatura_id,
          actor_user_id: session.userId,
        },
        '/api/admin/tarjetas [POST:save_cards]',
        'limpiar vectores previos'
      );

      let qdrantWarning: string | null = delRes.warning;
      let qdrantSynced = delRes.ok;

      if (insertedCards.length > 0 && docMeta.estado === 'publicado') {
        const indexRes = await callCerebroVector(
          '/api/vector/index-document',
          {
            documento_id: docMeta.id,
            tenant_id: docMeta.tenant_id,
            owner_id: docMeta.owner_id,
            asignatura_id: docMeta.asignatura_id,
            actor_user_id: session.userId,
            asignatura: docMeta.carpeta || 'general',
            documento_origen: docMeta.nombre || docMeta.id,
            estado: 'publicado',
            s3_key: docMeta.s3_key || undefined,
            cards: insertedCards,
          },
          '/api/admin/tarjetas [POST:save_cards]',
          'reindexar tarjetas'
        );
        if (indexRes.warning) {
          qdrantWarning = qdrantWarning
            ? `${qdrantWarning}; ${indexRes.warning}`
            : indexRes.warning;
        }
        qdrantSynced = qdrantSynced && indexRes.ok;
      }

      return NextResponse.json({
        success: true,
        cards: insertedCards,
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
