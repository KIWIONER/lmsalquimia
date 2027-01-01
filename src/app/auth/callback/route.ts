import { NextResponse } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { sanitizeCallbackNextPath } from '@/lib/auth/redirect';
import { createRequestLogger } from '@/lib/shared/logger';

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  'invite',
  'signup',
  'recovery',
  'magiclink',
  'email',
  'email_change',
]);

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const tokenHash = searchParams.get('token_hash');
  const typeParam = searchParams.get('type') as EmailOtpType | null;
  const next = sanitizeCallbackNextPath(searchParams.get('next'));

  const supabase = await createClient();

  // Flujo 1: PKCE / OAuth (`?code=...`)
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  // Flujo 2: Invitación / Recovery / Magic Link (`?token_hash=...&type=...`)
  if (tokenHash && typeParam && ALLOWED_OTP_TYPES.has(typeParam)) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: typeParam,
    });
    if (!error) {
      if (typeParam === 'invite' || typeParam === 'recovery') {
        const setPasswordUrl = new URL('/auth/set-password', origin);
        setPasswordUrl.searchParams.set('next', next);
        return NextResponse.redirect(setPasswordUrl.toString());
      }
      return NextResponse.redirect(`${origin}${next}`);
    }

    const logger = createRequestLogger('/auth/callback [GET]');
    logger.error('auth_callback_verify_otp_failed', {
      type: typeParam,
      code: error.code ?? null,
      status: error.status ?? null,
    });
  }

  return NextResponse.redirect(`${origin}/login?error=auth-failed`);
}
