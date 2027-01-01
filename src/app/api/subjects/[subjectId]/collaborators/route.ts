import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId } from '@/lib/domain/tasks';
import {
  AddCollaboratorSchema,
  DeleteCollaboratorSchema,
  UpdateCollaboratorPermissionsSchema,
  type SubjectMemberDTO,
} from '@/lib/domain/subjectMembers';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

async function verifyEditorOrAdminAccess(
  supabaseAdmin: ReturnType<typeof getSupabaseAdminClient>,
  params: { userId: string; role: 'teacher' | 'admin'; tenantId: string; subjectId: string }
): Promise<{ ok: true; subject: { id: string; owner_id: string; tenant_id: string } } | { ok: false; response: NextResponse }> {
  const { data: subject, error } = await supabaseAdmin
    .schema(DB_SCHEMA)
    .from('asignaturas')
    .select('id, owner_id, tenant_id')
    .eq('id', params.subjectId)
    .eq('tenant_id', params.tenantId)
    .maybeSingle();

  if (error) throw error;
  if (!subject) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Asignatura no encontrada.' }, { status: 404 }),
    };
  }

  // Solo admin aprobado del mismo tenant o el editor titular (`owner_id`) pueden gestionar colaboradores.
  if (params.role !== 'admin' && subject.owner_id !== params.userId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Solo el editor titular o un administrador puede gestionar colaboradores.' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, subject };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ subjectId: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'No tienes permiso para ver los colaboradores de esta asignatura.',
  });
  if (!auth.ok) return auth.response;

  const { subjectId } = await context.params;
  if (!subjectId) {
    return NextResponse.json({ error: 'Asignatura inválida.' }, { status: 400 });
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

    const access = await verifyEditorOrAdminAccess(supabaseAdmin, {
      userId: auth.session.userId,
      role: auth.session.role === 'admin' ? 'admin' : 'teacher',
      tenantId,
      subjectId,
    });
    if (!access.ok) return access.response;

    const { data: rows, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('subject_members')
      .select(
        'id, tenant_id, subject_id, user_id, subject_role, can_edit_drafts, can_manage_tasks, can_view_progress, created_at'
      )
      .eq('tenant_id', tenantId)
      .eq('subject_id', subjectId)
      .eq('subject_role', 'collaborator');

    if (error) throw error;

    const userIds = (rows ?? []).map((r) => String(r.user_id));
    const profileMap = new Map<string, { email: string; display_name: string }>();
    if (userIds.length > 0) {
      const { data: profiles } = await supabaseAdmin
        .schema('lmsalquimia')
        .from('profiles')
        .select('id, email, display_name')
        .eq('tenant_id', tenantId)
        .in('id', userIds);

      for (const p of profiles ?? []) {
        profileMap.set(String(p.id), {
          email: typeof p.email === 'string' ? p.email : '',
          display_name:
            (typeof p.display_name === 'string' && p.display_name.trim()) ||
            (typeof p.email === 'string' && p.email.trim()) ||
            'Usuario',
        });
      }
    }

    const collaborators: SubjectMemberDTO[] = (rows ?? []).map((r) => {
      const info = profileMap.get(String(r.user_id));
      return {
        id: String(r.id),
        tenant_id: String(r.tenant_id),
        subject_id: String(r.subject_id),
        user_id: String(r.user_id),
        email: info?.email ?? '',
        display_name: info?.display_name ?? 'Usuario',
        subject_role: 'collaborator',
        can_edit_drafts: Boolean(r.can_edit_drafts),
        can_manage_tasks: Boolean(r.can_manage_tasks),
        can_view_progress: Boolean(r.can_view_progress),
        created_at: typeof r.created_at === 'string' ? r.created_at : undefined,
      };
    });

    return NextResponse.json(
      { success: true, collaborators },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/subjects/[subjectId]/collaborators [GET]');
    logger.error('Collaborators GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron cargar los colaboradores.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ subjectId: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo el editor titular o un administrador puede añadir colaboradores.',
  });
  if (!auth.ok) return auth.response;

  const { subjectId } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = AddCollaboratorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos de colaborador inválidos.' }, { status: 400 });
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

    const access = await verifyEditorOrAdminAccess(supabaseAdmin, {
      userId: auth.session.userId,
      role: auth.session.role === 'admin' ? 'admin' : 'teacher',
      tenantId,
      subjectId,
    });
    if (!access.ok) return access.response;

    const targetEmail = parsed.data.email.toLowerCase();
    const { data: targetProfile } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .select('id, email, display_name, tenant_id')
      .eq('tenant_id', tenantId)
      .ilike('email', targetEmail)
      .maybeSingle();

    if (!targetProfile?.id) {
      return NextResponse.json(
        { error: 'No se encontró ningún usuario con ese email en tu centro.' },
        { status: 404 }
      );
    }

    if (targetProfile.id === access.subject.owner_id) {
      return NextResponse.json(
        { error: 'El editor titular ya tiene todos los permisos sobre la asignatura.' },
        { status: 400 }
      );
    }

    const { data: inserted, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('subject_members')
      .insert({
        tenant_id: tenantId,
        subject_id: subjectId,
        user_id: targetProfile.id,
        subject_role: 'collaborator',
        can_edit_drafts: parsed.data.can_edit_drafts,
        can_manage_tasks: parsed.data.can_manage_tasks,
        can_view_progress: parsed.data.can_view_progress,
        created_by: auth.session.userId,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'Ese usuario ya es colaborador de esta asignatura.' },
          { status: 409 }
        );
      }
      throw error;
    }

    return NextResponse.json(
      {
        success: true,
        collaborator: {
          ...inserted,
          email: targetProfile.email,
          display_name: targetProfile.display_name || targetProfile.email,
        },
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/subjects/[subjectId]/collaborators [POST]');
    logger.error('Collaborators POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo añadir el colaborador.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ subjectId: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo el editor titular o un administrador puede cambiar permisos.',
  });
  if (!auth.ok) return auth.response;

  const { subjectId } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = UpdateCollaboratorPermissionsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos de permisos inválidos.' }, { status: 400 });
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

    const access = await verifyEditorOrAdminAccess(supabaseAdmin, {
      userId: auth.session.userId,
      role: auth.session.role === 'admin' ? 'admin' : 'teacher',
      tenantId,
      subjectId,
    });
    if (!access.ok) return access.response;

    if (parsed.data.user_id === auth.session.userId && auth.session.role !== 'admin') {
      return NextResponse.json(
        { error: 'No puedes modificar tus propios permisos.' },
        { status: 403 }
      );
    }

    const patchFields: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof parsed.data.can_edit_drafts === 'boolean') {
      patchFields.can_edit_drafts = parsed.data.can_edit_drafts;
    }
    if (typeof parsed.data.can_manage_tasks === 'boolean') {
      patchFields.can_manage_tasks = parsed.data.can_manage_tasks;
    }
    if (typeof parsed.data.can_view_progress === 'boolean') {
      patchFields.can_view_progress = parsed.data.can_view_progress;
    }

    const { data: updated, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('subject_members')
      .update(patchFields)
      .eq('tenant_id', tenantId)
      .eq('subject_id', subjectId)
      .eq('user_id', parsed.data.user_id)
      .eq('subject_role', 'collaborator')
      .select('*')
      .maybeSingle();

    if (error) throw error;
    if (!updated) {
      return NextResponse.json({ error: 'Colaborador no encontrado.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, collaborator: updated });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/subjects/[subjectId]/collaborators [PATCH]');
    logger.error('Collaborators PATCH Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron actualizar los permisos.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ subjectId: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo el editor titular o un administrador puede revocar colaboradores.',
  });
  if (!auth.ok) return auth.response;

  const { subjectId } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido.' }, { status: 400 });
  }

  const parsed = DeleteCollaboratorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Identificador de colaborador inválido.' }, { status: 400 });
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

    const access = await verifyEditorOrAdminAccess(supabaseAdmin, {
      userId: auth.session.userId,
      role: auth.session.role === 'admin' ? 'admin' : 'teacher',
      tenantId,
      subjectId,
    });
    if (!access.ok) return access.response;

    const { error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('subject_members')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('subject_id', subjectId)
      .eq('user_id', parsed.data.user_id)
      .eq('subject_role', 'collaborator');

    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/subjects/[subjectId]/collaborators [DELETE]');
    logger.error('Collaborators DELETE Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo revocar el colaborador.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
