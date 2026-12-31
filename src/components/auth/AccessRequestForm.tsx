'use client';

import React, { useState } from 'react';
import { CheckCircle2, Send } from 'lucide-react';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

interface AccessRequestFormProps {
  requestedRole: 'student' | 'teacher';
  onBackToLogin?: () => void;
}

export default function AccessRequestForm({
  requestedRole,
  onBackToLogin,
}: AccessRequestFormProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [institution, setInstitution] = useState('');
  const [notes, setNotes] = useState('');
  const [website, setWebsite] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const isTeacher = requestedRole === 'teacher';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/access-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName,
          email,
          requestedRole,
          institution,
          notes,
          website,
        }),
      });
      if (!res.ok) {
        const parsedError = await parseApiError(res);
        setErrorMsg(formatApiErrorForDisplay(parsedError));
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };

      setSuccessMsg(
        data.message ||
          'Hemos recibido tu solicitud. Si procede, recibirás una invitación por correo electrónico.'
      );
      setFullName('');
      setEmail('');
      setInstitution('');
      setNotes('');
      setWebsite('');
    } catch {
      setErrorMsg('Error de conexión. Inténtalo de nuevo más tarde.');
    } finally {
      setSubmitting(false);
    }
  };

  if (successMsg) {
    return (
      <div className="space-y-4">
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 space-y-2">
          <div className="flex items-center gap-2 font-bold text-sm">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            Solicitud enviada
          </div>
          <p className="text-xs leading-relaxed text-emerald-800">{successMsg}</p>
        </div>
        {onBackToLogin && (
          <button
            type="button"
            onClick={onBackToLogin}
            className="w-full py-3 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs uppercase tracking-wider transition-all"
          >
            Volver al inicio de sesión
          </button>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {errorMsg && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-600 text-xs font-semibold rounded-xl text-center">
          {errorMsg}
        </div>
      )}

      {/* Honeypot anti-bot invisible para usuarios reales */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor={`website-${requestedRole}`}>No rellenar este campo</label>
        <input
          id={`website-${requestedRole}`}
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div>
        <label
          htmlFor={`full-name-${requestedRole}`}
          className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider"
        >
          Nombre completo
        </label>
        <input
          id={`full-name-${requestedRole}`}
          type="text"
          required
          disabled={submitting}
          minLength={2}
          maxLength={120}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder={isTeacher ? 'Dra. Laura Gómez' : 'María Pérez'}
          className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all disabled:opacity-60"
        />
      </div>

      <div>
        <label
          htmlFor={`email-${requestedRole}`}
          className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider"
        >
          Correo electrónico
        </label>
        <input
          id={`email-${requestedRole}`}
          type="email"
          required
          disabled={submitting}
          maxLength={200}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={isTeacher ? 'docente@centro.es' : 'tu@email.com'}
          className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all disabled:opacity-60"
        />
      </div>

      <div>
        <label
          htmlFor={`institution-${requestedRole}`}
          className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider"
        >
          Centro / Institución {isTeacher ? '(recomendado)' : '(opcional)'}
        </label>
        <input
          id={`institution-${requestedRole}`}
          type="text"
          disabled={submitting}
          maxLength={160}
          value={institution}
          onChange={(e) => setInstitution(e.target.value)}
          placeholder="Nombre de tu centro educativo"
          className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all disabled:opacity-60"
        />
      </div>

      <div>
        <label
          htmlFor={`notes-${requestedRole}`}
          className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider"
        >
          Notas (opcional)
        </label>
        <textarea
          id={`notes-${requestedRole}`}
          rows={2}
          disabled={submitting}
          maxLength={600}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={
            isTeacher
              ? 'Asignaturas o módulos que impartes...'
              : 'Curso o motivo de acceso...'
          }
          className="w-full px-4 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all resize-none disabled:opacity-60"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className={`w-full py-3.5 text-white font-bold text-sm rounded-xl shadow-lg transition-all disabled:opacity-50 inline-flex items-center justify-center gap-2 ${
          isTeacher
            ? 'bg-slate-900 hover:bg-slate-800 shadow-slate-900/20'
            : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/20'
        }`}
      >
        <Send className="w-4 h-4" />
        {submitting
          ? 'Enviando solicitud...'
          : isTeacher
            ? 'Solicitar acceso docente'
            : 'Solicitar acceso'}
      </button>

      <p className="text-[11px] text-center text-slate-400">
        Todas las cuentas requieren aprobación manual antes de activarse.
      </p>
    </form>
  );
}
