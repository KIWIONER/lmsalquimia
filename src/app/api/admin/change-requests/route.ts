import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { assertAsignaturaAccess, resolveUserTenantId } from '@/lib/auth/bola';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { callCerebroVector } from '@/lib/shared/cerebroClient';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const ProposeSchema = z
  .object({
    action: z.literal('propose'),
    asignatura_id: z.string().uuid(),
    change_action: z.enum(['create', 'update']),
    target_type: z.enum(['document', 'card']),
    target_id: z.string().uuid().nullable().optional(),
    proposed_payload: z.record(z.string(), z.unknown()),
  })
  .superRefine((val, ctx) => {
    if (val.change_action === 'create' && val.target_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'target_id debe ser null cuando change_action es create.',
        path: ['target_id'],
      });
    }
    if (val.change_action === 'update' && !val.target_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'target_id es obligatorio cuando change_action es update.',
        path: ['target_id'],
      });
    }
  });

const ReviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  id: z.string().uuid(),
});

const RequestBodySchema = z.union([ProposeSchema, ReviewSchema]);

export async function GET(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: 'No autorizado',
    });
    if (!auth.ok) return auth.response;
    const { session } = auth;

    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveUserTenantId(supabaseAdmin, session.userId);
    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const asignaturaId = searchParams.get('asignatura_id');

    let query = supabaseAdmin
      .schema('nutricionista')
      .from('content_change_requests')
      .select(
        'id, tenant_id, asignatura_id, requester_id, owner_id, action, target_type, target_id, proposed_payload, status, reviewed_by, reviewed_at, created_at'
      )
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
      query = query.eq('status', status);
    }
    if (asignaturaId) {
      query = query.eq('asignatura_id', asignaturaId);
    }
    if (session.role !== 'admin') {
      query = query.or(`owner_id.eq.${session.userId},requester_id.eq.${session.userId}`);
    }

    const { data, error } = await query;
    if (error) throw error;

    return NextResponse.json(
      { success: true, requests: data || [] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    const logger = createRequestLogger('/api/admin/change-requests [GET]');
    logger.error('Change Requests GET Error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'No se pudieron obtener las propuestas de cambio.',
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

    const rawBody = await request.json().catch(() => null);
    const parsed = RequestBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Payload inválido para /api/admin/change-requests.',
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveUserTenantId(supabaseAdmin, session.userId);
    const body = parsed.data;

    // 1. Proponer cambio (solo colaborador asignado)
    if (body.action === 'propose') {
      const access = await assertAsignaturaAccess(
        supabaseAdmin,
        session,
        tenantId,
        body.asignatura_id,
        'propose'
      );
      if (!access.ok) return access.response;

      const { data: created, error: insErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('content_change_requests')
        .insert([
          {
            tenant_id: tenantId,
            asignatura_id: access.asignatura.id,
            requester_id: session.userId,
            owner_id: access.asignatura.owner_id,
            action: body.change_action,
            target_type: body.target_type,
            target_id: body.change_action === 'create' ? null : body.target_id,
            proposed_payload: body.proposed_payload,
            status: 'pending',
          },
        ])
        .select()
        .single();

      if (insErr) throw insErr;
      return NextResponse.json(
        { success: true, request: created },
        { status: 201, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2. Aprobar o rechazar propuesta (solo owner_id o admin)
    const { data: reqRow, error: fetchErr } = await supabaseAdmin
      .schema('nutricionista')
      .from('content_change_requests')
      .select(
        'id, tenant_id, asignatura_id, requester_id, owner_id, action, target_type, target_id, proposed_payload, status'
      )
      .eq('id', body.id)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!reqRow) {
      return NextResponse.json({ error: 'Propuesta no encontrada.' }, { status: 404 });
    }

    if (session.role !== 'admin' && reqRow.owner_id !== session.userId) {
      return NextResponse.json(
        { error: 'Solo el owner de la asignatura o el admin pueden revisar propuestas.' },
        { status: 403 }
      );
    }

    if (reqRow.status !== 'pending') {
      return NextResponse.json(
        { error: 'Esta propuesta ya fue revisada anteriormente.' },
        { status: 409 }
      );
    }

    const now = new Date().toISOString();

    if (body.action === 'reject') {
      const { data: rejected, error: rejErr } = await supabaseAdmin
        .schema('nutricionista')
        .from('content_change_requests')
        .update({
          status: 'rejected',
          reviewed_by: session.userId,
          reviewed_at: now,
        })
        .eq('id', reqRow.id)
        .eq('tenant_id', tenantId)
        .eq('status', 'pending')
        .select()
        .single();

      if (rejErr) throw rejErr;
      return NextResponse.json(
        { success: true, request: rejected },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // approve: aplicar cambios preservando siempre tenant_id y owner_id originales
    const payload = (reqRow.proposed_payload || {}) as Record<string, unknown>;
    let qdrantSynced = false;
    let qdrantWarning: string | null = null;
    let appliedRecord: Record<string, unknown> | null = null;

    if (reqRow.target_type === 'card') {
      if (reqRow.action === 'create') {
        const docId = typeof payload.documento_id === 'string' ? payload.documento_id.trim() : '';
        if (!docId) {
          return NextResponse.json(
            { error: 'proposed_payload.documento_id es obligatorio para crear tarjetas.' },
            { status: 400 }
          );
        }
        const row: Record<string, unknown> = {
          documento_id: docId,
          tenant_id: reqRow.tenant_id,
          owner_id: reqRow.owner_id,
          titulo: typeof payload.titulo === 'string' ? payload.titulo : 'Nueva tarjeta',
          contenido: typeof payload.contenido === 'string' ? payload.contenido : '',
          orden: typeof payload.orden === 'number' ? payload.orden : 0,
          updated_at: now,
        };
        if (typeof payload.needs_review === 'boolean') {
          row.needs_review = payload.needs_review;
        }
        const { data: insertedCard, error: insCardErr } = await supabaseAdmin
          .schema('nutricionista')
          .from('tarjetas')
          .insert(row)
          .select()
          .single();
        if (insCardErr) throw insCardErr;
        appliedRecord = insertedCard as Record<string, unknown>;
      } else {
        const updateData: Record<string, unknown> = { updated_at: now };
        if (typeof payload.titulo === 'string') updateData.titulo = payload.titulo;
        if (typeof payload.contenido === 'string') updateData.contenido = payload.contenido;
        if (typeof payload.orden === 'number') updateData.orden = payload.orden;
        if (typeof payload.needs_review === 'boolean') updateData.needs_review = payload.needs_review;

        const { data: updatedCard, error: updCardErr } = await supabaseAdmin
          .schema('nutricionista')
          .from('tarjetas')
          .update(updateData)
          .eq('id', reqRow.target_id)
          .eq('tenant_id', reqRow.tenant_id)
          .select()
          .single();
        if (updCardErr) throw updCardErr;
        appliedRecord = updatedCard as Record<string, unknown>;
      }

      const appliedDocId =
        appliedRecord && typeof appliedRecord.documento_id === 'string'
          ? appliedRecord.documento_id
          : null;
      if (appliedDocId) {
        const { data: docMeta } = await supabaseAdmin
          .schema('nutricionista')
          .from('documentos')
          .select('id, nombre, carpeta, estado, s3_key, tenant_id, owner_id, asignatura_id')
          .eq('id', appliedDocId)
          .eq('tenant_id', reqRow.tenant_id)
          .maybeSingle();

        if (docMeta && docMeta.estado === 'publicado') {
          const vecRes = await callCerebroVector(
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
              cards: [appliedRecord],
            },
            '/api/admin/change-requests [POST:approve]',
            'reindexar tarjeta aprobada'
          );
          qdrantSynced = vecRes.ok;
          qdrantWarning = vecRes.warning;
        }
      }
    } else if (reqRow.target_type === 'document') {
      if (reqRow.action === 'create') {
        const { data: asig } = await supabaseAdmin
          .schema('nutricionista')
          .from('asignaturas')
          .select('slug')
          .eq('id', reqRow.asignatura_id)
          .eq('tenant_id', reqRow.tenant_id)
          .single();
        const docRow: Record<string, unknown> = {
          nombre: typeof payload.nombre === 'string' ? payload.nombre : 'Nuevo documento',
          carpeta: asig?.slug || 'general',
          url: typeof payload.url === 'string' ? payload.url : null,
          orden: typeof payload.orden === 'number' ? payload.orden : 99,
          estado: 'borrador',
          tenant_id: reqRow.tenant_id,
          owner_id: reqRow.owner_id,
          asignatura_id: reqRow.asignatura_id,
        };
        const { data: insertedDoc, error: insDocErr } = await supabaseAdmin
          .schema('nutricionista')
          .from('documentos')
          .insert(docRow)
          .select()
          .single();
        if (insDocErr) throw insDocErr;
        appliedRecord = insertedDoc as Record<string, unknown>;
      } else {
        const docUpdate: Record<string, unknown> = {};
        if (typeof payload.nombre === 'string') docUpdate.nombre = payload.nombre;
        if (typeof payload.contenido === 'string') docUpdate.contenido = payload.contenido;
        if (typeof payload.orden === 'number') docUpdate.orden = payload.orden;

        const { data: updatedDoc, error: updDocErr } = await supabaseAdmin
          .schema('nutricionista')
          .from('documentos')
          .update(docUpdate)
          .eq('id', reqRow.target_id)
          .eq('tenant_id', reqRow.tenant_id)
          .select()
          .single();
        if (updDocErr) throw updDocErr;
        appliedRecord = updatedDoc as Record<string, unknown>;
      }
    }

    const { data: approved, error: appErr } = await supabaseAdmin
      .schema('nutricionista')
      .from('content_change_requests')
      .update({
        status: 'approved',
        reviewed_by: session.userId,
        reviewed_at: now,
      })
      .eq('id', reqRow.id)
      .eq('tenant_id', tenantId)
      .eq('status', 'pending')
      .select()
      .single();

    if (appErr) throw appErr;

    return NextResponse.json(
      {
        success: true,
        request: approved,
        applied: appliedRecord,
        qdrantSynced,
        qdrantWarning,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    const logger = createRequestLogger('/api/admin/change-requests [POST]');
    logger.error('Change Requests POST Error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'No se pudo procesar la propuesta de cambio.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
