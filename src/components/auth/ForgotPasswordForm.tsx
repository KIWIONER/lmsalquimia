'use client';

import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Mail } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  buildPasswordRecoveryRedirectUrl,
  classifyPasswordResetOutcome,
  validateResetEmail,
} from '@/lib/auth/passwordReset';

export default function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    setErrorMsg(null);
    setSuccessMsg(null);

    const validationError = validateResetEmail(email);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    const origin =
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      (typeof window !== 'undefined' ? window.location.origin : '');
    if (!origin) {
      setErrorMsg('No pudimos determinar la dirección de retorno. Inténtalo de nuevo.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: buildPasswordRecoveryRedirectUrl(origin),
      });

      const outcome = classifyPasswordResetOutcome(error);
      if (outcome.kind === 'success') {
        setSuccessMsg(outcome.message);
      } else {
        setErrorMsg(outcome.message);
      }
    } catch {
      const outcome = classifyPasswordResetOutcome({ message: 'network error' });
      setErrorMsg(outcome.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-center gap-2 border bg-rose-50 border-rose-200 text-rose-800"
        >
          <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div
          role="status"
          className="rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-center gap-2 border bg-emerald-50 border-emerald-200 text-emerald-900"
        >
          <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="forgot-password-email" className="text-xs font-bold text-slate-700">
          Correo electrónico
        </label>
        <input
          id="forgot-password-email"
          type="email"
          required
          autoComplete="email"
          disabled={submitting}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="tu@correo.com"
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-60"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60"
      >
        <Mail size={14} aria-hidden="true" />
        {submitting ? 'Enviando enlace...' : 'Enviar enlace de recuperación'}
      </button>
    </form>
  );
}
