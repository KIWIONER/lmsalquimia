import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId } from '@/lib/domain/tasks';
import { UpdateProfileSchema, type ProfileSubjectItem } from '@/lib/domain/subjectMembers';
import { resolveNotificationRecipient } from '@/lib/notifications/notificationEmail';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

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

    const { data: profile, error: profileError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .select('id, email, display_name, role, tenant_id, created_at, updated_at')
      .eq('id', session.userId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (profileError || !profile) {
      return NextResponse.json({ error: 'Perfil no encontrado.' }, { status: 404 });
    }

    // Preferencias de correo de avisos
    const { data: notifPref } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('user_notification_preferences')
      .select('notification_email, notification_email_verified_at')
      .eq('user_id', session.userId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    const editableSubjects: ProfileSubjectItem[] = [];
    const collaboratorSubjects: ProfileSubjectItem[] = [];
    let centerSummary: {
      total_users: number;
      teachers: number;
      students: number;
      admins: number;
    } | null = null;

    if (session.role === 'teacher' || session.role === 'admin') {
      const { data: ownedSubjects } = await supabaseAdmin
        .schema(DB_SCHEMA)
        .from('asignaturas')
        .select('id, slug, nombre, owner_id, tenant_id')
        .eq('tenant_id', tenantId)
        .eq('owner_id', session.userId)
        .order('nombre', { ascending: true });

      for (const row of ownedSubjects ?? []) {
        editableSubjects.push({
          id: String(row.id),
          slug: String(row.slug),
          nombre: String(row.nombre),
          owner_id: String(row.owner_id),
          subject_role: 'editor',
          can_edit_drafts: true,
          can_manage_tasks: true,
          can_view_progress: true,
        });
      }

      // Membresías de colaborador (si la tabla aún no está migrada en entorno local, no rompe /perfil)
      const { data: memberships, error: memError } = await supabaseAdmin
        .schema(DB_SCHEMA)
        .from('subject_members')
        .select(
          'subject_id, subject_role, can_edit_drafts, can_manage_tasks, can_view_progress, tenant_id'
        )
        .eq('tenant_id', tenantId)
        .eq('user_id', session.userId)
        .eq('subject_role', 'collaborator');

      if (!memError && Array.isArray(memberships) && memberships.length > 0) {
        const subjectIds = memberships.map((m) => String(m.subject_id));
        const { data: collabSubjectsData } = await supabaseAdmin
          .schema(DB_SCHEMA)
          .from('asignaturas')
          .select('id, slug, nombre, owner_id, tenant_id')
          .eq('tenant_id', tenantId)
          .in('id', subjectIds);

        const subjectMap = new Map(
          (collabSubjectsData ?? []).map((s) => [String(s.id), s])
        );
        const ownerIds = [
          ...new Set((collabSubjectsData ?? []).map((s) => String(s.owner_id)).filter(Boolean)),
        ];
        const ownerNameMap = new Map<string, string>();
        if (ownerIds.length > 0) {
          const { data: ownerProfiles } = await supabaseAdmin
            .schema('lmsalquimia')
            .from('profiles')
            .select('id, display_name, email')
            .eq('tenant_id', tenantId)
            .in('id', ownerIds);
          for (const op of ownerProfiles ?? []) {
            ownerNameMap.set(
              String(op.id),
              (typeof op.display_name === 'string' && op.display_name.trim()) ||
                (typeof op.email === 'string' && op.email.trim()) ||
                'Editor'
            );
          }
        }

        for (const m of memberships) {
          const subj = subjectMap.get(String(m.subject_id));
          if (!subj) continue;
          collaboratorSubjects.push({
            id: String(subj.id),
            slug: String(subj.slug),
            nombre: String(subj.nombre),
            owner_id: String(subj.owner_id),
            editor_name: ownerNameMap.get(String(subj.owner_id)) ?? 'Editor',
            subject_role: 'collaborator',
            can_edit_drafts: Boolean(m.can_edit_drafts),
            can_manage_tasks: Boolean(m.can_manage_tasks),
            can_view_progress: Boolean(m.can_view_progress),
          });
        }
      }
    }

    if (session.role === 'admin') {
      const { data: tenantUsers } = await supabaseAdmin
        .schema('lmsalquimia')
        .from('profiles')
        .select('role')
        .eq('tenant_id', tenantId);

      const rows = tenantUsers ?? [];
      centerSummary = {
        total_users: rows.length,
        teachers: rows.filter((r) => r.role === 'teacher').length,
        students: rows.filter((r) => r.role === 'student').length,
        admins: rows.filter((r) => r.role === 'admin').length,
      };
    }

    const email = (typeof profile.email === 'string' && profile.email) || session.email;
    const activeRecipient = resolveNotificationRecipient({
      email,
      notification_email: notifPref?.notification_email ?? null,
      notification_email_verified_at: notifPref?.notification_email_verified_at ?? null,
    });

    return NextResponse.json(
      {
        success: true,
        profile: {
          id: String(profile.id),
          email,
          display_name:
            (typeof profile.display_name === 'string' && profile.display_name.trim()) || '',
          role: profile.role,
          tenant_id: String(profile.tenant_id),
        },
        notification: {
          institutional_email: email,
          notification_email: notifPref?.notification_email ?? null,
          verified_at: notifPref?.notification_email_verified_at ?? null,
          active_recipient: activeRecipient,
        },
        editableSubjects,
        collaboratorSubjects,
        centerSummary,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/profile [GET]');
    logger.error('Profile GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo cargar tu perfil.', correlation_id: logger.correlationId },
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

  // Strict schema: rechaza cualquier intento de enviar `role`, `tenant_id`, etc.
  const parsed = UpdateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Solo se permite actualizar el nombre visible (display_name).' },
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

    const { data: updated, error } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .update({
        display_name: parsed.data.display_name,
        updated_at: new Date().toISOString(),
      })
      .eq('id', session.userId)
      .eq('tenant_id', tenantId)
      .select('id, email, display_name, role, tenant_id')
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, profile: updated });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/profile [PATCH]');
    logger.error('Profile PATCH Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo actualizar tu perfil.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
