export const MIN_PASSWORD_LENGTH = 8;

export function validateNewPassword(password: string, confirmPassword: string): string | null {
  if (!password) {
    return 'Introduce una nueva contraseña.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  }
  if (password !== confirmPassword) {
    return 'Las contraseñas no coinciden.';
  }
  return null;
}

export function mapPasswordUpdateErrorToSpanish(rawMessage: unknown): string {
  const lower = typeof rawMessage === 'string' ? rawMessage.trim().toLowerCase() : '';

  if (lower.includes('different from the old password')) {
    return 'La nueva contraseña debe ser diferente de la actual.';
  }
  if (lower.includes('password should be at least') || lower.includes('weak')) {
    return `La contraseña no cumple los requisitos mínimos de seguridad (al menos ${MIN_PASSWORD_LENGTH} caracteres).`;
  }
  if (lower.includes('too many requests') || lower.includes('rate limit')) {
    return 'Demasiados intentos en poco tiempo. Espera unos minutos antes de volver a intentarlo.';
  }
  if (lower.includes('session') || lower.includes('jwt') || lower.includes('not logged in')) {
    return 'Tu sesión ha caducado. Vuelve a iniciar sesión para cambiar la contraseña.';
  }
  if (lower.includes('network') || lower.includes('failed to fetch')) {
    return 'Error de conexión. Comprueba tu red e inténtalo de nuevo.';
  }

  return 'No se pudo guardar la contraseña. Inténtalo de nuevo.';
}
