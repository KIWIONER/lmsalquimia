import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { assertDocumentAccess, resolveUserTenantId } from '@/lib/auth/bola';
import { getCerebroHeaders, getCerebroPyUrl } from '@/lib/shared/cerebroClient';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

const CardRefineBodySchema = z
  .object({
    documento_id: z.string().trim().min(1).max(128),
    card_id: z.string().trim().min(1).max(128).optional(),
    titulo: z.string().trim().min(1).max(300),
    contenido: z.string().trim().min(1).max(25000),
    instruction: z.string().trim().max(500).optional(),
    action: z
      .enum(['fix_ocr', 'translate_es', 'repair_table', 'organize_headings', 'custom'])
      .optional(),
  })
  .strict();

function getSupabaseAdmin() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Configuración de Supabase de servidor incompleta.');
  }
  return createClient(supabaseUrl, serviceRoleKey);
}

export async function POST(request: NextRequest) {
  const logger = createRequestLogger(
    '/api/admin/cards/refine [POST]',
    request.headers.get('x-correlation-id') || undefined
  );

  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: 'No autorizado',
    });
    if (!auth.ok) return auth.response;
    const { session } = auth;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'JSON inválido en la solicitud.', correlation_id: logger.correlationId },
        { status: 400 }
      );
    }

    const parsed = CardRefineBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Parámetros inválidos para refinar la tarjeta.',
          correlation_id: logger.correlationId,
        },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();
    const tenantId = await resolveUserTenantId(supabaseAdmin, session.userId);
    const access = await assertDocumentAccess(
      supabaseAdmin,
      session,
      tenantId,
      parsed.data.documento_id,
      'write'
    );
    if (!access.ok) return access.response;

    const cerebroPyUrl = getCerebroPyUrl();
    const headers: Record<string, string> = {
      ...getCerebroHeaders(),
      'X-Correlation-Id': logger.correlationId,
    };

    const upstreamRes = await fetch(`${cerebroPyUrl}/api/cards/refine`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tenant_id: access.document.tenant_id,
        documento_id: parsed.data.documento_id,
        ...(parsed.data.card_id ? { card_id: parsed.data.card_id } : {}),
        titulo: parsed.data.titulo,
        contenido: parsed.data.contenido,
        ...(parsed.data.instruction ? { instruction: parsed.data.instruction } : {}),
        ...(parsed.data.action ? { action: parsed.data.action } : {}),
        user_id: session.userId,
      }),
    });

    if (!upstreamRes.ok) {
      const upstreamStatus = upstreamRes.status;
      logger.error('cerebro-py /api/cards/refine failed', { status: upstreamStatus });
      if (upstreamStatus === 400) {
        return NextResponse.json(
          {
            error: 'La solicitud fue rechazada por validación de seguridad.',
            correlation_id: logger.correlationId,
          },
          { status: 400 }
        );
      }
      if (upstreamStatus === 429) {
        return NextResponse.json(
          {
            error: 'Se ha alcanzado el límite de refinamientos por ahora. Inténtalo más tarde.',
            correlation_id: logger.correlationId,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        {
          error: 'No se pudo refinar la tarjeta en este momento.',
          correlation_id: logger.correlationId,
        },
        { status: upstreamStatus >= 500 ? 503 : upstreamStatus }
      );
    }

    const data = await upstreamRes.json();
    return NextResponse.json({
      success: true,
      titulo: data.titulo,
      contenido: data.contenido,
      verification: data.verification,
      provider: data.provider,
      model: data.model,
      latency_ms: data.latency_ms,
      correlation_id: logger.correlationId,
    });
  } catch (error: unknown) {
    logger.error('Card refine BFF error', { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: 'Error interno al refinar la tarjeta.',
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
