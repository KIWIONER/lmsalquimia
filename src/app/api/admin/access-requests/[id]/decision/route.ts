import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { ADMIN_ONLY_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const RequestIdSchema = z.string().uuid('ID de solicitud inválido.');
const DecisionBodySchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
  })
  .strict();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, ADMIN_ONLY_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo el administrador puede aprobar o rechazar solicitudes.',
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const parsedId = RequestIdSchema.safeParse(id);
  if (!parsedId.success) {
    return NextResponse.json({ error: 'ID de solicitud inválido.' }, { status: 400 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsedBody = DecisionBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return NextResponse.json({ error: 'Decisión inválida.' }, { status: 400 });
  }

  const { decision } = parsedBody.data;

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const { data: reqRow, error: fetchError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('access_requests')
      .select('id, email, full_name, requested_role, status')
      .eq('id', parsedId.data)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!reqRow) {
      return NextResponse.json({ error: 'Solicitud no encontrada.' }, { status: 404 });
    }
    if (reqRow.status !== 'pending') {
      return NextResponse.json(
        { error: 'Esta solicitud ya fue resuelta anteriormente.' },
        { status: 409 }
      );
    }

    if (decision === 'approve') {
      const targetRole = reqRow.requested_role === 'teacher' ? 'teacher' : 'student';
      const nextAfterInvite = targetRole === 'teacher' ? '/admin' : '/dashboard';
      const redirectTo = `${request.nextUrl.origin}/auth/callback?next=${encodeURIComponent(nextAfterInvite)}`;

      const { data: inviteData, error: inviteError } =
        await supabaseAdmin.auth.admin.inviteUserByEmail(reqRow.email, {
          data: { full_name: reqRow.full_name },
          redirectTo,
        });

      if (inviteError || !inviteData?.user) {
        const msg = inviteError?.message || 'Error enviando invitación';
        const errStatus = (inviteError as { status?: number } | null)?.status;
        const logger = createRequestLogger('/api/admin/access-requests/[id]/decision [POST]');
        logger.error('Supabase inviteUserByEmail failed', {
          status: errStatus,
          error: msg,
        });
        const isConflict = /already|exists|registered/i.test(msg);
        const isRateLimit = errStatus === 429 || /rate limit|too many|over_email_send_rate_limit/i.test(msg);
        return NextResponse.json(
          {
            error: isConflict
              ? 'Este correo ya existe en Supabase Auth. Gestiona su rol y aprobación manualmente.'
              : isRateLimit
                ? 'Se alcanzó el límite temporal de envíos de correo de Supabase. Espera unos minutos o configura un SMTP propio.'
                : 'No se pudo enviar la invitación por correo.',
            correlation_id: logger.correlationId,
          },
          { status: isConflict ? 409 : isRateLimit ? 429 : 502 }
        );
      }

      // Fijar app_metadata autoritativo (inviteUserByEmail solo acepta user_metadata en data)
      const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(
        inviteData.user.id,
        {
          app_metadata: {
            role: targetRole,
            approved: true,
          },
        }
      );
      if (metaError) throw metaError;

      // Sincronizar lmsalquimia.profiles con el rol aprobado (permitido para service_role)
      await supabaseAdmin
        .schema('lmsalquimia')
        .from('profiles')
        .upsert({
          id: inviteData.user.id,
          email: reqRow.email,
          role: targetRole,
          display_name: reqRow.full_name,
        });
    }

    const newStatus = decision === 'approve' ? 'approved' : 'rejected';
    const { data: updatedRow, error: updateError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('access_requests')
      .update({
        status: newStatus,
        reviewed_by: auth.session.userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', parsedId.data)
      .eq('status', 'pending')
      .select('id, email, full_name, requested_role, institution, notes, status, reviewed_by, reviewed_at, created_at')
      .single();

    if (updateError) throw updateError;

    return NextResponse.json(
      { success: true, request: updatedRow },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/admin/access-requests/[id]/decision');
    logger.error('Access Request Decision Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      {
        error: 'No se pudo procesar la decisión sobre la solicitud.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
