'use client';

import React, { useEffect, useState } from 'react';
import { CalendarDays, Download, Plus, X, AlertCircle } from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

interface CalendarWorkspaceProps {
  canManage: boolean;
  heading?: string;
  subheading?: string;
}

const TYPE_BADGE: Record<CalendarEventRecord['event_type'], { label: string; cls: string }> = {
  exam: { label: 'Examen', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  deadline: { label: 'Entrega', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  class: { label: 'Clase', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  study: { label: 'Estudio', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
};

export default function CalendarWorkspace({
  canManage,
  heading = 'Calendario',
  subheading = 'Fechas de exámenes, entregas y sesiones sincronizables en formato .ics.',
}: CalendarWorkspaceProps) {
  const [events, setEvents] = useState<CalendarEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventType, setEventType] = useState<CalendarEventRecord['event_type']>('exam');
  const [startsAt, setStartsAt] = useState('');
  const [saving, setSaving] = useState(false);

  const loadEvents = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/calendar/events', { cache: 'no-store' });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setError(formatApiErrorForDisplay(parsed));
        return;
      }
      const data = await response.json();
      setEvents(Array.isArray(data.events) ? data.events : []);
    } catch {
      setError('No se pudo cargar el calendario en este momento.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvents();
  }, []);

  const handleExportIcs = () => {
    window.location.assign('/api/calendar/export.ics');
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !startsAt || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch('/api/calendar/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          event_type: eventType,
          starts_at: new Date(startsAt).toISOString(),
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setError(formatApiErrorForDisplay(parsed));
        return;
      }
      setTitle('');
      setDescription('');
      setStartsAt('');
      setIsModalOpen(false);
      await loadEvents();
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCancel = async (event: CalendarEventRecord) => {
    const response = await fetch('/api/calendar/events', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: event.id, is_cancelled: !event.is_cancelled }),
    });
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setError(formatApiErrorForDisplay(parsed));
      return;
    }
    await loadEvents();
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto w-full space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            {heading}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">{subheading}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportIcs}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-800 hover:bg-slate-50 shadow-2xs"
          >
            <Download size={14} aria-hidden="true" />
            Exportar ICS
          </button>

          {canManage && (
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 shadow-2xs"
            >
              <Plus size={14} aria-hidden="true" />
              Añadir Evento
            </button>
          )}
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl px-4 py-3 flex items-center gap-2 text-xs font-medium"
        >
          <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
          Cargando eventos...
        </div>
      ) : events.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
          <CalendarDays size={28} className="mx-auto text-slate-300" aria-hidden="true" />
          <h2 className="text-sm font-bold text-slate-800">Sin eventos programados</h2>
          <p className="text-xs text-slate-500">
            {canManage
              ? 'Añade el primer examen, entrega o clase desde "Añadir Evento".'
              : 'Cuando tu centro publique fechas aparecerán aquí.'}
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden">
          {events.map((event) => {
            const meta = TYPE_BADGE[event.event_type] ?? TYPE_BADGE.study;
            return (
              <div
                key={event.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.cls}`}
                    >
                      {meta.label}
                    </span>
                    {event.is_cancelled && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">
                        Cancelado
                      </span>
                    )}
                    <h3
                      className={`text-sm font-bold break-words ${
                        event.is_cancelled ? 'line-through text-slate-400' : 'text-slate-900'
                      }`}
                    >
                      {event.title}
                    </h3>
                  </div>
                  {event.description && (
                    <p className="text-xs text-slate-500 break-words">{event.description}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <span className="text-xs font-semibold text-slate-700">
                    {new Date(event.starts_at).toLocaleString('es-ES', {
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => void handleToggleCancel(event)}
                      className="px-3 py-1 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                    >
                      {event.is_cancelled ? 'Reactivar' : 'Cancelar'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateEvent}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-black text-slate-900">Añadir evento</h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Cerrar modal"
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Título del evento"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                placeholder="Descripción opcional"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={eventType}
                onChange={(e) =>
                  setEventType(e.target.value as CalendarEventRecord['event_type'])
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="exam">Examen</option>
                <option value="deadline">Entrega</option>
                <option value="class">Clase</option>
                <option value="study">Estudio</option>
              </select>
              <input
                type="datetime-local"
                required
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
              >
                {saving ? 'Guardando...' : 'Guardar evento'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
