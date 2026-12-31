'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  MessageSquare,
  Paperclip,
  Plus,
  Send,
  X,
} from 'lucide-react';
import {
  formatGradeLabel,
  type AssignableSubjectOption,
  type GradePassFail,
  type TaskAttachmentDTO,
  type TaskAudience,
  type TaskDTO,
  type TaskGradingMode,
  type TaskStatus,
} from '@/lib/domain/tasks';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

interface StudentOption {
  id: string;
  full_name: string;
  email: string;
}

interface KanbanBoardProps {
  userRole: 'student' | 'teacher' | 'admin';
  userId: string;
}

const COLUMNS: Array<{ id: TaskStatus; label: string; accent: string }> = [
  { id: 'pending', label: 'Pendiente', accent: 'border-t-slate-400' },
  { id: 'in_progress', label: 'En curso', accent: 'border-t-sky-500' },
  { id: 'submitted', label: 'Entregada', accent: 'border-t-amber-500' },
  { id: 'graded', label: 'Corregida', accent: 'border-t-emerald-500' },
];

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
          {COLUMNS.map((column) => {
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
                  items.map((task) => {
                    const submission =
                      task.submissions?.find((s) => s.student_id === userId) ??
                      task.submissions?.[0] ??
                      null;
                    const gradeLabel = formatGradeLabel(task.grading_mode, submission);
                    const needsRevision = task.status === 'needs_revision';

                    return (
                      <article
                        key={task.id}
                        className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs space-y-2.5"
                      >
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
                                onClick={() => void handleDownloadAttachment(task.id, att)}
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
                              onClick={() => void handleMoveStatus(task.id, 'in_progress')}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold"
                            >
                              Empezar
                            </button>
                          )}
                          {task.status === 'in_progress' && (
                            <button
                              type="button"
                              onClick={() => void handleMoveStatus(task.id, 'pending')}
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
                                onClick={() => setSubmitTask(task)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800"
                              >
                                <Send size={11} aria-hidden="true" />
                                Entregar
                              </button>
                            )}
                          {isStaff && task.submissions && task.submissions.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setGradeTask(task);
                                setGradeDecision('graded');
                                setTeacherFeedback(task.submissions?.[0]?.teacher_feedback ?? '');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700"
                            >
                              <ClipboardCheck size={12} aria-hidden="true" />
                              Corregir
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Modal crear tarea */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTask}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-black text-slate-900">
                {isStaff ? 'Crear tarea docente' : 'Nueva tarea propia'}
              </h2>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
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
                placeholder="Título de la tarea"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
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
                      onChange={(e) => setSubjectSlug(e.target.value)}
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
                    onChange={(e) => setSubjectSlug(e.target.value)}
                    placeholder="Asignatura (opcional)"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                )}
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              {isStaff && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <select
                      value={audience}
                      onChange={(e) => setAudience(e.target.value as TaskAudience)}
                      aria-label="Destinatarios"
                      className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                    >
                      <option value="all_subject_students">Todos los alumnos de la asignatura</option>
                      <option value="specific_student">Alumno específico</option>
                    </select>
                    <select
                      value={gradingMode}
                      onChange={(e) => setGradingMode(e.target.value as TaskGradingMode)}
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
                      onChange={(e) => setAssignedTo(e.target.value)}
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
                        setPendingFiles(e.target.files ? Array.from(e.target.files) : [])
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
                onClick={() => setIsCreateOpen(false)}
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
      )}

      {/* Modal entregar tarea */}
      {submitTask && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitTask}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-black text-slate-900">Entregar tarea</h2>
              <button
                type="button"
                onClick={() => setSubmitTask(null)}
                aria-label="Cerrar modal"
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs font-semibold text-slate-600">{submitTask.title}</p>
            <textarea
              value={submissionText}
              onChange={(e) => setSubmissionText(e.target.value)}
              rows={4}
              placeholder="Escribe tu respuesta o comentario de entrega..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
            <input
              type="url"
              value={submissionUrl}
              onChange={(e) => setSubmissionUrl(e.target.value)}
              placeholder="https://enlace-a-tu-documento (opcional)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSubmitTask(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting || (!submissionText.trim() && !submissionUrl.trim())}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
              >
                {submitting ? 'Enviando...' : 'Confirmar entrega'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal calificar tarea */}
      {gradeTask && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleGradeTask}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-black text-slate-900">Corregir entrega</h2>
              <button
                type="button"
                onClick={() => setGradeTask(null)}
                aria-label="Cerrar modal"
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs font-semibold text-slate-600">{gradeTask.title}</p>
            <div className="space-y-3">
              <select
                value={gradeDecision}
                onChange={(e) => setGradeDecision(e.target.value as 'graded' | 'needs_revision')}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="graded">Corregida</option>
                <option value="needs_revision">Necesita revisión</option>
              </select>

              {gradeTask.grading_mode === 'numeric_10' ? (
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={gradeNumeric}
                  onChange={(e) => setGradeNumeric(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              ) : (
                <select
                  value={gradePassFail}
                  onChange={(e) => setGradePassFail(e.target.value as GradePassFail)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="passed">Aprobado</option>
                  <option value="failed">Suspenso</option>
                </select>
              )}

              <textarea
                value={teacherFeedback}
                onChange={(e) => setTeacherFeedback(e.target.value)}
                rows={3}
                placeholder="Comentarios y feedback para el alumno..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGradeTask(null)}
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
      )}
    </div>
  );
}
