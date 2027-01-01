'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';

interface AccessRequestRow {
  id: string;
  email: string;
  full_name: string;
  requested_role: 'student' | 'teacher';
  institution: string | null;
  notes: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
}

type StatusFilter = 'pending' | 'approved' | 'rejected' | 'all';

const STATUS_BADGE: Record<AccessRequestRow['status'], string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  approved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
};

const STATUS_LABEL: Record<AccessRequestRow['status'], string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
};

export default function AccessRequestsPanel() {
  const [filter, setFilter] = useState<StatusFilter>('pending');
  const [requests, setRequests] = useState<AccessRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const loadRequests = useCallback(async (targetFilter: StatusFilter) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/access-requests?status=${targetFilter}`, {
        headers: { 'Cache-Control': 'no-cache' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        requests?: AccessRequestRow[];
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudieron cargar las solicitudes.');
        setRequests([]);
        return;
      }
      setRequests(data.requests || []);
    } catch {
      setErrorMsg('Error de red cargando solicitudes.');
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRequests(filter);
  }, [filter, loadRequests]);

  const handleDecision = async (id: string, decision: 'approve' | 'reject') => {
    setActingId(id);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const res = await fetch(`/api/admin/access-requests/${id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        request?: AccessRequestRow;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudo procesar la decisión.');
        return;
      }
      setFeedbackMsg(
        decision === 'approve'
          ? 'Solicitud aprobada e invitación enviada por correo electrónico.'
          : 'Solicitud rechazada correctamente.'
      );
      await loadRequests(filter);
    } catch {
      setErrorMsg('Error de conexión procesando la solicitud.');
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-6 sm:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-black text-slate-900 tracking-tight">
              Solicitudes de acceso
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Aprueba para enviar invitación automática por Supabase Auth con rol y aprobación fijados.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadRequests(filter)}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-all self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {([
            ['pending', 'Pendientes'],
            ['approved', 'Aprobadas'],
            ['rejected', 'Rechazadas'],
            ['all', 'Todas'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                filter === key
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
            {errorMsg}
          </div>
        )}

        {feedbackMsg && (
          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
            {feedbackMsg}
          </div>
        )}

        {loading ? (
          <div className="p-10 bg-white rounded-3xl border border-slate-200 text-center text-xs font-bold uppercase tracking-widest text-slate-400">
            Cargando solicitudes...
          </div>
        ) : requests.length === 0 ? (
          errorMsg ? null : (
            <div className="p-10 bg-white rounded-3xl border border-slate-200 text-center text-sm text-slate-500">
              No hay solicitudes en esta categoría.
            </div>
          )
        ) : (
          <div className="space-y-3">
            {requests.map((req) => (
              <div
                key={req.id}
                className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900 text-sm">{req.full_name}</span>
                    <span className="text-xs font-mono text-slate-500">{req.email}</span>
                    <span className="px-2 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider bg-slate-100 text-slate-700">
                      {req.requested_role === 'teacher' ? 'Profesor' : 'Alumno'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider border ${STATUS_BADGE[req.status]}`}
                    >
                      {STATUS_LABEL[req.status]}
                    </span>
                  </div>
                  {(req.institution || req.notes) && (
                    <p className="text-xs text-slate-600">
                      {req.institution && (
                        <span className="font-semibold text-slate-700">{req.institution}</span>
                      )}
                      {req.institution && req.notes ? ' · ' : ''}
                      {req.notes}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400">
                    Solicitada el {new Date(req.created_at).toLocaleString('es-ES')}
                  </p>
                </div>

                {req.status === 'pending' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={actingId === req.id}
                      onClick={() => void handleDecision(req.id, 'approve')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Aprobar
                    </button>
                    <button
                      type="button"
                      disabled={actingId === req.id}
                      onClick={() => void handleDecision(req.id, 'reject')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold transition-all disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" />
                      Rechazar
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
