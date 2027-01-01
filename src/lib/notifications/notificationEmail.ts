import crypto from 'node:crypto';

export interface NotificationEmailProfile {
  email: string;
  notification_email?: string | null;
  notification_email_verified_at?: string | null;
}

export interface NotificationEmailTransport {
  sendVerificationEmail(params: {
    to: string;
    verificationUrl: string;
    expiresAt: string;
  }): Promise<void>;
}

/**
 * Devuelve el correo personal solo si está verificado (`notification_email_verified_at`).
 * En caso contrario, aplica fallback automático al correo institucional.
 */
export function resolveNotificationRecipient(user: NotificationEmailProfile): string {
  const personal =
    typeof user.notification_email === 'string' ? user.notification_email.trim() : '';
  const verified =
    typeof user.notification_email_verified_at === 'string' &&
    user.notification_email_verified_at.trim().length > 0;

  if (personal && verified) {
    return personal;
  }
  return (user.email || '').trim();
}

export function generateVerificationToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashVerificationToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashVerificationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export const defaultNoopEmailTransport: NotificationEmailTransport = {
  async sendVerificationEmail() {
    // Transporte real desacoplado: configurable con proveedor SMTP/SES/Resend en producción.
  },
};
