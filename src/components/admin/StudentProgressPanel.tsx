'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Search,
  Users,
  CheckCircle2,
  Clock,
  MinusCircle,
} from 'lucide-react';
import type {
  StudentProgressStatus,
  StudentProgressSummary,
} from '@/app/api/admin/students/progress/route';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

const STATUS_META: Record<
  StudentProgressStatus,
  { label: string; badgeClass: string }
> = {
  on_track: {
    label: 'Al día',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  in_progress: {
    label: 'En progreso',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  inactive: {
    label: 'Sin actividad',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
  },
};

function formatDate(iso: string | null): string {
  if (!iso) return 'Sin registros';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Sin registros';
  return parsed.toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function StudentProgressPanel() {
  const [students, setStudents] = useState<StudentProgressSummary[]>([]);
  const [totalUnits, setTotalUnits] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | StudentProgressStatus>('all');
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);

  const loadProgress = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/admin/students/progress', {
        cache: 'no-store',
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setError(formatApiErrorForDisplay(parsed));
        return;
      }
      const data = await response.json();
      setStudents(Array.isArray(data.students) ? data.students : []);
      setTotalUnits(typeof data.total_units === 'number' ? data.total_units : 0);
    } catch {
      setError('No se pudo conectar con el servidor para cargar el avance.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProgress();
  }, []);

  const filteredStudents = useMemo(() => {
    const query = search.trim().toLowerCase();
    return students.filter((student) => {
      if (statusFilter !== 'all' && student.status !== statusFilter) return false;
      if (!query) return true;
      return (
        student.full_name.toLowerCase().includes(query) ||
        student.email.toLowerCase().includes(query)
      );
    });
  }, [search, statusFilter, students]);

  const counts = useMemo(() => {
    let onTrack = 0;
    let inProgress = 0;
    let inactive = 0;
    for (const s of students) {
      if (s.status === 'on_track') onTrack += 1;
      else if (s.status === 'in_progress') inProgress += 1;
      else inactive += 1;
    }
    return { total: students.length, onTrack, inProgress, inactive };
  }, [students]);

  return (
    <div className="p-4 sm:p-6 md:p-8 max-w-6xl mx-auto w-full space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Avance de alumnos
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Resumen agregado de unidades completadas y última actividad en tu centro.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadProgress()}
          disabled={loading}
          className="self-start sm:self-auto px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60 transition-colors"
        >
          Actualizar
        </button>
      </header>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs font-bold">
            <span>Alumnos</span>
            <Users size={15} aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2">{counts.total}</div>
        </div>
        <div className="bg-white border border-emerald-100 rounded-2xl p-4">
          <div className="flex items-center justify-between text-emerald-700 text-xs font-bold">
            <span>Al día</span>
            <CheckCircle2 size={15} aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-emerald-800 mt-2">{counts.onTrack}</div>
        </div>
        <div className="bg-white border border-sky-100 rounded-2xl p-4">
          <div className="flex items-center justify-between text-sky-700 text-xs font-bold">
            <span>En progreso</span>
            <Clock size={15} aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-sky-800 mt-2">{counts.inProgress}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-500 text-xs font-bold">
            <span>Sin actividad</span>
            <MinusCircle size={15} aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-slate-700 mt-2">{counts.inactive}</div>
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3 sm:p-4 flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
        <div className="relative flex-1 min-w-0">
          <Search
            size={15}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nombre o email..."
            aria-label="Buscar alumno por nombre o email"
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-medical-green-500"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'all', label: 'Todos' },
              { id: 'on_track', label: 'Al día' },
              { id: 'in_progress', label: 'En progreso' },
              { id: 'inactive', label: 'Sin actividad' },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setStatusFilter(chip.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                statusFilter === chip.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-4 flex items-center justify-between gap-3 text-xs sm:text-sm"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadProgress()}
            className="px-3 py-1.5 rounded-lg bg-rose-700 text-white font-bold text-xs shrink-0"
          >
            Reintentar
          </button>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
          Cargando avance...
        </div>
      ) : error ? null : filteredStudents.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
          <Users size={28} className="mx-auto text-slate-300" aria-hidden="true" />
          <h2 className="text-sm font-bold text-slate-800">No hay alumnos para mostrar</h2>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {students.length === 0
              ? 'Todavía no hay alumnos registrados en este centro.'
              : 'Prueba a limpiar el filtro de búsqueda o el estado seleccionado.'}
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="divide-y divide-slate-100">
            {filteredStudents.map((student) => {
              const meta = STATUS_META[student.status];
              const isExpanded = expandedUserId === student.user_id;

              return (
                <div key={student.user_id} className="p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-slate-900 break-words">
                          {student.full_name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 break-all mt-0.5">{student.email}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 sm:gap-5 shrink-0">
                      <div className="text-left sm:text-right">
                        <div className="text-sm font-black text-slate-900">
                          {student.progress_percent}%{' '}
                          <span className="text-xs font-semibold text-slate-500">
                            ({student.completed_units}/{totalUnits})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Última actividad: {formatDate(student.last_completed_at)}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedUserId(isExpanded ? null : student.user_id)
                        }
                        aria-expanded={isExpanded}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors"
                      >
                        <span>Detalle</span>
                        {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                    </div>
                  </div>

                  {/* Barra de progreso */}
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-medical-green-500 transition-all duration-300"
                      style={{ width: `${student.progress_percent}%` }}
                    />
                  </div>

                  {isExpanded && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 space-y-2">
                      <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-500">
                        Unidades completadas
                      </h3>
                      {student.completed_items.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Este alumno aún no ha completado ninguna unidad.
                        </p>
                      ) : (
                        <ul className="divide-y divide-slate-200/60">
                          {student.completed_items.map((item) => (
                            <li
                              key={`${student.user_id}-${item.unidad}`}
                              className="py-1.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-medium text-slate-800 min-w-0 break-words">
                                {item.title}
                              </span>
                              <span className="text-slate-500 shrink-0">
                                {formatDate(item.completed_at)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
