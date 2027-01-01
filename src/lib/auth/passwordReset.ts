export const FORGOT_PASSWORD_SUCCESS_MESSAGE =
  'Si el correo está registrado, te enviaremos un enlace para restablecer tu contraseña.';

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateResetEmail(rawEmail: string): string | null {
  const email = rawEmail.trim();
  if (!email) {
    return 'Introduce tu correo electrónico.';
  }
  if (!BASIC_EMAIL_RE.test(email)) {
    return 'Introduce un correo electrónico válido.';
  }
  return null;
}

export function buildPasswordRecoveryRedirectUrl(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const url = new URL('/auth/callback', cleanOrigin);
  url.searchParams.set('type', 'recovery');
  url.searchParams.set('next', '/dashboard');
  return url.toString();
}

export interface PasswordResetErrorLike {
  message?: string | null;
  code?: string | null;
  status?: number | null;
}

export interface PasswordResetOutcome {
  kind: 'success' | 'error';
  message: string;
}

/**
 * Clasifica el resultado de `resetPasswordForEmail` preservando anti-enumeración
 * y evitando filtrar `error.message` crudo o detalles internos al usuario.
 */
export function classifyPasswordResetOutcome(
  error: PasswordResetErrorLike | null | undefined
): PasswordResetOutcome {
  if (!error) {
    return { kind: 'success', message: FORGOT_PASSWORD_SUCCESS_MESSAGE };
  }

  const lowerMsg = typeof error.message === 'string' ? error.message.toLowerCase() : '';
  const lowerCode = typeof error.code === 'string' ? error.code.toLowerCase() : '';
  const status = typeof error.status === 'number' ? error.status : null;

  // Anti-enumeración: si el correo no existe, responder exactamente igual que en éxito.
  if (
    lowerCode === 'user_not_found' ||
    lowerMsg.includes('user not found') ||
    lowerMsg.includes('email not found') ||
    lowerMsg.includes('no user found')
  ) {
    return { kind: 'success', message: FORGOT_PASSWORD_SUCCESS_MESSAGE };
  }

  if (
    status === 429 ||
    lowerCode.includes('rate_limit') ||
    lowerMsg.includes('rate limit') ||
    lowerMsg.includes('too many requests') ||
    lowerMsg.includes('over_email_send_rate_limit')
  ) {
    return {
      kind: 'error',
      message: 'Demasiados intentos en poco tiempo. Espera unos minutos antes de volver a intentarlo.',
    };
  }

  if (lowerMsg.includes('network') || lowerMsg.includes('failed to fetch')) {
    return {
      kind: 'error',
      message: 'Error de conexión. Comprueba tu red e inténtalo de nuevo.',
    };
  }

  return {
    kind: 'error',
    message: 'No pudimos procesar tu solicitud en este momento. Inténtalo de nuevo más tarde.',
  };
}
