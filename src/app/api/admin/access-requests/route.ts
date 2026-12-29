import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { ADMIN_ONLY_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const StatusFilterSchema = z.enum(['pending', 'approved', 'rejected', 'all']).default('pending');

export async function GET(request: NextRequest) {
  const auth = await requireRole(request, ADMIN_ONLY_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo el administrador puede gestionar solicitudes de acceso.',
  });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const parsedStatus = StatusFilterSchema.safeParse(searchParams.get('status') || 'pending');
  if (!parsedStatus.success) {
    return NextResponse.json({ error: 'Filtro de estado inválido.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    let query = supabaseAdmin
      .schema('lmsalquimia')
      .from('access_requests')
      .select('id, email, full_name, requested_role, institution, notes, status, reviewed_by, reviewed_at, created_at')
      .order('created_at', { ascending: false })
      .limit(200);

    if (parsedStatus.data !== 'all') {
      query = query.eq('status', parsedStatus.data);
    }

    const { data, error } = await query;
    if (error) throw error;

    return NextResponse.json(
      { success: true, requests: data || [] },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/admin/access-requests [GET]');
    logger.error('Admin Access Requests GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      {
        error: 'No se pudieron obtener las solicitudes de acceso.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
