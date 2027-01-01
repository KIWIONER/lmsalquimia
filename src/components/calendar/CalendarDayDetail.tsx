'use client';

import React from 'react';
import { Plus } from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import { formatDayHeadingEs } from '@/lib/calendar/monthGrid';
import { CALENDAR_TYPE_META } from './calendarMeta';

interface CalendarDayDetailProps {
  selectedDateKey: string;
  selectedDayEvents: CalendarEventRecord[];
  canManage: boolean;
  onAddEventForDate: (dateKey: string) => void;
  onToggleCancel: (event: CalendarEventRecord) => void;
}

export function CalendarDayDetail({
  selectedDateKey,
  selectedDayEvents,
  canManage,
  onAddEventForDate,
  onToggleCancel,
}: CalendarDayDetailProps) {
  return (
    <aside
      aria-label="Detalle del día seleccionado"
      className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
            Día seleccionado
          </p>
          <h3 className="text-sm font-black text-slate-900 mt-0.5 break-words">
            {formatDayHeadingEs(selectedDateKey)}
          </h3>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => onAddEventForDate(selectedDateKey)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800 shrink-0"
          >
            <Plus size={12} aria-hidden="true" />
            Evento este día
          </button>
        )}
      </div>

      {selectedDayEvents.length === 0 ? (
        <p className="text-xs text-slate-500 py-4 text-center border border-dashed border-slate-200 rounded-xl">
          No hay eventos programados para esta fecha.
        </p>
      ) : (
        <div className="space-y-3">
          {selectedDayEvents.map((event) => {
            const meta = CALENDAR_TYPE_META[event.event_type] ?? CALENDAR_TYPE_META.study;
            return (
              <article
                key={event.id}
                className="rounded-xl border border-slate-200 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${meta.badgeCls}`}
                  >
                    {meta.label}
                  </span>
                  {event.is_cancelled && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">
                      Cancelado
                    </span>
                  )}
                </div>
                <h4
                  className={`text-sm font-bold break-words ${
                    event.is_cancelled ? 'line-through text-slate-400' : 'text-slate-900'
                  }`}
                >
                  {event.title}
                </h4>
                <p className="text-[11px] font-semibold text-slate-500">
                  {new Date(event.starts_at).toLocaleTimeString('es-ES', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
                {event.description && (
                  <p className="text-xs text-slate-600 break-words">{event.description}</p>
                )}
                {canManage && (
                  <button
                    type="button"
                    onClick={() => onToggleCancel(event)}
                    className="px-3 py-1 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                  >
                    {event.is_cancelled ? 'Reactivar' : 'Cancelar'}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}
    </aside>
  );
}
