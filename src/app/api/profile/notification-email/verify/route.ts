import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { hashVerificationToken } from '@/lib/notifications/notificationEmail';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const token = new URL(request.url).searchParams.get('token')?.trim() || '';
  if (!token || token.length < 16) {
    return NextResponse.json({ error: 'Token de verificación inválido.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tokenHash = hashVerificationToken(token);

    const { data: pref, error: fetchError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('user_notification_preferences')
      .select('user_id, tenant_id, notification_email, verification_expires_at')
      .eq('verification_token_hash', tokenHash)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!pref) {
      return NextResponse.json({ error: 'Enlace inválido o ya utilizado.' }, { status: 404 });
    }

    const expiresAt = pref.verification_expires_at
      ? new Date(pref.verification_expires_at).getTime()
      : 0;
    if (!expiresAt || expiresAt < Date.now()) {
      return NextResponse.json({ error: 'El enlace de verificación ha caducado.' }, { status: 410 });
    }

    const verifiedAt = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('user_notification_preferences')
      .update({
        notification_email_verified_at: verifiedAt,
        verification_token_hash: null,
        verification_expires_at: null,
        updated_at: verifiedAt,
      })
      .eq('user_id', pref.user_id)
      .eq('tenant_id', pref.tenant_id);

    if (updateError) throw updateError;

    return NextResponse.json({
      success: true,
      verified_at: verifiedAt,
      notification_email: pref.notification_email,
    });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/profile/notification-email/verify [GET]');
    logger.error('Notification Email Verify GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo verificar el correo.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
