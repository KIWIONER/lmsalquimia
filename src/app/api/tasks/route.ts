import { NextResponse, type NextRequest } from 'next/server';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  CreateTaskSchema,
  resolveStrictTenantId,
  UpdateTaskStatusSchema,
  type TaskDTO,
  type TaskSubmissionDTO,
} from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

function isStaff(role: string): boolean {
  return role === 'teacher' || role === 'admin';
}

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

    let query = supabaseAdmin
      .schema('nutricionista')
      .from('tasks')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false });

    if (!isStaff(session.role)) {
      query = query.or(
        `created_by.eq.${session.userId},assigned_to.eq.${session.userId},and(origin.eq.teacher,assigned_to.is.null)`
      );
    }

    const { data: tasksData, error: tasksError } = await query;
    if (tasksError) throw tasksError;

    const tasks = (tasksData ?? []) as TaskDTO[];
    const taskIds = tasks.map((t) => t.id);
    const submissionsByTask = new Map<string, TaskSubmissionDTO[]>();

    if (taskIds.length > 0) {
      let subQuery = supabaseAdmin
        .schema('nutricionista')
        .from('task_submissions')
        .select('*')
        .eq('tenant_id', tenantId)
        .in('task_id', taskIds);

      if (!isStaff(session.role)) {
        subQuery = subQuery.eq('student_id', session.userId);
      }

      const { data: subsData, error: subsError } = await subQuery;
      if (subsError) throw subsError;

      for (const sub of (subsData ?? []) as TaskSubmissionDTO[]) {
        const list = submissionsByTask.get(sub.task_id) ?? [];
        list.push(sub);
        submissionsByTask.set(sub.task_id, list);
      }
    }

    const enriched = tasks.map((t) => ({
      ...t,
      submissions: submissionsByTask.get(t.id) ?? [],
    }));

    return NextResponse.json(
      { success: true, tenant_id: tenantId, tasks: enriched },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks [GET]');
    logger.error('Tasks GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron cargar las tareas.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = CreateTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Datos de tarea inválidos.', details: parsed.error.flatten().fieldErrors },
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

    const staff = isStaff(session.role);
    const origin = staff ? 'teacher' : 'student';
    const assignedTo = staff ? parsed.data.assigned_to ?? null : session.userId;
    const gradingMode = staff ? parsed.data.grading_mode ?? 'numeric_10' : null;

    const { data, error } = await supabaseAdmin
      .schema('nutricionista')
      .from('tasks')
      .insert({
        tenant_id: tenantId,
        created_by: session.userId,
        assigned_to: assignedTo,
        subject_slug: parsed.data.subject_slug ?? null,
        origin,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        due_at: parsed.data.due_at ?? null,
        grading_mode: gradingMode,
        status: 'pending',
      })
      .select('*')
      .single();

    if (error) throw error;

    return NextResponse.json(
      { success: true, task: { ...data, submissions: [] } },
      { status: 201 }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks [POST]');
    logger.error('Tasks POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo crear la tarea.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = UpdateTaskStatusSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Actualización de estado inválida.' }, { status: 400 });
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

    const { data: existing, error: fetchError } = await supabaseAdmin
      .schema('nutricionista')
      .from('tasks')
      .select('*')
      .eq('id', parsed.data.id)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!existing) {
      return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 });
    }

    const staff = isStaff(session.role);
    const ownsOrAssigned =
      existing.created_by === session.userId || existing.assigned_to === session.userId;
    if (!staff && !ownsOrAssigned) {
      return NextResponse.json({ error: 'No tienes permiso para mover esta tarea.' }, { status: 403 });
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .schema('nutricionista')
      .from('tasks')
      .update({
        status: parsed.data.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', parsed.data.id)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updateError) throw updateError;

    return NextResponse.json({ success: true, task: updated });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks [PATCH]');
    logger.error('Tasks PATCH Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo actualizar la tarea.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
