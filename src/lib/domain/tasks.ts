import { DB_SCHEMA } from '@/lib/supabase/schema';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export type TaskOrigin = 'student' | 'teacher';
export type TaskGradingMode = 'numeric_10' | 'pass_fail';
export type TaskAudience = 'all_subject_students' | 'specific_student';
export type TaskStatus =
  | 'pending'
  | 'in_progress'
  | 'submitted'
  | 'graded'
  | 'needs_revision';
export type GradePassFail = 'passed' | 'failed';

export const TASK_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

export const TASK_ATTACHMENT_ALLOWED_MIMES = new Set<string>([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/png',
  'image/jpeg',
]);

export const TaskStatusSchema = z.enum([
  'pending',
  'in_progress',
  'submitted',
  'graded',
  'needs_revision',
]);

export const TaskGradingModeSchema = z.enum(['numeric_10', 'pass_fail']);
export const TaskAudienceSchema = z.enum(['all_subject_students', 'specific_student']);

export const CreateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional().nullable(),
  subject_slug: z.string().trim().max(120).optional().nullable(),
  audience: TaskAudienceSchema.optional().default('all_subject_students'),
  assigned_to: z.string().uuid().optional().nullable(),
  due_at: z.string().datetime({ offset: true }).optional().nullable(),
  grading_mode: TaskGradingModeSchema.optional().nullable(),
});

export const UpdateTaskStatusSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['pending', 'in_progress', 'submitted']),
});

export const SubmitTaskSchema = z
  .object({
    submission_text: z.string().trim().max(8000).optional().nullable(),
    submission_url: z.string().trim().url().max(1000).optional().nullable(),
  })
  .refine(
    (v) => Boolean(v.submission_text?.length || v.submission_url?.length),
    'Debes aportar un texto o un enlace de entrega.'
  );

export const GradeTaskSchema = z.object({
  student_id: z.string().uuid(),
  decision: z.enum(['graded', 'needs_revision']),
  grade_numeric: z.number().int().min(1).max(10).optional().nullable(),
  grade_pass_fail: z.enum(['passed', 'failed']).optional().nullable(),
  teacher_feedback: z.string().trim().max(4000).optional().nullable(),
});

export interface TaskAttachmentDTO {
  key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

export interface TaskSubmissionDTO {
  id: string;
  task_id: string;
  student_id: string;
  submission_text: string | null;
  submission_url: string | null;
  submitted_at: string;
  grade_numeric: number | null;
  grade_pass_fail: GradePassFail | null;
  teacher_feedback: string | null;
  graded_by: string | null;
  graded_at: string | null;
}

export interface TaskDTO {
  id: string;
  tenant_id: string;
  created_by: string;
  assigned_to: string | null;
  subject_slug: string | null;
  origin: TaskOrigin;
  title: string;
  description: string | null;
  due_at: string | null;
  grading_mode: TaskGradingMode | null;
  status: TaskStatus;
  attachments?: TaskAttachmentDTO[];
  created_at: string;
  updated_at: string;
  submissions?: TaskSubmissionDTO[];
}

export interface AssignableSubjectOption {
  id: string;
  slug: string;
  nombre: string;
}

/**
 * Resuelve el `tenant_id` autoritativo desde `lmsalquimia.profiles` en modo fail-closed.
 * Nunca devuelve `'default'` como fallback silencioso.
 */
export async function resolveStrictTenantId(
  supabaseAdmin: SupabaseClient,
  userId: string
): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .select('tenant_id')
      .eq('id', userId)
      .maybeSingle();

    if (error) return null;
    const tenant = typeof data?.tenant_id === 'string' ? data.tenant_id.trim() : '';
    return tenant || null;
  } catch {
    return null;
  }
}

/**
 * Devuelve las asignaturas sobre las que el usuario tiene permiso de **editor**:
 * - `admin`: todas las asignaturas de su `tenant_id`.
 * - `teacher`: únicamente aquellas donde es `owner_id` (excluye colaboradores solo lectura).
 */
export async function getEditableSubjectsForUser(
  supabaseAdmin: SupabaseClient,
  params: { userId: string; role: 'admin' | 'teacher'; tenantId: string }
): Promise<AssignableSubjectOption[]> {
  let query = supabaseAdmin
    .schema(DB_SCHEMA)
    .from('asignaturas')
    .select('id, slug, nombre, tenant_id, owner_id')
    .eq('tenant_id', params.tenantId);

  if (params.role !== 'admin') {
    query = query.eq('owner_id', params.userId);
  }

  const { data, error } = await query.order('nombre', { ascending: true });
  if (error || !Array.isArray(data)) return [];

  return data
    .filter((row) => row && row.tenant_id === params.tenantId)
    .filter((row) => params.role === 'admin' || row.owner_id === params.userId)
    .map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      nombre: String(row.nombre),
    }));
}

export function sanitizeAttachmentFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() || 'archivo';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return cleaned || 'archivo';
}

export function buildTaskAttachmentS3Key(
  tenantId: string,
  taskId: string,
  filename: string,
  nonce: string
): string {
  const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = sanitizeAttachmentFilename(filename);
  return `${safeTenant}/tasks/${safeTask}/${nonce}-${safeName}`;
}

export function validateTaskAttachmentMeta(params: {
  mimeType: string;
  sizeBytes: number;
}): { ok: true } | { ok: false; error: string } {
  const normalizedMime = params.mimeType.trim().toLowerCase();
  if (!TASK_ATTACHMENT_ALLOWED_MIMES.has(normalizedMime)) {
    return {
      ok: false,
      error: 'Formato de archivo no permitido. Usa PDF, DOCX, PNG o JPG.',
    };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, error: 'El archivo está vacío.' };
  }
  if (params.sizeBytes > TASK_ATTACHMENT_MAX_BYTES) {
    return { ok: false, error: 'El archivo supera el tamaño máximo de 10 MB.' };
  }
  return { ok: true };
}

export function formatGradeLabel(
  gradingMode: TaskGradingMode | null,
  submission?: Pick<TaskSubmissionDTO, 'grade_numeric' | 'grade_pass_fail'> | null
): string | null {
  if (!submission) return null;
  if (gradingMode === 'numeric_10' && typeof submission.grade_numeric === 'number') {
    return `${submission.grade_numeric}/10`;
  }
  if (gradingMode === 'pass_fail' && submission.grade_pass_fail) {
    return submission.grade_pass_fail === 'passed' ? 'Aprobado' : 'Suspenso';
  }
  if (typeof submission.grade_numeric === 'number') {
    return `${submission.grade_numeric}/10`;
  }
  if (submission.grade_pass_fail) {
    return submission.grade_pass_fail === 'passed' ? 'Aprobado' : 'Suspenso';
  }
  return null;
}
