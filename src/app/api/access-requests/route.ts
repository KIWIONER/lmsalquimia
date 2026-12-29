import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { checkRateLimit, getClientIp } from '@/lib/redis/rateLimiter';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

const GENERIC_SUCCESS_MESSAGE =
  'Hemos recibido tu solicitud. Si procede, recibirás una invitación por correo electrónico.';

const AccessRequestSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Introduce tu nombre completo.').max(120),
    email: z.string().trim().toLowerCase().email('Introduce un correo electrónico válido.').max(200),
    requestedRole: z.enum(['student', 'teacher']),
    institution: z.string().trim().max(160).optional().or(z.literal('')),
    notes: z.string().trim().max(600).optional().or(z.literal('')),
    // Honeypot anti-bot: debe llegar vacío en usuarios reales
    website: z.string().max(200).optional().or(z.literal('')),
  })
  .strict();

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const rl = await checkRateLimit(ip, 'access_request');
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: 'Has enviado demasiadas solicitudes. Inténtalo de nuevo más tarde.',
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

  const rawBody = await request.json().catch(() => null);
  const parsed = AccessRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Datos de solicitud inválidos.',
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { fullName, email, requestedRole, institution, notes, website } = parsed.data;

  // Honeypot activado: responder igual sin persistir ni delatar detección
  if (website && website.trim().length > 0) {
    return NextResponse.json(
      { success: true, message: GENERIC_SUCCESS_MESSAGE },
      { status: 202, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const { error } = await supabaseAdmin.schema('lmsalquimia').from('access_requests').insert([
      {
        email,
        full_name: fullName,
        requested_role: requestedRole,
        institution: institution ? institution : null,
        notes: notes ? notes : null,
        status: 'pending',
      },
    ]);

    // 23505 = índice único parcial (solicitud pendiente duplicada).
    // Nunca revelar si el email ya existe en auth.users ni en access_requests.
    if (error && error.code !== '23505') {
      throw error;
    }

    return NextResponse.json(
      { success: true, message: GENERIC_SUCCESS_MESSAGE },
      { status: 202, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/access-requests');
    logger.error('Access Request Insert Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      {
        error: 'No se pudo registrar la solicitud en este momento.',
        correlation_id: logger.correlationId,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
