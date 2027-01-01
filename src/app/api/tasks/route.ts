import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  CreateTaskSchema,
  getEditableSubjectsForUser,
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
      .schema(DB_SCHEMA)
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
        .schema(DB_SCHEMA)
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
    let subjectSlug: string | null = parsed.data.subject_slug?.trim() || null;
    let assignedTo: string | null = session.userId;
    const gradingMode = staff ? parsed.data.grading_mode ?? 'numeric_10' : null;

    if (staff) {
      if (!subjectSlug) {
        return NextResponse.json(
          { error: 'Debes seleccionar una asignatura válida.' },
          { status: 400 }
        );
      }

      const editableSubjects = await getEditableSubjectsForUser(supabaseAdmin, {
        userId: session.userId,
        role: session.role === 'admin' ? 'admin' : 'teacher',
        tenantId,
      });
      const allowedSubject = editableSubjects.find((s) => s.slug === subjectSlug);
      if (!allowedSubject) {
        return NextResponse.json(
          { error: 'No tienes permisos de editor sobre la asignatura seleccionada.' },
          { status: 403 }
        );
      }
      subjectSlug = allowedSubject.slug;

      if (parsed.data.audience === 'specific_student') {
        if (!parsed.data.assigned_to) {
          return NextResponse.json(
            { error: 'Selecciona el alumno destinatario.' },
            { status: 400 }
          );
        }
        const { data: studentProfile } = await supabaseAdmin
          .schema('lmsalquimia')
          .from('profiles')
          .select('id, tenant_id, role')
          .eq('id', parsed.data.assigned_to)
          .eq('tenant_id', tenantId)
          .eq('role', 'student')
          .maybeSingle();

        if (!studentProfile?.id) {
          return NextResponse.json(
            { error: 'El alumno seleccionado no pertenece a tu centro.' },
            { status: 403 }
          );
        }
        assignedTo = String(studentProfile.id);
      } else {
        // Broadcast a todos los alumnos de la asignatura dentro del mismo tenant.
        assignedTo = null;
      }
    }

    const { data, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .insert({
        tenant_id: tenantId,
        created_by: session.userId,
        assigned_to: assignedTo,
        subject_slug: subjectSlug,
        origin,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        due_at: parsed.data.due_at ?? null,
        grading_mode: gradingMode,
        status: 'pending',
        attachments: [],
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
      .schema(DB_SCHEMA)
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
      .schema(DB_SCHEMA)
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
