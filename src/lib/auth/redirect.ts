/**
 * Valida que la ruta de redirección post-OAuth sea exclusivamente relativa interna.
 */
export function sanitizeCallbackNextPath(rawNext: string | null | undefined): string {
  if (!rawNext) return '/dashboard';
  if (rawNext === '/' || /^\/[^\/\\]/.test(rawNext)) {
    return rawNext;
  }
  return '/dashboard';
}

/**
 * Resuelve la ruta de redirección tras iniciar sesión en /login según el rol de app_metadata
 * y un parámetro ?next= validado contra open-redirect.
 */
export function resolvePostLoginPath(
  role: string | null | undefined,
  rawNext: string | null | undefined
): string {
  const isPanelRole = role === 'admin' || role === 'demo_teacher';
  const fallback = isPanelRole ? '/admin' : '/dashboard';
  if (!rawNext) return fallback;

  const safeNext = sanitizeCallbackNextPath(rawNext);
  if (safeNext === '/login' || safeNext.startsWith('/login?')) {
    return fallback;
  }
  if (!isPanelRole && (safeNext === '/admin' || safeNext.startsWith('/admin/'))) {
    return '/dashboard';
  }
  return safeNext;
}
