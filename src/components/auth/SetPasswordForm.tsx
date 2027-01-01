'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, KeyRound } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import {
  MIN_PASSWORD_LENGTH,
  mapPasswordUpdateErrorToSpanish,
  validateNewPassword,
} from '@/lib/auth/passwordValidation';

interface SetPasswordFormProps {
  mode?: 'onboarding' | 'profile';
  nextPath?: string;
}

export default function SetPasswordForm({
  mode = 'onboarding',
  nextPath = '/dashboard',
}: SetPasswordFormProps) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const idPrefix = mode === 'onboarding' ? 'onboarding' : 'profile';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    setErrorMsg(null);
    setSuccessMsg(null);

    const validationError = validateNewPassword(password, confirmPassword);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setErrorMsg(mapPasswordUpdateErrorToSpanish(error.message));
        return;
      }

      setPassword('');
      setConfirmPassword('');

      if (mode === 'onboarding') {
        setSuccessMsg('Contraseña guardada correctamente. Redirigiendo...');
        router.replace(nextPath);
        router.refresh();
      } else {
        setSuccessMsg('Contraseña actualizada correctamente.');
      }
    } catch {
      setErrorMsg('Error de conexión. Comprueba tu red e inténtalo de nuevo.');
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
        <label htmlFor={`${idPrefix}-new-password`} className="text-xs font-bold text-slate-700">
          Nueva contraseña
        </label>
        <input
          id={`${idPrefix}-new-password`}
          type="password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          autoComplete="new-password"
          disabled={submitting}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={`Mínimo ${MIN_PASSWORD_LENGTH} caracteres`}
          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 disabled:opacity-60"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-confirm-password`}
          className="text-xs font-bold text-slate-700"
        >
          Confirmar contraseña
        </label>
        <input
          id={`${idPrefix}-confirm-password`}
          type="password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          autoComplete="new-password"
          disabled={submitting}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Repite la nueva contraseña"
          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-900 disabled:opacity-60"
        />
      </div>

      <div className={mode === 'profile' ? 'flex justify-end' : ''}>
        <button
          type="submit"
          disabled={submitting}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60 ${
            mode === 'onboarding' ? 'w-full' : ''
          }`}
        >
          <KeyRound size={14} aria-hidden="true" />
          {submitting
            ? 'Guardando...'
            : mode === 'onboarding'
              ? 'Guardar contraseña y continuar'
              : 'Actualizar contraseña'}
        </button>
      </div>
    </form>
  );
}
