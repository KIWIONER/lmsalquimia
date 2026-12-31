export function mapAuthErrorToSpanish(rawMessage: unknown): string {
  const msg = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  const lower = msg.toLowerCase();

  if (!lower) {
    return 'No se pudo iniciar sesión. Inténtalo de nuevo.';
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return 'Correo o contraseña incorrectos. Verifica tus datos e inténtalo de nuevo.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Debes confirmar tu correo electrónico antes de iniciar sesión.';
  }
  if (lower.includes('too many requests') || lower.includes('rate limit')) {
    return 'Demasiados intentos en poco tiempo. Espera unos minutos antes de volver a intentarlo.';
  }
  if (lower.includes('user banned') || lower.includes('account disabled')) {
    return 'Esta cuenta está deshabilitada temporalmente. Contacta con soporte.';
  }
  if (lower.includes('network') || lower.includes('failed to fetch')) {
    return 'Error de conexión. Comprueba tu red e inténtalo de nuevo.';
  }
  if (
    lower.includes('no tiene permisos') ||
    lower.includes('pendiente de aprobación') ||
    lower.includes('rol válido')
  ) {
    return msg;
  }

  return 'No se pudo completar el inicio de sesión. Inténtalo de nuevo.';
}
