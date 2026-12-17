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
