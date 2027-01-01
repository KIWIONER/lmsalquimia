import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { isCardDocumentSlug } from '@/lib/domain/lessonProgress';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

export type StudentProgressStatus = 'on_track' | 'in_progress' | 'inactive';

export interface CompletedUnitItem {
  unidad: string;
  title: string;
  completed_at: string;
}

export interface StudentProgressSummary {
  user_id: string;
  full_name: string;
  email: string;
  completed_units: number;
  total_units: number;
  progress_percent: number;
  last_completed_at: string | null;
  status: StudentProgressStatus;
  completed_items: CompletedUnitItem[];
}

function deriveStatus(completedUnits: number, totalUnits: number): StudentProgressStatus {
  if (completedUnits <= 0) return 'inactive';
  if (totalUnits > 0 && completedUnits >= totalUnits) return 'on_track';
  return 'in_progress';
}

/**
 * GET /api/admin/students/progress
 *
 * Decisión de seguridad (aislamiento estricto):
 * - `nutricionista.pasos_completados` permanece cerrada en RLS a `auth.uid() = user_id`
 *   para no ampliar la superficie de exposición directa desde el cliente.
 * - Este endpoint usa `service_role` exclusivamente después de verificar sesión,
 *   rol (`teacher` | `admin` aprobado) y `tenant_id` autoritativo desde `lmsalquimia.profiles`.
 * - Fail-closed: si no hay `tenant_id` válido en el perfil del docente/admin, devuelve 403.
 * - Solo devuelve estado agregado de avance (sin intentos intermedios, respuestas ni chats).
 */
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden ver el avance de alumnos.',
  });
  if (!auth.ok) return auth.response;

  try {
    const supabaseAdmin = getSupabaseAdminClient();

    // Fail-closed: nunca caer a "default" en consulta multi-tenant docente.
    const { data: actorProfile, error: actorError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .select('tenant_id')
      .eq('id', auth.session.userId)
      .maybeSingle();

    const tenantId =
      typeof actorProfile?.tenant_id === 'string' ? actorProfile.tenant_id.trim() : '';

    if (actorError || !tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const [{ data: studentRows, error: studentsError }, { data: docRows, error: docsError }] =
      await Promise.all([
        supabaseAdmin
          .schema('lmsalquimia')
          .from('profiles')
          .select('id, email, display_name, tenant_id')
          .eq('tenant_id', tenantId)
          .eq('role', 'student')
          .order('display_name', { ascending: true }),
        supabaseAdmin
          .schema(DB_SCHEMA)
          .from('documentos')
          .select('id, nombre, carpeta')
          .eq('tenant_id', tenantId)
          .eq('estado', 'publicado'),
      ]);

    if (studentsError) throw studentsError;
    if (docsError) throw docsError;

    const studentsInTenant = (studentRows ?? []).filter(
      (row) => row && typeof row.id === 'string' && row.tenant_id === tenantId
    );
    const docs = docRows ?? [];
    const totalUnits = docs.length;
    const docTitleMap = new Map<string, string>();
    for (const doc of docs) {
      if (doc && typeof doc.id === 'string') {
        docTitleMap.set(doc.id, (typeof doc.nombre === 'string' && doc.nombre.trim()) || doc.id);
      }
    }

    const studentIds = studentsInTenant.map((s) => s.id as string);
    const progressByUser = new Map<string, CompletedUnitItem[]>();

    if (studentIds.length > 0) {
      // Esquema real en Supabase verificado: (id, user_id, document_slug, completed_at).
      const { data: completionRows, error: compError } = await supabaseAdmin
        .schema(DB_SCHEMA)
        .from('pasos_completados')
        .select('user_id, document_slug, completed_at')
        .in('user_id', studentIds)
        .order('completed_at', { ascending: false });

      if (compError) throw compError;

      for (const row of completionRows ?? []) {
        if (!row || typeof row.user_id !== 'string' || typeof row.document_slug !== 'string') continue;
        if (!studentIds.includes(row.user_id)) continue;
        const unitKey = row.document_slug.trim();
        if (!unitKey || isCardDocumentSlug(unitKey)) continue;
        const list = progressByUser.get(row.user_id) ?? [];
        if (!list.some((item) => item.unidad === unitKey)) {
          list.push({
            unidad: unitKey,
            title: docTitleMap.get(unitKey) ?? unitKey,
            completed_at: typeof row.completed_at === 'string' ? row.completed_at : '',
          });
        }
        progressByUser.set(row.user_id, list);
      }
    }

    const summaries: StudentProgressSummary[] = studentsInTenant.map((student) => {
      const userId = student.id as string;
      const items = progressByUser.get(userId) ?? [];
      const completedUnits = items.length;
      const progressPercent =
        totalUnits > 0
          ? Math.min(100, Math.round((completedUnits / totalUnits) * 100))
          : completedUnits > 0
            ? 100
            : 0;
      const lastCompletedAt = items.length > 0 && items[0].completed_at ? items[0].completed_at : null;

      return {
        user_id: userId,
        full_name:
          (typeof student.display_name === 'string' && student.display_name.trim()) ||
          (typeof student.email === 'string' && student.email.trim()) ||
          'Alumno',
        email: typeof student.email === 'string' ? student.email : '',
        completed_units: completedUnits,
        total_units: totalUnits,
        progress_percent: progressPercent,
        last_completed_at: lastCompletedAt,
        status: deriveStatus(completedUnits, totalUnits),
        completed_items: items,
      };
    });

    return NextResponse.json(
      {
        success: true,
        tenant_id: tenantId,
        total_units: totalUnits,
        students: summaries,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/admin/students/progress [GET]');
    logger.error('Admin Student Progress GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      {
        error: 'No se pudo cargar el progreso de los alumnos.',
        correlation_id: logger.correlationId,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
