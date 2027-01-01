'use client';

import React from 'react';
import { X } from 'lucide-react';
import type { GradePassFail, TaskDTO } from '@/lib/domain/tasks';

interface KanbanGradeModalProps {
  task: TaskDTO;
  gradeDecision: 'graded' | 'needs_revision';
  gradeNumeric: number;
  gradePassFail: GradePassFail;
  teacherFeedback: string;
  grading: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onDecisionChange: (val: 'graded' | 'needs_revision') => void;
  onNumericChange: (val: number) => void;
  onPassFailChange: (val: GradePassFail) => void;
  onFeedbackChange: (val: string) => void;
}

export function KanbanGradeModal({
  task,
  gradeDecision,
  gradeNumeric,
  gradePassFail,
  teacherFeedback,
  grading,
  onClose,
  onSubmit,
  onDecisionChange,
  onNumericChange,
  onPassFailChange,
  onFeedbackChange,
}: KanbanGradeModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-slate-900">Corregir entrega</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            className="p-1 rounded-lg hover:bg-slate-100"
          >
            <X size={16} />
          </button>
        </div>
        <p className="text-xs font-semibold text-slate-600">{task.title}</p>
        <div className="space-y-3">
          <select
            value={gradeDecision}
            onChange={(e) => onDecisionChange(e.target.value as 'graded' | 'needs_revision')}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
          >
            <option value="graded">Corregida</option>
            <option value="needs_revision">Necesita revisión</option>
          </select>

          {task.grading_mode === 'numeric_10' ? (
            <input
              type="number"
              min={1}
              max={10}
              value={gradeNumeric}
              onChange={(e) => onNumericChange(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          ) : (
            <select
              value={gradePassFail}
              onChange={(e) => onPassFailChange(e.target.value as GradePassFail)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
            >
              <option value="passed">Aprobado</option>
              <option value="failed">Suspenso</option>
            </select>
          )}

          <textarea
            value={teacherFeedback}
            onChange={(e) => onFeedbackChange(e.target.value)}
            rows={3}
            placeholder="Comentarios y feedback para el alumno..."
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
            disabled={grading}
            className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold disabled:opacity-60"
          >
            {grading ? 'Guardando...' : 'Guardar corrección'}
          </button>
        </div>
      </form>
    </div>
  );
}
