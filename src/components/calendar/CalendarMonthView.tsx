'use client';

import React from 'react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  formatDayHeadingEs,
  WEEKDAY_LABELS_ES,
  type MonthGridCell,
} from '@/lib/calendar/monthGrid';
import { CALENDAR_TYPE_META } from './calendarMeta';

interface CalendarMonthViewProps {
  gridCells: MonthGridCell[];
  eventsByDate: Record<string, CalendarEventRecord[]>;
  todayKey: string;
  selectedDateKey: string;
  onSelectDate: (dateKey: string) => void;
}

export function CalendarMonthView({
  gridCells,
  eventsByDate,
  todayKey,
  selectedDateKey,
  onSelectDate,
}: CalendarMonthViewProps) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
      <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
        {WEEKDAY_LABELS_ES.map((label) => (
          <div
            key={label}
            className="py-2 text-center text-[10px] sm:text-xs font-black uppercase tracking-wider text-slate-500"
          >
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
        {gridCells.map((cell) => {
          const dayEvents = eventsByDate[cell.dateKey] ?? [];
          const isToday = cell.dateKey === todayKey;
          const isSelected = cell.dateKey === selectedDateKey;
          const overflowCount = Math.max(0, dayEvents.length - 3);

          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => onSelectDate(cell.dateKey)}
              aria-label={`${formatDayHeadingEs(cell.dateKey)}, ${dayEvents.length} evento(s)`}
              aria-pressed={isSelected}
              className={`min-h-[56px] sm:min-h-[96px] lg:min-h-[112px] p-1 sm:p-2 text-left flex flex-col gap-1 transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-medical-green-500 ${
                isSelected
                  ? 'bg-emerald-50/70'
                  : cell.isCurrentMonth
                    ? 'bg-white hover:bg-slate-50'
                    : 'bg-slate-50/60 text-slate-400 hover:bg-slate-100/70'
              }`}
            >
              <div className="flex items-center justify-between w-full">
                <span
                  className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-bold ${
                    isToday
                      ? 'bg-medical-green-600 text-white'
                      : cell.isCurrentMonth
                        ? 'text-slate-800'
                        : 'text-slate-400'
                  }`}
                >
                  {cell.dayNumber}
                </span>
                {dayEvents.length > 0 && (
                  <span className="sm:hidden text-[10px] font-bold text-slate-500">
                    {dayEvents.length}
                  </span>
                )}
              </div>

              {dayEvents.length > 0 && (
                <div className="flex flex-wrap gap-1 sm:hidden">
                  {dayEvents.slice(0, 4).map((evt) => {
                    const meta = CALENDAR_TYPE_META[evt.event_type] ?? CALENDAR_TYPE_META.study;
                    return (
                      <span
                        key={evt.id}
                        className={`w-1.5 h-1.5 rounded-full ${
                          evt.is_cancelled ? 'bg-slate-300' : meta.dotCls
                        }`}
                      />
                    );
                  })}
                </div>
              )}

              <div className="hidden sm:flex flex-col gap-1 w-full min-w-0">
                {dayEvents.slice(0, 3).map((evt) => {
                  const meta = CALENDAR_TYPE_META[evt.event_type] ?? CALENDAR_TYPE_META.study;
                  return (
                    <span
                      key={evt.id}
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold truncate w-full ${
                        evt.is_cancelled
                          ? 'bg-slate-100 text-slate-400 border-slate-200 line-through'
                          : meta.chipCls
                      }`}
                    >
                      {evt.title}
                    </span>
                  );
                })}
                {overflowCount > 0 && (
                  <span className="text-[10px] font-bold text-slate-500 px-1">
                    +{overflowCount} más
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
