import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { getEditableSubjectsForUser, resolveStrictTenantId } from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

/**
 * GET /api/tasks/assignable-subjects
 * - `teacher`: únicamente asignaturas donde es editor (`owner_id === userId`, excluyendo solo lectura).
 * - `admin` aprobado: todas las asignaturas de su `tenant_id`.
 * Devuelve también los alumnos del mismo `tenant_id` para asignación individual.
 */
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden consultar asignaturas asignables.',
  });
  if (!auth.ok) return auth.response;

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, auth.session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const [subjects, studentsRes] = await Promise.all([
      getEditableSubjectsForUser(supabaseAdmin, {
        userId: auth.session.userId,
        role: auth.session.role === 'admin' ? 'admin' : 'teacher',
        tenantId,
      }),
      supabaseAdmin
        .schema('lmsalquimia')
        .from('profiles')
        .select('id, display_name, email, tenant_id')
        .eq('tenant_id', tenantId)
        .eq('role', 'student')
        .order('display_name', { ascending: true }),
    ]);

    const students = (studentsRes.data ?? [])
      .filter((row) => row && row.tenant_id === tenantId && typeof row.id === 'string')
      .map((row) => ({
        id: String(row.id),
        full_name:
          (typeof row.display_name === 'string' && row.display_name.trim()) ||
          (typeof row.email === 'string' && row.email.trim()) ||
          'Alumno',
        email: typeof row.email === 'string' ? row.email : '',
      }));

    return NextResponse.json(
      { success: true, tenant_id: tenantId, subjects, students },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks/assignable-subjects [GET]');
    logger.error('Assignable Subjects GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron cargar las asignaturas.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
