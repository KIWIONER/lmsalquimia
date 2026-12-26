import { NextResponse } from 'next/server';
import { validateAdminCredentials, signAdminToken, ADMIN_COOKIE_NAME } from '@/lib/auth/adminAuth';
import { checkRateLimit } from '@/lib/redis/rateLimiter';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

function getClientIp(request: Request): string {
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return 'unknown';
}

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(ip, 'admin_login');
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Demasiados intentos de acceso. Inténtalo de nuevo más tarde.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Payload JSON inválido' }, { status: 400 });
    }
    const { email, password } = body;

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return NextResponse.json(
        { error: 'Email y contraseña son obligatorios' },
        { status: 400 }
      );
    }

    const role = validateAdminCredentials(email, password);

    if (!role) {
      return NextResponse.json(
        { error: 'Credenciales administrativas incorrectas' },
        { status: 401 }
      );
    }

    const token = await signAdminToken(email, role);

    const response = NextResponse.json({
      success: true,
      user: { email, role }
    });

    response.cookies.set({
      name: ADMIN_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8, // 8 horas
    });

    return response;
  } catch (error: unknown) {
    const logger = createRequestLogger('/api/admin/auth/login');
    logger.error('Admin Login API Error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'Error interno en el servidor de autenticación',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
