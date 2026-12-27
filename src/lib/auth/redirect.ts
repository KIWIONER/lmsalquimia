/**
 * Valida que la ruta de redirección post-login sea exclusivamente relativa interna.
 */
export function sanitizeCallbackNextPath(rawNext: string | null | undefined): string {
  if (!rawNext) return '/dashboard';
  if (rawNext === '/' || /^\/[^/\\]/.test(rawNext)) {
    return rawNext;
  }
  return '/dashboard';
}

function isLoginPath(pathname: string): boolean {
  return pathname === '/login' || pathname.startsWith('/login?') || pathname.startsWith('/login/');
}

/**
 * Resuelve la ruta de redirección tras iniciar sesión según el rol de app_metadata
 * y un parámetro ?next= validado contra open-redirect.
 */
export function resolvePostLoginPath(
  role: string | null | undefined,
  rawNext: string | null | undefined
): string {
  const isPanelRole = role === 'admin' || role === 'teacher';
  const fallback = isPanelRole ? '/admin' : '/dashboard';
  if (!rawNext) return fallback;

  const safeNext = sanitizeCallbackNextPath(rawNext);
  if (isLoginPath(safeNext)) {
    return fallback;
  }
  if (!isPanelRole && (safeNext === '/admin' || safeNext.startsWith('/admin/'))) {
    return '/dashboard';
  }
  return safeNext;
}

/**
 * Devuelve un query param ?next= seguro si fue provisto, o cadena vacía.
 */
export function buildNextQuery(rawNext: string | null | undefined): string {
  if (!rawNext) return '';
  if (rawNext === '/' || /^\/[^/\\]/.test(rawNext)) {
    return `?next=${encodeURIComponent(rawNext)}`;
  }
  return '';
}
