'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Plus,
  X,
} from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  addDaysToDateKey,
  buildMonthGrid,
  formatDayHeadingEs,
  formatMonthYearEs,
  formatWeekRangeEs,
  getWeekDays,
  groupEventsByDateKey,
  parseLocalDateKey,
  toDateTimeLocalInputValue,
  toLocalDateKey,
  WEEKDAY_LABELS_ES,
} from '@/lib/calendar/monthGrid';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

interface CalendarWorkspaceProps {
  canManage: boolean;
  heading?: string;
  subheading?: string;
}

const TYPE_META: Record<
  CalendarEventRecord['event_type'],
  { label: string; chipCls: string; dotCls: string; badgeCls: string }
> = {
  exam: {
    label: 'Examen',
    chipCls: 'bg-rose-100 text-rose-900 border-rose-200',
    dotCls: 'bg-rose-500',
    badgeCls: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  deadline: {
    label: 'Entrega',
    chipCls: 'bg-amber-100 text-amber-900 border-amber-200',
    dotCls: 'bg-amber-500',
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  class: {
    label: 'Clase',
    chipCls: 'bg-sky-100 text-sky-900 border-sky-200',
    dotCls: 'bg-sky-500',
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  study: {
    label: 'Estudio',
    chipCls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    dotCls: 'bg-emerald-500',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

export default function CalendarWorkspace({
  canManage,
  heading = 'Calendario',
  subheading = 'Fechas de exámenes, entregas y sesiones sincronizables en formato .ics.',
}: CalendarWorkspaceProps) {
  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => toLocalDateKey(today), [today]);

  const [viewMode, setViewMode] = useState<'month' | 'week' | 'list'>('month');
  const [cursorYear, setCursorYear] = useState(today.getFullYear());
  const [cursorMonth, setCursorMonth] = useState(today.getMonth());
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayKey);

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

  const gridCells = useMemo(
    () => buildMonthGrid(cursorYear, cursorMonth),
    [cursorYear, cursorMonth]
  );

  const weekDays = useMemo(() => getWeekDays(selectedDateKey), [selectedDateKey]);
  const eventsByDate = useMemo(() => groupEventsByDateKey(events), [events]);
  const selectedDayEvents = eventsByDate[selectedDateKey] ?? [];
  const headerRangeLabel =
    viewMode === 'week'
      ? formatWeekRangeEs(weekDays)
      : formatMonthYearEs(cursorYear, cursorMonth);

  const handlePrev = () => {
    if (viewMode === 'week') {
      const nextKey = addDaysToDateKey(selectedDateKey, -7);
      const nextDate = parseLocalDateKey(nextKey);
      setSelectedDateKey(nextKey);
      setCursorYear(nextDate.getFullYear());
      setCursorMonth(nextDate.getMonth());
      return;
    }
    if (cursorMonth === 0) {
      setCursorYear((y) => y - 1);
      setCursorMonth(11);
    } else {
      setCursorMonth((m) => m - 1);
    }
  };

  const handleNext = () => {
    if (viewMode === 'week') {
      const nextKey = addDaysToDateKey(selectedDateKey, 7);
      const nextDate = parseLocalDateKey(nextKey);
      setSelectedDateKey(nextKey);
      setCursorYear(nextDate.getFullYear());
      setCursorMonth(nextDate.getMonth());
      return;
    }
    if (cursorMonth === 11) {
      setCursorYear((y) => y + 1);
      setCursorMonth(0);
    } else {
      setCursorMonth((m) => m + 1);
    }
  };

  const handleGoToday = () => {
    setCursorYear(today.getFullYear());
    setCursorMonth(today.getMonth());
    setSelectedDateKey(todayKey);
  };

  const openCreateModalForDate = (dateKey?: string) => {
    setStartsAt(dateKey ? toDateTimeLocalInputValue(dateKey, 10, 0) : '');
    setIsModalOpen(true);
  };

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
      const createdKey = toLocalDateKey(new Date(startsAt));
      if (createdKey) setSelectedDateKey(createdKey);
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
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full space-y-5 overflow-x-hidden">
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
              onClick={() => openCreateModalForDate(selectedDateKey)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 shadow-2xs"
            >
              <Plus size={14} aria-hidden="true" />
              Añadir Evento
            </button>
          )}
        </div>
      </header>

      {/* Barra de navegación mensual + conmutador Mes / Lista */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3 sm:p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePrev}
            aria-label={viewMode === 'week' ? 'Semana anterior' : 'Mes anterior'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Anterior</span>
          </button>

          <h2 className="text-sm sm:text-base font-black text-slate-900 min-w-[165px] text-center">
            {headerRangeLabel}
          </h2>

          <button
            type="button"
            onClick={handleNext}
            aria-label={viewMode === 'week' ? 'Semana siguiente' : 'Mes siguiente'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <span className="hidden sm:inline">Siguiente</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleGoToday}
            aria-label="Ir al día de hoy"
            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800"
          >
            Hoy
          </button>
        </div>

        <div
          role="group"
          aria-label="Modo de vista del calendario"
          className="inline-flex self-start md:self-auto bg-slate-100 p-1 rounded-xl border border-slate-200"
        >
          <button
            type="button"
            onClick={() => setViewMode('month')}
            aria-pressed={viewMode === 'month'}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
              viewMode === 'month'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <CalendarDays size={13} aria-hidden="true" />
            Mes
          </button>
          <button
            type="button"
            onClick={() => {
              const d = parseLocalDateKey(selectedDateKey);
              setCursorYear(d.getFullYear());
              setCursorMonth(d.getMonth());
              setViewMode('week');
            }}
            aria-pressed={viewMode === 'week'}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
              viewMode === 'week'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            Semana
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            aria-pressed={viewMode === 'list'}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
              viewMode === 'list'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <List size={13} aria-hidden="true" />
            Lista
          </button>
        </div>
      </div>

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
      ) : viewMode === 'month' || viewMode === 'week' ? (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-4 items-start">
          {viewMode === 'month' ? (
            /* Cuadrícula mensual */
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
                      onClick={() => setSelectedDateKey(cell.dateKey)}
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
                            const meta = TYPE_META[evt.event_type] ?? TYPE_META.study;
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
                          const meta = TYPE_META[evt.event_type] ?? TYPE_META.study;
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
          ) : (
            /* Cuadrícula semanal (7 columnas en desktop, lista vertical por días en móvil) */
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
                      onClick={() => setSelectedDateKey(cell.dateKey)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedDateKey(cell.dateKey);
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
                            const meta = TYPE_META[evt.event_type] ?? TYPE_META.study;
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
          )}

          {/* Panel de detalle del día seleccionado */}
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
                  onClick={() => openCreateModalForDate(selectedDateKey)}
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
                  const meta = TYPE_META[event.event_type] ?? TYPE_META.study;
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
                          onClick={() => void handleToggleCancel(event)}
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
            const meta = TYPE_META[event.event_type] ?? TYPE_META.study;
            return (
              <div
                key={event.id}
                onClick={() => setSelectedDateKey(toLocalDateKey(event.starts_at))}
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
                        void handleToggleCancel(event);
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
