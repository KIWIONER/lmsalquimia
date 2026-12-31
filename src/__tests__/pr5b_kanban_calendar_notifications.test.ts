import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { generateIcsCalendar, type CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  generateVerificationToken,
  hashVerificationToken,
  resolveNotificationRecipient,
} from '@/lib/notifications/notificationEmail';
import { formatGradeLabel } from '@/lib/domain/tasks';

const mockGetUser = vi.fn();
const mockGetSupabaseAdminClient = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
  }),
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => mockGetSupabaseAdminClient(),
}));

import { GET as getTasks, POST as createTask } from '@/app/api/tasks/route';
import { POST as submitTask } from '@/app/api/tasks/[id]/submit/route';
import { PATCH as gradeTask } from '@/app/api/tasks/[id]/grade/route';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const STUDENT_ID = '22222222-2222-4222-8222-222222222222';

function makeAuthUser(role: 'student' | 'teacher' | 'admin', id: string) {
  return {
    data: {
      user: {
        id,
        email: `${id}@centro.test`,
        app_metadata: { role, approved: true },
      },
    },
  };
}

describe('PR 5B · Kanban tasks, submit y grade (RBAC + multi-tenant)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('POST /api/tasks rechaza peticiones sin sesión (401)', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const req = new NextRequest('http://localhost:3000/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Leer UD1' }),
    });
    const res = await createTask(req);
    expect(res.status).toBe(401);
  });

  it('GET /api/tasks es fail-closed (403) si el usuario no tiene tenant_id', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', STUDENT_ID));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { tenant_id: '' }, error: null }),
            }),
          }),
        }),
      }),
    });

    const res = await getTasks(new NextRequest('http://localhost:3000/api/tasks'));
    expect(res.status).toBe(403);
  });

  it('PATCH /api/tasks/[id]/grade rechaza a un student con 403', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', STUDENT_ID));
    const req = new NextRequest(`http://localhost:3000/api/tasks/${TASK_ID}/grade`, {
      method: 'PATCH',
      body: JSON.stringify({
        student_id: STUDENT_ID,
        decision: 'graded',
        grade_numeric: 9,
        teacher_feedback: 'Intento indebido',
      }),
    });
    const res = await gradeTask(req, { params: Promise.resolve({ id: TASK_ID }) });
    expect(res.status).toBe(403);
  });

  it('PATCH /api/tasks/[id]/grade devuelve 404 si la tarea pertenece a otro tenant', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-a'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: (table: string) => {
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                }),
              }),
            };
          }
          if (table === 'tasks') {
            const chain = {
              eq: () => chain,
              maybeSingle: async () => ({ data: null, error: null }),
            };
            return { select: () => chain };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }),
    });

    const req = new NextRequest(`http://localhost:3000/api/tasks/${TASK_ID}/grade`, {
      method: 'PATCH',
      body: JSON.stringify({
        student_id: STUDENT_ID,
        decision: 'graded',
        grade_numeric: 8,
        teacher_feedback: 'Cross-tenant',
      }),
    });
    const res = await gradeTask(req, { params: Promise.resolve({ id: TASK_ID }) });
    expect(res.status).toBe(404);
  });

  it('flujo numeric_10 (1–10) y pass_fail (Aprobado/Suspenso) con teacher_feedback', async () => {
    // 1. Alumno entrega tarea
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', STUDENT_ID));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: (table: string) => {
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                }),
              }),
            };
          }
          if (table === 'tasks') {
            const chain = {
              eq: () => chain,
              maybeSingle: async () => ({
                data: {
                  id: TASK_ID,
                  tenant_id: 'tenant-a',
                  created_by: 'teacher-a',
                  assigned_to: STUDENT_ID,
                  origin: 'teacher',
                },
                error: null,
              }),
              update: () => ({
                eq: () => ({ eq: async () => ({ error: null }) }),
              }),
            };
            return { select: () => chain, update: chain.update };
          }
          if (table === 'task_submissions') {
            const selChain = {
              eq: () => selChain,
              maybeSingle: async () => ({ data: null, error: null }),
            };
            return {
              select: () => selChain,
              insert: (row: Record<string, unknown>) => ({
                select: () => ({
                  single: async () => ({ data: { id: 'sub-1', ...row }, error: null }),
                }),
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }),
    });

    const submitRes = await submitTask(
      new NextRequest(`http://localhost:3000/api/tasks/${TASK_ID}/submit`, {
        method: 'POST',
        body: JSON.stringify({ submission_text: 'Mi resumen de la unidad' }),
      }),
      { params: Promise.resolve({ id: TASK_ID }) }
    );
    expect(submitRes.status).toBe(200);

    // 2. Profesor califica con numeric_10
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-a'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: (table: string) => {
          if (table === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                }),
              }),
            };
          }
          if (table === 'tasks') {
            const chain = {
              eq: () => chain,
              maybeSingle: async () => ({
                data: { id: TASK_ID, tenant_id: 'tenant-a', grading_mode: 'numeric_10' },
                error: null,
              }),
              update: () => ({
                eq: () => ({ eq: async () => ({ error: null }) }),
              }),
            };
            return { select: () => chain, update: chain.update };
          }
          if (table === 'task_submissions') {
            const updChain = {
              eq: () => updChain,
              select: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'sub-1',
                    grade_numeric: 9,
                    grade_pass_fail: null,
                    teacher_feedback: 'Buen análisis clínico.',
                  },
                  error: null,
                }),
              }),
            };
            return { update: () => updChain };
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }),
    });

    const gradeRes = await gradeTask(
      new NextRequest(`http://localhost:3000/api/tasks/${TASK_ID}/grade`, {
        method: 'PATCH',
        body: JSON.stringify({
          student_id: STUDENT_ID,
          decision: 'graded',
          grade_numeric: 9,
          teacher_feedback: 'Buen análisis clínico.',
        }),
      }),
      { params: Promise.resolve({ id: TASK_ID }) }
    );
    expect(gradeRes.status).toBe(200);
    const gradeBody = await gradeRes.json();
    expect(gradeBody.submission.grade_numeric).toBe(9);
    expect(gradeBody.submission.teacher_feedback).toBe('Buen análisis clínico.');

    // Etiquetas de calificación
    expect(formatGradeLabel('numeric_10', { grade_numeric: 9, grade_pass_fail: null })).toBe(
      '9/10'
    );
    expect(formatGradeLabel('pass_fail', { grade_numeric: null, grade_pass_fail: 'passed' })).toBe(
      'Aprobado'
    );
    expect(formatGradeLabel('pass_fail', { grade_numeric: null, grade_pass_fail: 'failed' })).toBe(
      'Suspenso'
    );
  });
});

describe('PR 5B · Generador .ics RFC 5545', () => {
  const baseEvent: CalendarEventRecord = {
    id: 'evt-1',
    tenant_id: 'tenant-a',
    title: 'Examen Final, Nutrición',
    description: 'Tema 1 y 2\nTraer calculadora',
    event_type: 'exam',
    starts_at: '2026-12-31T10:00:00Z',
    ends_at: '2026-12-31T12:00:00Z',
    ics_uid: 'evt-1@alquimia-lms',
    ics_sequence: 2,
    is_cancelled: false,
    updated_at: '2026-12-30T09:00:00Z',
  };

  it('incluye UID persistente, SEQUENCE y STATUS:CONFIRMED', () => {
    const ics = generateIcsCalendar([baseEvent], { calendarName: 'Alquimia LMS' });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('METHOD:PUBLISH');
    expect(ics).toContain('UID:evt-1@alquimia-lms');
    expect(ics).toContain('SEQUENCE:2');
    expect(ics).toContain('STATUS:CONFIRMED');
    expect(ics).toContain('SUMMARY:Examen Final\\, Nutrición');
    expect(ics).toContain('END:VCALENDAR');
  });

  it('emite METHOD:CANCEL y STATUS:CANCELLED cuando el evento está cancelado', () => {
    const cancelledEvent: CalendarEventRecord = {
      ...baseEvent,
      ics_sequence: 3,
      is_cancelled: true,
    };
    const ics = generateIcsCalendar([cancelledEvent]);
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('SEQUENCE:3');
  });
});

describe('PR 5B · notification_email con doble opt-in', () => {
  it('usa notification_email solo cuando está verificado y hace fallback al institucional', () => {
    expect(
      resolveNotificationRecipient({
        email: 'alumno@institucion.edu',
        notification_email: 'personal@gmail.com',
        notification_email_verified_at: null,
      })
    ).toBe('alumno@institucion.edu');

    expect(
      resolveNotificationRecipient({
        email: 'alumno@institucion.edu',
        notification_email: 'personal@gmail.com',
        notification_email_verified_at: '2026-12-31T10:00:00Z',
      })
    ).toBe('personal@gmail.com');

    expect(
      resolveNotificationRecipient({
        email: 'alumno@institucion.edu',
        notification_email: '',
        notification_email_verified_at: '2026-12-31T10:00:00Z',
      })
    ).toBe('alumno@institucion.edu');
  });

  it('hashea tokens de verificación de forma determinista sin exponer el token plano', () => {
    const { rawToken, tokenHash } = generateVerificationToken();
    expect(rawToken).not.toBe(tokenHash);
    expect(hashVerificationToken(rawToken)).toBe(tokenHash);
  });
});
