import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { extractRoleFromSupabaseUser, isDemoStudentEnabled } from '@/lib/auth/sessionAuth';
import { resolvePostLoginPath } from '@/lib/auth/redirect';
import { checkRateLimit, getClientIp } from '@/lib/redis/rateLimiter';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const DemoStudentBodySchema = z
  .object({
    next: z.string().max(300).optional(),
  })
  .strict()
  .optional();

export async function POST(request: NextRequest) {
  if (!isDemoStudentEnabled()) {
    return NextResponse.json(
      { error: 'El acceso Demo Alumno está deshabilitado.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const ip = getClientIp(request);
  const rl = await checkRateLimit(ip, 'demo_student_login');
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'Demasiados intentos de acceso demo. Inténtalo de nuevo más tarde.',
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rl.retryAfterSeconds),
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  const demoEmail = (process.env.DEMO_STUDENT_EMAIL || '').trim();
  const demoPassword = process.env.DEMO_STUDENT_PASSWORD || '';
  if (!demoEmail || !demoPassword) {
    return NextResponse.json(
      { error: 'El acceso Demo Alumno no está configurado en el servidor.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawBody = await request.json().catch(() => ({}));
  const parsedBody = DemoStudentBodySchema.safeParse(rawBody);
  const rawNext = parsedBody.success ? parsedBody.data?.next : undefined;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: demoEmail,
      password: demoPassword,
    });

    if (error || !data?.user) {
      return NextResponse.json(
        { error: 'No se pudo iniciar la sesión Demo Alumno.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const role = extractRoleFromSupabaseUser(data.user);
    if (role !== 'demo_student') {
      await supabase.auth.signOut().catch(() => {});
      return NextResponse.json(
        { error: 'La cuenta demo configurada no tiene el rol demo_student.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        success: true,
        role: 'demo_student',
        redirectTo: resolvePostLoginPath('demo_student', rawNext),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/auth/demo-student');
    logger.error('Demo Student Login Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      {
        error: 'No se pudo iniciar la sesión Demo Alumno.',
        correlation_id: logger.correlationId,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
