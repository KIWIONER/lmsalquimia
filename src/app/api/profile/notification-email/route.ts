import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId } from '@/lib/domain/tasks';
import {
  defaultNoopEmailTransport,
  generateVerificationToken,
  resolveNotificationRecipient,
} from '@/lib/notifications/notificationEmail';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const RequestNotificationEmailSchema = z.object({
  notification_email: z.string().trim().email().max(254),
});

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

    const { data } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('user_notification_preferences')
      .select('notification_email, notification_email_verified_at')
      .eq('user_id', session.userId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    const activeRecipient = resolveNotificationRecipient({
      email: session.email,
      notification_email: data?.notification_email ?? null,
      notification_email_verified_at: data?.notification_email_verified_at ?? null,
    });

    return NextResponse.json(
      {
        success: true,
        institutional_email: session.email,
        notification_email: data?.notification_email ?? null,
        verified_at: data?.notification_email_verified_at ?? null,
        active_recipient: activeRecipient,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/profile/notification-email [GET]');
    logger.error('Notification Email GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo cargar la preferencia de correo.', correlation_id: logger.correlationId },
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

  const parsed = RequestNotificationEmailSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Introduce un correo electrónico válido.' }, { status: 400 });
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

    const { rawToken, tokenHash } = generateVerificationToken();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const normalizedEmail = parsed.data.notification_email.toLowerCase();

    const { data: existing } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('user_notification_preferences')
      .select('user_id')
      .eq('user_id', session.userId)
      .maybeSingle();

    if (existing?.user_id) {
      const { error } = await supabaseAdmin
        .schema('lmsalquimia')
        .from('user_notification_preferences')
        .update({
          tenant_id: tenantId,
          notification_email: normalizedEmail,
          notification_email_verified_at: null,
          verification_token_hash: tokenHash,
          verification_expires_at: expiresAt,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', session.userId)
        .eq('tenant_id', tenantId);
      if (error) throw error;
    } else {
      const { error } = await supabaseAdmin
        .schema('lmsalquimia')
        .from('user_notification_preferences')
        .insert({
          user_id: session.userId,
          tenant_id: tenantId,
          notification_email: normalizedEmail,
          notification_email_verified_at: null,
          verification_token_hash: tokenHash,
          verification_expires_at: expiresAt,
        });
      if (error) throw error;
    }

    const origin = new URL(request.url).origin;
    const verificationUrl = `${origin}/api/profile/notification-email/verify?token=${encodeURIComponent(rawToken)}`;

    await defaultNoopEmailTransport.sendVerificationEmail({
      to: normalizedEmail,
      verificationUrl,
      expiresAt,
    });

    return NextResponse.json({
      success: true,
      pending_verification: true,
      notification_email: normalizedEmail,
      expires_at: expiresAt,
    });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/profile/notification-email [POST]');
    logger.error('Notification Email POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo solicitar la verificación.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}
