'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, AlertCircle } from 'lucide-react';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

export default function NotificationEmailCard() {
  const [institutionalEmail, setInstitutionalEmail] = useState('');
  const [notificationEmail, setNotificationEmail] = useState('');
  const [verifiedAt, setVerifiedAt] = useState<string | null>(null);
  const [activeRecipient, setActiveRecipient] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/profile/notification-email', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setInstitutionalEmail(data.institutional_email || '');
        setNotificationEmail(data.notification_email || '');
        setVerifiedAt(data.verified_at || null);
        setActiveRecipient(data.active_recipient || data.institutional_email || '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notificationEmail.trim() || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch('/api/profile/notification-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notification_email: notificationEmail.trim() }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setFeedback({ type: 'error', text: formatApiErrorForDisplay(parsed) });
        return;
      }
      setVerifiedAt(null);
      setFeedback({
        type: 'ok',
        text: 'Solicitud registrada. Hasta que verifiques el enlace, los avisos seguirán llegando a tu correo institucional.',
      });
    } catch {
      setFeedback({ type: 'error', text: 'No se pudo actualizar tu preferencia en este momento.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Correo de avisos"
      className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
            <Mail size={16} aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Correo para avisos</h2>
            <p className="text-xs text-slate-500">
              Actualmente recibes los avisos en:{' '}
              <strong className="text-slate-800">{activeRecipient || institutionalEmail}</strong>
            </p>
          </div>
        </div>
        {verifiedAt ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
            <CheckCircle2 size={12} aria-hidden="true" />
            Verificado
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-bold">
            Usando institucional
          </span>
        )}
      </div>

      <form onSubmit={handleSave} className="flex flex-col sm:flex-row gap-2">
        <input
          type="email"
          required
          value={notificationEmail}
          onChange={(e) => setNotificationEmail(e.target.value)}
          placeholder="correo-personal@ejemplo.com"
          aria-label="Correo personal para recibir avisos"
          className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs sm:text-sm"
        />
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60 shrink-0"
        >
          {saving ? 'Guardando...' : 'Solicitar verificación'}
        </button>
      </form>

      {feedback && (
        <p
          role="status"
          className={`text-xs flex items-center gap-1.5 ${
            feedback.type === 'error' ? 'text-rose-700' : 'text-emerald-800'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertCircle size={13} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={13} aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </p>
      )}
    </section>
  );
}
