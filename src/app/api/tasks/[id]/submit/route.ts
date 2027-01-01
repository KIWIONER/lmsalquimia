import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId, SubmitTaskSchema } from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  const { id: taskId } = await context.params;
  if (!taskId) {
    return NextResponse.json({ error: 'Identificador de tarea inválido.' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = SubmitTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Entrega inválida. Incluye texto o enlace.' },
      { status: 400 }
    );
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

    const { data: task, error: taskError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .select('id, tenant_id, created_by, assigned_to, origin')
      .eq('id', taskId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (taskError) throw taskError;
    if (!task) {
      return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 });
    }

    const canSubmit =
      task.created_by === session.userId ||
      task.assigned_to === session.userId ||
      (task.origin === 'teacher' && task.assigned_to === null);
    if (!canSubmit) {
      return NextResponse.json(
        { error: 'No tienes permiso para entregar esta tarea.' },
        { status: 403 }
      );
    }

    const now = new Date().toISOString();
    const { data: existingSub } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('task_submissions')
      .select('id')
      .eq('task_id', taskId)
      .eq('student_id', session.userId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    let submission;
    if (existingSub?.id) {
      const { data, error } = await supabaseAdmin
        .schema(DB_SCHEMA)
        .from('task_submissions')
        .update({
          submission_text: parsed.data.submission_text ?? null,
          submission_url: parsed.data.submission_url ?? null,
          submitted_at: now,
        })
        .eq('id', existingSub.id)
        .eq('tenant_id', tenantId)
        .select('*')
        .single();
      if (error) throw error;
      submission = data;
    } else {
      const { data, error } = await supabaseAdmin
        .schema(DB_SCHEMA)
        .from('task_submissions')
        .insert({
          task_id: taskId,
          student_id: session.userId,
          tenant_id: tenantId,
          submission_text: parsed.data.submission_text ?? null,
          submission_url: parsed.data.submission_url ?? null,
          submitted_at: now,
        })
        .select('*')
        .single();
      if (error) throw error;
      submission = data;
    }

    await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .update({ status: 'submitted', updated_at: now })
      .eq('id', taskId)
      .eq('tenant_id', tenantId);

    return NextResponse.json({ success: true, submission });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks/[id]/submit [POST]');
    logger.error('Task Submit POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo registrar la entrega.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
