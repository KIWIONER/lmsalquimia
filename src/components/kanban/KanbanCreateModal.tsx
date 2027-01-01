'use client';

import React from 'react';
import { X } from 'lucide-react';
import type {
  AssignableSubjectOption,
  TaskAudience,
  TaskGradingMode,
} from '@/lib/domain/tasks';
import type { StudentOption } from './kanbanTypes';

interface KanbanCreateModalProps {
  isStaff: boolean;
  title: string;
  description: string;
  subjectSlug: string;
  audience: TaskAudience;
  assignedTo: string;
  dueDate: string;
  gradingMode: TaskGradingMode;
  assignableSubjects: AssignableSubjectOption[];
  tenantStudents: StudentOption[];
  loadingAssignable: boolean;
  creating: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onTitleChange: (val: string) => void;
  onDescriptionChange: (val: string) => void;
  onSubjectSlugChange: (val: string) => void;
  onAudienceChange: (val: TaskAudience) => void;
  onAssignedToChange: (val: string) => void;
  onDueDateChange: (val: string) => void;
  onGradingModeChange: (val: TaskGradingMode) => void;
  onPendingFilesChange: (files: File[]) => void;
}

export function KanbanCreateModal({
  isStaff,
  title,
  description,
  subjectSlug,
  audience,
  assignedTo,
  dueDate,
  gradingMode,
  assignableSubjects,
  tenantStudents,
  loadingAssignable,
  creating,
  onClose,
  onSubmit,
  onTitleChange,
  onDescriptionChange,
  onSubjectSlugChange,
  onAudienceChange,
  onAssignedToChange,
  onDueDateChange,
  onGradingModeChange,
  onPendingFilesChange,
}: KanbanCreateModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-slate-900">
            {isStaff ? 'Crear tarea docente' : 'Nueva tarea propia'}
          </h2>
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
            placeholder="Título de la tarea"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <textarea
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            rows={3}
            placeholder="Instrucciones o notas..."
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {isStaff ? (
              loadingAssignable ? (
                <div className="px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-500">
                  Cargando asignaturas...
                </div>
              ) : assignableSubjects.length === 0 ? (
                <div className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900">
                  No tienes asignaturas asignadas como editor. Solicita al administrador la
                  propiedad de una asignatura para crear tareas docentes.
                </div>
              ) : assignableSubjects.length === 1 ? (
                <input
                  type="text"
                  readOnly
                  value={assignableSubjects[0].nombre}
                  aria-label="Asignatura asignada"
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm font-medium text-slate-700"
                />
              ) : (
                <select
                  required
                  value={subjectSlug}
                  onChange={(e) => onSubjectSlugChange(e.target.value)}
                  aria-label="Asignatura"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="">Selecciona asignatura...</option>
                  {assignableSubjects.map((s) => (
                    <option key={s.id} value={s.slug}>
                      {s.nombre}
                    </option>
                  ))}
                </select>
              )
            ) : (
              <input
                type="text"
                value={subjectSlug}
                onChange={(e) => onSubjectSlugChange(e.target.value)}
                placeholder="Asignatura (opcional)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            )}
            <input
              type="date"
              value={dueDate}
              onChange={(e) => onDueDateChange(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          {isStaff && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={audience}
                  onChange={(e) => onAudienceChange(e.target.value as TaskAudience)}
                  aria-label="Destinatarios"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all_subject_students">Todos los alumnos de la asignatura</option>
                  <option value="specific_student">Alumno específico</option>
                </select>
                <select
                  value={gradingMode}
                  onChange={(e) => onGradingModeChange(e.target.value as TaskGradingMode)}
                  aria-label="Modo de calificación"
                  className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="numeric_10">Nota numérica (1–10)</option>
                  <option value="pass_fail">Aprobado / Suspenso</option>
                </select>
              </div>

              {audience === 'specific_student' && (
                <select
                  required
                  value={assignedTo}
                  onChange={(e) => onAssignedToChange(e.target.value)}
                  aria-label="Alumno específico"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="">Selecciona un alumno...</option>
                  {tenantStudents.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.full_name} ({st.email})
                    </option>
                  ))}
                </select>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="task-attachments-input"
                  className="block text-xs font-bold text-slate-700"
                >
                  Adjuntos (PDF, DOCX, PNG, JPG · máx. 10 MB)
                </label>
                <input
                  id="task-attachments-input"
                  type="file"
                  multiple
                  accept=".pdf,.docx,.png,.jpg,.jpeg,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg"
                  onChange={(e) =>
                    onPendingFilesChange(e.target.files ? Array.from(e.target.files) : [])
                  }
                  className="w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200"
                />
              </div>
            </>
          )}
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
            disabled={creating || (isStaff && (assignableSubjects.length === 0 || !subjectSlug))}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
          >
            {creating ? 'Guardando...' : 'Crear tarea'}
          </button>
        </div>
      </form>
    </div>
  );
}
