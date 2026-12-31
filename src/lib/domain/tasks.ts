import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export type TaskOrigin = 'student' | 'teacher';
export type TaskGradingMode = 'numeric_10' | 'pass_fail';
export type TaskStatus =
  | 'pending'
  | 'in_progress'
  | 'submitted'
  | 'graded'
  | 'needs_revision';
export type GradePassFail = 'passed' | 'failed';

export const TaskStatusSchema = z.enum([
  'pending',
  'in_progress',
  'submitted',
  'graded',
  'needs_revision',
]);

export const TaskGradingModeSchema = z.enum(['numeric_10', 'pass_fail']);

export const CreateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional().nullable(),
  subject_slug: z.string().trim().max(120).optional().nullable(),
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
  created_at: string;
  updated_at: string;
  submissions?: TaskSubmissionDTO[];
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
