import { NextResponse, type NextRequest } from 'next/server';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import {
  ADMIN_ONLY_ROLES,
  ADMIN_PANEL_ROLES,
  extractRoleFromSupabaseUser,
  isUserApproved,
  type AppRole,
} from '@/lib/auth/roles';

export {
  ADMIN_ONLY_ROLES,
  ADMIN_PANEL_ROLES,
  extractRoleFromSupabaseUser,
  isUserApproved,
  type AppRole,
};

export interface AuthenticatedSession {
  userId: string;
  email: string;
  role: AppRole;
  approved: boolean;
}

/**
 * Política central fail-closed:
 * - Roles inválidos o retirados: siempre denegados.
 * - admin: permitido sin requerir flag approved adicional.
 * - student y teacher: requieren app_metadata.approved === true.
 */
export function isRoleAllowedAccess(role: AppRole | null, approved: boolean): boolean {
  if (!role) return false;
  if (role === 'admin') return true;
  return approved === true;
}

/**
 * Resuelve la sesión autenticada exclusivamente mediante Supabase Auth.
 * Aplica de forma fail-closed las reglas de rol y aprobación manual.
 */
export async function getAuthenticatedSession(
  _request?: NextRequest
): Promise<AuthenticatedSession | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) return null;

    const role = extractRoleFromSupabaseUser(user);
    const approved = isUserApproved(user);

    if (!role || !isRoleAllowedAccess(role, approved)) {
      return null;
    }

    return {
      userId: user.id,
      email: (user.email || '').trim().toLowerCase(),
      role,
      approved,
    };
  } catch {
    return null;
  }
}

export type RoleCheckResult =
  | { ok: true; session: AuthenticatedSession }
  | { ok: false; response: NextResponse };

/**
 * Valida sesión, aprobación y rol en profundidad para Route Handlers server-side.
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

export interface RequirePageSessionOptions {
  nextPath: string;
  allowedRoles?: readonly AppRole[];
  loginPath?: '/login/alumno' | '/login/profesor';
}

/**
 * Guard server-side fail-closed para Server Components y layouts protegidos.
 * Replica exactamente las reglas de rol y aprobación manual de updateSession()
 * y redirige antes de renderizar cualquier contenido privado.
 */
export async function requirePageSession(
  options: RequirePageSessionOptions
): Promise<AuthenticatedSession> {
  const { nextPath, allowedRoles } = options;
  const isAdminPanel =
    Array.isArray(allowedRoles) &&
    allowedRoles.length > 0 &&
    allowedRoles.every((r) => ADMIN_PANEL_ROLES.includes(r));

  let user: {
    id: string;
    email?: string | null;
    app_metadata?: Record<string, unknown> | null;
  } | null = null;

  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    user = data?.user ?? null;
  } catch {
    user = null;
  }

  const role = user ? extractRoleFromSupabaseUser(user) : null;
  const approved = user ? isUserApproved(user) : false;
  const accessAllowed = role ? isRoleAllowedAccess(role, approved) : false;

  const targetLoginPath =
    options.loginPath ??
    (isAdminPanel || role === 'teacher' ? '/login/profesor' : '/login/alumno');

  if (!user) {
    redirect(`${targetLoginPath}?next=${encodeURIComponent(nextPath)}`);
  }

  if (!role || (allowedRoles && !allowedRoles.includes(role))) {
    redirect(
      `${targetLoginPath}?next=${encodeURIComponent(nextPath)}&error=unauthorized`
    );
  }

  if (!accessAllowed) {
    redirect(
      `${targetLoginPath}?next=${encodeURIComponent(nextPath)}&error=pending_approval`
    );
  }

  return {
    userId: user.id,
    email: (user.email || '').trim().toLowerCase(),
    role,
    approved,
  };
}
