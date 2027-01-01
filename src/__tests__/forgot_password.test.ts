import { describe, expect, it } from 'vitest';
import {
  FORGOT_PASSWORD_SUCCESS_MESSAGE,
  buildPasswordRecoveryRedirectUrl,
  classifyPasswordResetOutcome,
  validateResetEmail,
} from '@/lib/auth/passwordReset';

describe('passwordReset helpers', () => {
  it('valida formato básico de correo electrónico', () => {
    expect(validateResetEmail('')).toBe('Introduce tu correo electrónico.');
    expect(validateResetEmail('   ')).toBe('Introduce tu correo electrónico.');
    expect(validateResetEmail('no-es-un-email')).toBe('Introduce un correo electrónico válido.');
    expect(validateResetEmail('alumno@lmsalquimia.com')).toBeNull();
  });

  it('construye redirectTo dinámico apuntando a /auth/callback?type=recovery&next=/dashboard', () => {
    expect(buildPasswordRecoveryRedirectUrl('https://lmsalquimia.vercel.app')).toBe(
      'https://lmsalquimia.vercel.app/auth/callback?type=recovery&next=%2Fdashboard'
    );
    expect(buildPasswordRecoveryRedirectUrl('https://lmsalquimia.vercel.app/')).toBe(
      'https://lmsalquimia.vercel.app/auth/callback?type=recovery&next=%2Fdashboard'
    );
  });

  it('mantiene anti-enumeración devolviendo el mismo mensaje neutro en éxito y correo inexistente', () => {
    const ok = classifyPasswordResetOutcome(null);
    const missing = classifyPasswordResetOutcome({
      code: 'user_not_found',
      message: 'User not found',
      status: 400,
    });

    expect(ok).toEqual({ kind: 'success', message: FORGOT_PASSWORD_SUCCESS_MESSAGE });
    expect(missing).toEqual({ kind: 'success', message: FORGOT_PASSWORD_SUCCESS_MESSAGE });
  });

  it('mapea rate_limit, red y errores inesperados sin filtrar internals ni error.message crudo', () => {
    const rateLimited = classifyPasswordResetOutcome({
      code: 'over_email_send_rate_limit',
      message: 'For security purposes, you can only request this once every 60 seconds',
      status: 429,
    });
    expect(rateLimited.kind).toBe('error');
    expect(rateLimited.message).toContain('Demasiados intentos');

    const network = classifyPasswordResetOutcome({ message: 'Failed to fetch' });
    expect(network.kind).toBe('error');
    expect(network.message).toContain('Error de conexión');

    const unknown = classifyPasswordResetOutcome({
      code: 'internal_smtp_boom',
      message: 'SMTP password rejected for host smtp.secret.internal',
      status: 500,
    });
    expect(unknown.kind).toBe('error');
    expect(unknown.message).not.toContain('smtp.secret.internal');
    expect(unknown.message).not.toContain('password rejected');
    expect(unknown.message).toBe(
      'No pudimos procesar tu solicitud en este momento. Inténtalo de nuevo más tarde.'
    );
  });
});
