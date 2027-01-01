'use client';

import React from 'react';
import { CalendarDays } from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import { toLocalDateKey } from '@/lib/calendar/monthGrid';
import { CALENDAR_TYPE_META } from './calendarMeta';

interface CalendarListViewProps {
  events: CalendarEventRecord[];
  canManage: boolean;
  onSelectDate: (dateKey: string) => void;
  onToggleCancel: (event: CalendarEventRecord) => void;
}

export function CalendarListView({
  events,
  canManage,
  onSelectDate,
  onToggleCancel,
}: CalendarListViewProps) {
  if (events.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
        <CalendarDays size={28} className="mx-auto text-slate-300" aria-hidden="true" />
        <h2 className="text-sm font-bold text-slate-800">Sin eventos programados</h2>
        <p className="text-xs text-slate-500">
          {canManage
            ? 'Añade el primer examen, entrega o clase desde "Añadir Evento".'
            : 'Cuando tu centro publique fechas aparecerán aquí.'}
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 overflow-hidden">
      {events.map((event) => {
        const meta = CALENDAR_TYPE_META[event.event_type] ?? CALENDAR_TYPE_META.study;
        return (
          <div
            key={event.id}
            onClick={() => onSelectDate(toLocalDateKey(event.starts_at))}
            className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer hover:bg-slate-50"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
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
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCancel(event);
                  }}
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
  );
}
