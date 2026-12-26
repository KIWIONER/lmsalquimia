import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { ADMIN_COOKIE_NAME, verifyAdminToken } from '@/lib/auth/adminAuth';

export type AppRole = 'student' | 'demo_student' | 'demo_teacher' | 'admin';

const VALID_APP_ROLES = new Set<AppRole>([
  'student',
  'demo_student',
  'demo_teacher',
  'admin',
]);

export const ADMIN_PANEL_ROLES: readonly AppRole[] = ['admin', 'demo_teacher'];

export interface AuthenticatedSession {
  userId: string;
  email: string;
  role: AppRole;
  source: 'supabase' | 'legacy_cookie';
}

export function isLegacyAdminAuthEnabled(): boolean {
  return process.env.ALLOW_LEGACY_ADMIN_AUTH === 'true';
}

/**
 * Extrae el rol autoritativo exclusivamente de app_metadata (mutable solo por service_role).
 * Nunca lee user_metadata ni propiedades enviadas por el cliente.
 */
export function extractRoleFromSupabaseUser(user: {
  app_metadata?: Record<string, unknown> | null;
}): AppRole {
  const rawRole = user.app_metadata?.role;
  if (typeof rawRole === 'string' && VALID_APP_ROLES.has(rawRole as AppRole)) {
    return rawRole as AppRole;
  }
  return 'student';
}

/**
 * Resuelve la sesión autenticada en modo dual:
 * 1. Prioriza siempre la sesión de Supabase Auth (app_metadata.role).
 * 2. Solo si no hay sesión Supabase y ALLOW_LEGACY_ADMIN_AUTH === 'true',
 *    acepta la cookie legacy alquimia_admin_session.
 */
export async function getAuthenticatedSession(
  request: NextRequest
): Promise<AuthenticatedSession | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (user) {
      return {
        userId: user.id,
        email: (user.email || '').trim().toLowerCase(),
        role: extractRoleFromSupabaseUser(user),
        source: 'supabase',
      };
    }
  } catch {
    // Continúa únicamente al fallback legacy si está habilitado explícitamente
  }

  if (isLegacyAdminAuthEnabled()) {
    const legacyToken = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
    if (legacyToken) {
      const payload = await verifyAdminToken(legacyToken);
      if (payload?.email && VALID_APP_ROLES.has(payload.role)) {
        return {
          userId: `legacy:${payload.email.trim().toLowerCase()}`,
          email: payload.email.trim().toLowerCase(),
          role: payload.role,
          source: 'legacy_cookie',
        };
      }
    }
  }

  return null;
}

export type RoleCheckResult =
  | { ok: true; session: AuthenticatedSession }
  | { ok: false; response: NextResponse };

/**
 * Valida sesión y rol en profundidad para Route Handlers server-side.
 */
export async function requireRole(
  request: NextRequest,
  allowedRoles: readonly AppRole[],
  options?: { unauthorizedMessage?: string; forbiddenMessage?: string }
): Promise<RoleCheckResult> {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: options?.unauthorizedMessage ?? 'No autorizado' },
        { status: 401 }
      ),
    };
  }

  if (!allowedRoles.includes(session.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: options?.forbiddenMessage ?? 'No tienes permisos suficientes para esta acción.' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session };
}
