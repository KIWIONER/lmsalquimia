'use client';

import React from 'react';
import { X } from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';

interface CalendarEventModalProps {
  title: string;
  description: string;
  eventType: CalendarEventRecord['event_type'];
  startsAt: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onTitleChange: (val: string) => void;
  onDescriptionChange: (val: string) => void;
  onEventTypeChange: (val: CalendarEventRecord['event_type']) => void;
  onStartsAtChange: (val: string) => void;
}

export function CalendarEventModal({
  title,
  description,
  eventType,
  startsAt,
  saving,
  onClose,
  onSubmit,
  onTitleChange,
  onDescriptionChange,
  onEventTypeChange,
  onStartsAtChange,
}: CalendarEventModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-slate-900">Añadir evento</h2>
          <button
            type="button"
            onClick={onClose}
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
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="Título del evento"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <textarea
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            rows={2}
            placeholder="Descripción opcional"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <select
            value={eventType}
            onChange={(e) =>
              onEventTypeChange(e.target.value as CalendarEventRecord['event_type'])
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
            onChange={(e) => onStartsAtChange(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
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
  );
}
