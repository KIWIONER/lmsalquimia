'use client';

import React from 'react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  formatDayHeadingEs,
  WEEKDAY_LABELS_ES,
  type MonthGridCell,
} from '@/lib/calendar/monthGrid';
import { CALENDAR_TYPE_META } from './calendarMeta';

interface CalendarWeekViewProps {
  weekDays: MonthGridCell[];
  eventsByDate: Record<string, CalendarEventRecord[]>;
  todayKey: string;
  selectedDateKey: string;
  onSelectDate: (dateKey: string) => void;
}

export function CalendarWeekView({
  weekDays,
  eventsByDate,
  todayKey,
  selectedDateKey,
  onSelectDate,
}: CalendarWeekViewProps) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
      <div className="grid grid-cols-1 md:grid-cols-7 divide-y md:divide-y-0 md:divide-x divide-slate-100">
        {weekDays.map((cell, idx) => {
          const dayEvents = eventsByDate[cell.dateKey] ?? [];
          const isToday = cell.dateKey === todayKey;
          const isSelected = cell.dateKey === selectedDateKey;
          const weekdayLabel = WEEKDAY_LABELS_ES[idx] ?? '';

          return (
            <div
              key={cell.dateKey}
              role="button"
              tabIndex={0}
              onClick={() => onSelectDate(cell.dateKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectDate(cell.dateKey);
                }
              }}
              aria-label={`${formatDayHeadingEs(cell.dateKey)}, ${dayEvents.length} evento(s)`}
              aria-pressed={isSelected}
              className={`p-3 md:p-2 md:min-h-[260px] flex flex-col gap-2 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-medical-green-500 ${
                isSelected ? 'bg-emerald-50/70' : 'bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex md:flex-col items-center md:items-start justify-between gap-1 border-b border-slate-100 pb-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                  {weekdayLabel}
                </span>
                <span
                  className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold ${
                    isToday ? 'bg-medical-green-600 text-white' : 'text-slate-900'
                  }`}
                >
                  {cell.dayNumber}
                </span>
              </div>

              {dayEvents.length === 0 ? (
                <p className="text-[11px] text-slate-400">Sin eventos</p>
              ) : (
                <div className="flex flex-col gap-1.5 min-w-0">
                  {dayEvents.map((evt) => {
                    const meta = CALENDAR_TYPE_META[evt.event_type] ?? CALENDAR_TYPE_META.study;
                    const timeLabel = new Date(evt.starts_at).toLocaleTimeString('es-ES', {
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    return (
                      <div
                        key={evt.id}
                        className={`rounded-lg border px-2 py-1.5 text-[11px] space-y-0.5 ${
                          evt.is_cancelled
                            ? 'bg-slate-100 text-slate-400 border-slate-200 line-through'
                            : meta.chipCls
                        }`}
                      >
                        <div className="font-bold text-[10px] opacity-80">
                          {timeLabel}
                          {evt.is_cancelled ? ' · Cancelado' : ''}
                        </div>
                        <div className="font-semibold break-words leading-tight">
                          {evt.title}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
