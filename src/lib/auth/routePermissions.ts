export type AppRole = 'student' | 'teacher' | 'admin';

export const ALL_AUTHENTICATED_ROLES: readonly AppRole[] = ['student', 'teacher', 'admin'];
export const ADMIN_PANEL_ROLES: readonly AppRole[] = ['teacher', 'admin'];
export const FULL_ADMIN_ONLY_ROLES: readonly AppRole[] = ['admin'];

export interface RoutePermissionRule {
  prefix: string;
  allowedRoles: readonly AppRole[];
  defaultLoginPath: string;
}

/**
 * Fuente única de verdad para permisos por ruta.
 * Consumida por:
 * - `src/lib/supabase/middleware.ts`
 * - `src/components/AppShell.tsx`
 * - `src/components/BottomNavigation.tsx`
 */
export const ROUTE_PERMISSION_RULES: readonly RoutePermissionRule[] = [
  { prefix: '/admin/alumnos', allowedRoles: ADMIN_PANEL_ROLES, defaultLoginPath: '/login/profesor' },
  { prefix: '/admin', allowedRoles: ADMIN_PANEL_ROLES, defaultLoginPath: '/login/profesor' },
  { prefix: '/planificacion', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/evaluacion', allowedRoles: FULL_ADMIN_ONLY_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/historial', allowedRoles: FULL_ADMIN_ONLY_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/perfil', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/dashboard', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/biblioteca', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/calendario', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
  { prefix: '/leccion', allowedRoles: ALL_AUTHENTICATED_ROLES, defaultLoginPath: '/login/alumno' },
];

export function normalizeRoutePathname(pathname: string): string {
  if (!pathname) return '/';
  const collapsed = pathname.replace(/\/{2,}/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.replace(/\/+$/, '');
  }
  return collapsed;
}

export function findRouteRule(pathname: string): RoutePermissionRule | null {
  const normalized = normalizeRoutePathname(pathname);
  for (const rule of ROUTE_PERMISSION_RULES) {
    if (normalized === rule.prefix || normalized.startsWith(`${rule.prefix}/`)) {
      return rule;
    }
  }
  return null;
}

export function getAllowedRolesForPath(pathname: string): readonly AppRole[] | null {
  const rule = findRouteRule(pathname);
  return rule ? rule.allowedRoles : null;
}

export function isProtectedRoute(pathname: string): boolean {
  return findRouteRule(pathname) !== null;
}

export function canRoleAccessPath(pathname: string, role: AppRole | null): boolean {
  const allowedRoles = getAllowedRolesForPath(pathname);
  if (!allowedRoles) return true;
  if (!role) return false;
  return allowedRoles.includes(role);
}

export function getLoginPathForRoute(pathname: string, role: AppRole | null): string {
  const rule = findRouteRule(pathname);
  if (rule?.prefix === '/admin') return '/login/profesor';
  if (role === 'teacher') return '/login/profesor';
  return rule?.defaultLoginPath ?? '/login/alumno';
}
