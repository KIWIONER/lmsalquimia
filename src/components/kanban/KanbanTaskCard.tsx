'use client';

import React from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  MessageSquare,
  Paperclip,
  Send,
} from 'lucide-react';
import {
  formatGradeLabel,
  type TaskAttachmentDTO,
  type TaskDTO,
} from '@/lib/domain/tasks';

interface KanbanTaskCardProps {
  task: TaskDTO;
  userId: string;
  isStaff: boolean;
  onDownloadAttachment: (taskId: string, attachment: TaskAttachmentDTO) => void;
  onMoveStatus: (taskId: string, nextStatus: 'pending' | 'in_progress') => void;
  onOpenSubmit: (task: TaskDTO) => void;
  onOpenGrade: (task: TaskDTO) => void;
}

export function KanbanTaskCard({
  task,
  userId,
  isStaff,
  onDownloadAttachment,
  onMoveStatus,
  onOpenSubmit,
  onOpenGrade,
}: KanbanTaskCardProps) {
  const submission =
    task.submissions?.find((s) => s.student_id === userId) ??
    task.submissions?.[0] ??
    null;
  const gradeLabel = formatGradeLabel(task.grading_mode, submission);
  const needsRevision = task.status === 'needs_revision';

  return (
    <article className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            task.origin === 'teacher'
              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
              : 'bg-slate-50 text-slate-600 border-slate-200'
          }`}
        >
          {task.origin === 'teacher' ? 'Profesor' : 'Propia'}
        </span>
        {needsRevision && (
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
            Revisar
          </span>
        )}
      </div>

      <h3 className="text-sm font-bold text-slate-900 leading-snug break-words">
        {task.title}
      </h3>
      {task.description && (
        <p className="text-xs text-slate-600 break-words">{task.description}</p>
      )}
      {task.due_at && (
        <p className="text-[11px] font-medium text-slate-400">
          Entrega:{' '}
          {new Date(task.due_at).toLocaleDateString('es-ES', {
            day: '2-digit',
            month: 'short',
          })}
        </p>
      )}

      {Array.isArray(task.attachments) && task.attachments.length > 0 && (
        <div className="space-y-1 pt-0.5">
          {task.attachments.map((att) => (
            <button
              key={att.key}
              type="button"
              onClick={() => onDownloadAttachment(task.id, att)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700 text-left"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Paperclip size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                <span className="truncate">{att.filename}</span>
              </span>
              <Download size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      {/* Tarjeta de feedback docente */}
      {(gradeLabel || submission?.teacher_feedback) && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 space-y-1 text-xs">
          <div className="flex items-center justify-between gap-2 font-bold text-emerald-900">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 size={13} aria-hidden="true" />
              Corrección
            </span>
            {gradeLabel && <span>{gradeLabel}</span>}
          </div>
          {submission?.teacher_feedback && (
            <p className="text-emerald-800 flex items-start gap-1">
              <MessageSquare size={12} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>{submission.teacher_feedback}</span>
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 pt-1">
        {task.status === 'pending' && (
          <button
            type="button"
            onClick={() => onMoveStatus(task.id, 'in_progress')}
            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold"
          >
            Empezar
          </button>
        )}
        {task.status === 'in_progress' && (
          <button
            type="button"
            onClick={() => onMoveStatus(task.id, 'pending')}
            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold"
          >
            Volver
          </button>
        )}
        {!isStaff &&
          (task.status === 'pending' ||
            task.status === 'in_progress' ||
            needsRevision) && (
            <button
              type="button"
              onClick={() => onOpenSubmit(task)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800"
            >
              <Send size={11} aria-hidden="true" />
              Entregar
            </button>
          )}
        {isStaff && task.submissions && task.submissions.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenGrade(task)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700"
          >
            <ClipboardCheck size={12} aria-hidden="true" />
            Corregir
          </button>
        )}
      </div>
    </article>
  );
}
