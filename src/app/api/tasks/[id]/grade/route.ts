import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { GradeTaskSchema, resolveStrictTenantId } from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden calificar tareas.',
  });
  if (!auth.ok) return auth.response;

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

  const parsed = GradeTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Datos de corrección inválidos.', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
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

    // Fail-closed: la tarea debe pertenecer estrictamente al tenant del docente.
    const { data: task, error: taskError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .select('id, tenant_id, grading_mode')
      .eq('id', taskId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (taskError) throw taskError;
    if (!task) {
      return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 });
    }

    if (task.grading_mode === 'numeric_10' && parsed.data.decision === 'graded') {
      if (
        typeof parsed.data.grade_numeric !== 'number' ||
        parsed.data.grade_numeric < 1 ||
        parsed.data.grade_numeric > 10
      ) {
        return NextResponse.json(
          { error: 'La calificación numérica debe estar entre 1 y 10.' },
          { status: 400 }
        );
      }
    }

    if (task.grading_mode === 'pass_fail' && parsed.data.decision === 'graded') {
      if (
        parsed.data.grade_pass_fail !== 'passed' &&
        parsed.data.grade_pass_fail !== 'failed'
      ) {
        return NextResponse.json(
          { error: 'Debes indicar Aprobado o Suspenso.' },
          { status: 400 }
        );
      }
    }

    const now = new Date().toISOString();
    const { data: submission, error: subError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('task_submissions')
      .update({
        grade_numeric: parsed.data.grade_numeric ?? null,
        grade_pass_fail: parsed.data.grade_pass_fail ?? null,
        teacher_feedback: parsed.data.teacher_feedback ?? null,
        graded_by: auth.session.userId,
        graded_at: now,
      })
      .eq('task_id', taskId)
      .eq('student_id', parsed.data.student_id)
      .eq('tenant_id', tenantId)
      .select('*')
      .maybeSingle();

    if (subError) throw subError;
    if (!submission) {
      return NextResponse.json(
        { error: 'No existe entrega del alumno para esta tarea.' },
        { status: 404 }
      );
    }

    const { error: updateTaskError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .update({ status: parsed.data.decision, updated_at: now })
      .eq('id', taskId)
      .eq('tenant_id', tenantId);

    if (updateTaskError) throw updateTaskError;

    return NextResponse.json({
      success: true,
      status: parsed.data.decision,
      submission,
    });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks/[id]/grade [PATCH]');
    logger.error('Task Grade PATCH Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo calificar la tarea.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
