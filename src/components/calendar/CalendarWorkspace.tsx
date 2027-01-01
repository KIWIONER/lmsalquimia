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
} from 'lucide-react';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  addDaysToDateKey,
  buildMonthGrid,
  formatMonthYearEs,
  formatWeekRangeEs,
  getWeekDays,
  groupEventsByDateKey,
  parseLocalDateKey,
  toDateTimeLocalInputValue,
  toLocalDateKey,
} from '@/lib/calendar/monthGrid';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';
import { CalendarDayDetail } from './CalendarDayDetail';
import { CalendarEventModal } from './CalendarEventModal';
import { CalendarListView } from './CalendarListView';
import { CalendarMonthView } from './CalendarMonthView';
import { CalendarWeekView } from './CalendarWeekView';

interface CalendarWorkspaceProps {
  canManage: boolean;
  heading?: string;
  subheading?: string;
}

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
            <CalendarMonthView
              gridCells={gridCells}
              eventsByDate={eventsByDate}
              todayKey={todayKey}
              selectedDateKey={selectedDateKey}
              onSelectDate={setSelectedDateKey}
            />
          ) : (
            <CalendarWeekView
              weekDays={weekDays}
              eventsByDate={eventsByDate}
              todayKey={todayKey}
              selectedDateKey={selectedDateKey}
              onSelectDate={setSelectedDateKey}
            />
          )}

          <CalendarDayDetail
            selectedDateKey={selectedDateKey}
            selectedDayEvents={selectedDayEvents}
            canManage={canManage}
            onAddEventForDate={openCreateModalForDate}
            onToggleCancel={(event) => void handleToggleCancel(event)}
          />
        </div>
      ) : (
        <CalendarListView
          events={events}
          canManage={canManage}
          onSelectDate={setSelectedDateKey}
          onToggleCancel={(event) => void handleToggleCancel(event)}
        />
      )}

      {isModalOpen && (
        <CalendarEventModal
          title={title}
          description={description}
          eventType={eventType}
          startsAt={startsAt}
          saving={saving}
          onClose={() => setIsModalOpen(false)}
          onSubmit={handleCreateEvent}
          onTitleChange={setTitle}
          onDescriptionChange={setDescription}
          onEventTypeChange={setEventType}
          onStartsAtChange={setStartsAt}
        />
      )}
    </div>
  );
}
