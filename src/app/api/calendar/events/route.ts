import { DB_SCHEMA } from '@/lib/supabase/schema';
import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { ADMIN_PANEL_ROLES, getAuthenticatedSession, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId } from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const CreateEventSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional().nullable(),
  event_type: z.enum(['exam', 'deadline', 'class', 'study']).default('study'),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }).optional().nullable(),
  task_id: z.string().uuid().optional().nullable(),
});

const PatchEventSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional().nullable(),
  event_type: z.enum(['exam', 'deadline', 'class', 'study']).optional(),
  starts_at: z.string().datetime({ offset: true }).optional(),
  ends_at: z.string().datetime({ offset: true }).optional().nullable(),
  is_cancelled: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const { data, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('calendar_events')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('starts_at', { ascending: true });

    if (error) throw error;

    return NextResponse.json(
      { success: true, tenant_id: tenantId, events: data ?? [] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/calendar/events [GET]');
    logger.error('Calendar Events GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron cargar los eventos.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden crear eventos.',
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = CreateEventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos de evento inválidos.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, auth.session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const icsUid = `${crypto.randomUUID()}@alquimia-lms`;
    const { data, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('calendar_events')
      .insert({
        tenant_id: tenantId,
        created_by: auth.session.userId,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        event_type: parsed.data.event_type,
        starts_at: parsed.data.starts_at,
        ends_at: parsed.data.ends_at ?? null,
        task_id: parsed.data.task_id ?? null,
        ics_uid: icsUid,
        ics_sequence: 0,
        is_cancelled: false,
      })
      .select('*')
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, event: data }, { status: 201 });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/calendar/events [POST]');
    logger.error('Calendar Events POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo crear el evento.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden modificar eventos.',
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = PatchEventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos de actualización inválidos.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, auth.session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const { data: existing, error: fetchError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('calendar_events')
      .select('*')
      .eq('id', parsed.data.id)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      return NextResponse.json({ error: 'Evento no encontrado.' }, { status: 404 });
    }

    const nextSeq = (typeof existing.ics_sequence === 'number' ? existing.ics_sequence : 0) + 1;
    const { id: _id, ...fields } = parsed.data;

    const { data: updated, error: updateError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('calendar_events')
      .update({
        ...fields,
        ics_sequence: nextSeq,
        updated_at: new Date().toISOString(),
      })
      .eq('id', parsed.data.id)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updateError) throw updateError;

    return NextResponse.json({ success: true, event: updated });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/calendar/events [PATCH]');
    logger.error('Calendar Events PATCH Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo actualizar el evento.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
