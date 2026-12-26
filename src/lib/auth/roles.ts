export type AppRole = 'student' | 'demo_student' | 'teacher' | 'admin';

export const VALID_APP_ROLES: ReadonlySet<AppRole> = new Set<AppRole>([
  'student',
  'demo_student',
  'teacher',
  'admin',
]);

export const ADMIN_PANEL_ROLES: readonly AppRole[] = ['admin', 'teacher'];
export const ADMIN_ONLY_ROLES: readonly AppRole[] = ['admin'];

/**
 * Extrae el rol autoritativo exclusivamente de app_metadata (mutable solo por service_role).
 * Nunca lee user_metadata ni propiedades enviadas por el cliente.
 * Devuelve null si el rol es desconocido o retirado.
 */
export function extractRoleFromSupabaseUser(user: {
  app_metadata?: Record<string, unknown> | null;
}): AppRole | null {
  const rawRole = user.app_metadata?.role;
  if (rawRole === undefined || rawRole === null) {
    return 'student';
  }
  if (typeof rawRole === 'string' && VALID_APP_ROLES.has(rawRole as AppRole)) {
    return rawRole as AppRole;
  }
  return null;
}

/**
 * Comprueba la marca de aprobación manual en app_metadata.
 */
export function isUserApproved(user: {
  app_metadata?: Record<string, unknown> | null;
}): boolean {
  return user.app_metadata?.approved === true;
}
