'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Plus, X } from 'lucide-react';
import type {
  AssignableSubjectOption,
  GradePassFail,
  TaskAttachmentDTO,
  TaskAudience,
  TaskDTO,
  TaskGradingMode,
} from '@/lib/domain/tasks';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';
import { KanbanCreateModal } from './KanbanCreateModal';
import { KanbanGradeModal } from './KanbanGradeModal';
import { KanbanSubmitModal } from './KanbanSubmitModal';
import { KanbanTaskCard } from './KanbanTaskCard';
import { KANBAN_COLUMNS, type StudentOption } from './kanbanTypes';

interface KanbanBoardProps {
  userRole: 'student' | 'teacher' | 'admin';
  userId: string;
}

export default function KanbanBoard({ userRole, userId }: KanbanBoardProps) {
  const isStaff = userRole === 'teacher' || userRole === 'admin';
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Crear tarea
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [subjectSlug, setSubjectSlug] = useState('');
  const [audience, setAudience] = useState<TaskAudience>('all_subject_students');
  const [assignedTo, setAssignedTo] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [gradingMode, setGradingMode] = useState<TaskGradingMode>('numeric_10');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [assignableSubjects, setAssignableSubjects] = useState<AssignableSubjectOption[]>([]);
  const [tenantStudents, setTenantStudents] = useState<StudentOption[]>([]);
  const [loadingAssignable, setLoadingAssignable] = useState(false);
  const [creating, setCreating] = useState(false);

  // Entregar tarea (alumno)
  const [submitTask, setSubmitTask] = useState<TaskDTO | null>(null);
  const [submissionText, setSubmissionText] = useState('');
  const [submissionUrl, setSubmissionUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Corregir tarea (docente)
  const [gradeTask, setGradeTask] = useState<TaskDTO | null>(null);
  const [gradeNumeric, setGradeNumeric] = useState<number>(8);
  const [gradePassFail, setGradePassFail] = useState<GradePassFail>('passed');
  const [teacherFeedback, setTeacherFeedback] = useState('');
  const [gradeDecision, setGradeDecision] = useState<'graded' | 'needs_revision'>('graded');
  const [grading, setGrading] = useState(false);

  const loadTasks = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/tasks', { cache: 'no-store' });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setError(formatApiErrorForDisplay(parsed));
        return;
      }
      const data = await response.json();
      setTasks(Array.isArray(data.tasks) ? data.tasks : []);
    } catch {
      setError('No se pudieron cargar las tareas en este momento.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTasks();
  }, []);

  useEffect(() => {
    if (!isStaff) return;
    let cancelled = false;
    setLoadingAssignable(true);
    fetch('/api/tasks/assignable-subjects', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const subjects: AssignableSubjectOption[] = Array.isArray(data.subjects)
          ? data.subjects
          : [];
        const students: StudentOption[] = Array.isArray(data.students) ? data.students : [];
        setAssignableSubjects(subjects);
        setTenantStudents(students);
        if (subjects.length === 1) {
          setSubjectSlug(subjects[0].slug);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingAssignable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isStaff]);

  const grouped = useMemo(() => {
    const map: Record<string, TaskDTO[]> = {
      pending: [],
      in_progress: [],
      submitted: [],
      graded: [],
    };
    for (const task of tasks) {
      if (task.status === 'needs_revision') {
        map.pending.push(task);
      } else if (map[task.status]) {
        map[task.status].push(task);
      } else {
        map.pending.push(task);
      }
    }
    return map;
  }, [tasks]);

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || creating) return;
    if (isStaff && (assignableSubjects.length === 0 || !subjectSlug)) {
      setNotice('Debes tener al menos una asignatura como editor para crear una tarea docente.');
      return;
    }
    if (isStaff && audience === 'specific_student' && !assignedTo) {
      setNotice('Selecciona un alumno destinatario.');
      return;
    }
    setCreating(true);
    setNotice(null);
    try {
      const response = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          subject_slug: subjectSlug.trim() || null,
          audience: isStaff ? audience : 'specific_student',
          assigned_to: isStaff && audience === 'specific_student' ? assignedTo : null,
          due_at: dueDate ? new Date(`${dueDate}T23:59:00Z`).toISOString() : null,
          ...(isStaff ? { grading_mode: gradingMode } : {}),
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice(formatApiErrorForDisplay(parsed));
        return;
      }

      const createdData = await response.json();
      const createdTaskId: string | undefined = createdData?.task?.id;

      if (isStaff && createdTaskId && pendingFiles.length > 0) {
        const formData = new FormData();
        for (const file of pendingFiles) {
          formData.append('files', file);
        }
        const uploadRes = await fetch(`/api/tasks/${createdTaskId}/attachments`, {
          method: 'POST',
          body: formData,
        });
        if (!uploadRes.ok) {
          const parsedUpload = await parseApiError(uploadRes);
          setNotice(
            `Tarea creada, pero no se pudieron subir los adjuntos: ${formatApiErrorForDisplay(parsedUpload)}`
          );
        }
      }

      setTitle('');
      setDescription('');
      setSubjectSlug(assignableSubjects.length === 1 ? assignableSubjects[0].slug : '');
      setAudience('all_subject_students');
      setAssignedTo('');
      setDueDate('');
      setPendingFiles([]);
      setIsCreateOpen(false);
      await loadTasks();
    } finally {
      setCreating(false);
    }
  };

  const handleDownloadAttachment = async (taskId: string, attachment: TaskAttachmentDTO) => {
    setNotice(null);
    const response = await fetch(
      `/api/tasks/${taskId}/attachments/download?key=${encodeURIComponent(attachment.key)}`,
      { cache: 'no-store' }
    );
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setNotice(formatApiErrorForDisplay(parsed));
      return;
    }
    const data = await response.json();
    if (typeof data?.url === 'string' && data.url) {
      window.open(data.url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleMoveStatus = async (taskId: string, nextStatus: 'pending' | 'in_progress') => {
    setNotice(null);
    const response = await fetch('/api/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: taskId, status: nextStatus }),
    });
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setNotice(formatApiErrorForDisplay(parsed));
      return;
    }
    await loadTasks();
  };

  const handleSubmitTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!submitTask || submitting) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/tasks/${submitTask.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission_text: submissionText.trim() || null,
          submission_url: submissionUrl.trim() || null,
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice(formatApiErrorForDisplay(parsed));
        return;
      }
      setSubmitTask(null);
      setSubmissionText('');
      setSubmissionUrl('');
      await loadTasks();
    } finally {
      setSubmitting(false);
    }
  };

  const handleGradeTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gradeTask || grading) return;
    const targetSubmission = gradeTask.submissions?.[0];
    if (!targetSubmission) {
      setNotice('Aún no hay una entrega del alumno para calificar.');
      return;
    }
    setGrading(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/tasks/${gradeTask.id}/grade`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_id: targetSubmission.student_id,
          decision: gradeDecision,
          grade_numeric: gradeTask.grading_mode === 'numeric_10' ? gradeNumeric : null,
          grade_pass_fail: gradeTask.grading_mode === 'pass_fail' ? gradePassFail : null,
          teacher_feedback: teacherFeedback.trim() || null,
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice(formatApiErrorForDisplay(parsed));
        return;
      }
      setGradeTask(null);
      setTeacherFeedback('');
      await loadTasks();
    } finally {
      setGrading(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 md:p-8 space-y-6 max-w-7xl mx-auto w-full">
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Planificación Kanban
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {isStaff
              ? 'Asigna tareas, elige calificación (1–10 o Aprobado/Suspenso) y deja feedback.'
              : 'Organiza tu estudio, entrega tus tareas y consulta las correcciones del profesor.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsCreateOpen(true)}
          className="inline-flex items-center gap-2 self-start sm:self-auto px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
        >
          <Plus size={15} aria-hidden="true" />
          {isStaff ? 'Nueva tarea docente' : 'Nueva tarea propia'}
        </button>
      </header>

      {(error || notice) && (
        <div
          role="alert"
          className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-xs font-medium"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
            <span>{error || notice}</span>
          </div>
          {notice && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Cerrar aviso"
              className="p-1 rounded-lg hover:bg-amber-100"
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
          Cargando tablero...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
          {KANBAN_COLUMNS.map((column) => {
            const items = grouped[column.id] ?? [];
            return (
              <section
                key={column.id}
                aria-label={column.label}
                className={`bg-slate-100/80 border border-slate-200 border-t-4 ${column.accent} rounded-2xl p-3 space-y-3 min-h-[200px]`}
              >
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    {column.label}
                  </h2>
                  <span className="text-[11px] font-bold bg-white border border-slate-200 text-slate-600 px-2 py-0.5 rounded-full">
                    {items.length}
                  </span>
                </div>

                {items.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">Sin tareas en esta columna.</p>
                ) : (
                  items.map((task) => (
                    <KanbanTaskCard
                      key={task.id}
                      task={task}
                      userId={userId}
                      isStaff={isStaff}
                      onDownloadAttachment={(taskId, att) => void handleDownloadAttachment(taskId, att)}
                      onMoveStatus={(taskId, nextStatus) => void handleMoveStatus(taskId, nextStatus)}
                      onOpenSubmit={setSubmitTask}
                      onOpenGrade={(target) => {
                        setGradeTask(target);
                        setGradeDecision('graded');
                        setTeacherFeedback(target.submissions?.[0]?.teacher_feedback ?? '');
                      }}
                    />
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      {isCreateOpen && (
        <KanbanCreateModal
          isStaff={isStaff}
          title={title}
          description={description}
          subjectSlug={subjectSlug}
          audience={audience}
          assignedTo={assignedTo}
          dueDate={dueDate}
          gradingMode={gradingMode}
          assignableSubjects={assignableSubjects}
          tenantStudents={tenantStudents}
          loadingAssignable={loadingAssignable}
          creating={creating}
          onClose={() => setIsCreateOpen(false)}
          onSubmit={handleCreateTask}
          onTitleChange={setTitle}
          onDescriptionChange={setDescription}
          onSubjectSlugChange={setSubjectSlug}
          onAudienceChange={setAudience}
          onAssignedToChange={setAssignedTo}
          onDueDateChange={setDueDate}
          onGradingModeChange={setGradingMode}
          onPendingFilesChange={setPendingFiles}
        />
      )}

      {submitTask && (
        <KanbanSubmitModal
          task={submitTask}
          submissionText={submissionText}
          submissionUrl={submissionUrl}
          submitting={submitting}
          onClose={() => setSubmitTask(null)}
          onSubmit={handleSubmitTask}
          onTextChange={setSubmissionText}
          onUrlChange={setSubmissionUrl}
        />
      )}

      {gradeTask && (
        <KanbanGradeModal
          task={gradeTask}
          gradeDecision={gradeDecision}
          gradeNumeric={gradeNumeric}
          gradePassFail={gradePassFail}
          teacherFeedback={teacherFeedback}
          grading={grading}
          onClose={() => setGradeTask(null)}
          onSubmit={handleGradeTask}
          onDecisionChange={setGradeDecision}
          onNumericChange={setGradeNumeric}
          onPassFailChange={setGradePassFail}
          onFeedbackChange={setTeacherFeedback}
        />
      )}
    </div>
  );
}
