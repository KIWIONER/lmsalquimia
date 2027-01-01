import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  buildTaskAttachmentS3Key,
  TASK_ATTACHMENT_MAX_BYTES,
  validateTaskAttachmentMeta,
} from '@/lib/domain/tasks';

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

import { GET as getAssignableSubjects } from '@/app/api/tasks/assignable-subjects/route';
import { GET as getTasks, POST as createTask } from '@/app/api/tasks/route';
import { POST as uploadAttachments } from '@/app/api/tasks/[id]/attachments/route';
import { GET as downloadAttachment } from '@/app/api/tasks/[id]/attachments/download/route';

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

describe('Kanban docente · Asignaturas editables y fail-closed 403', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /api/tasks/assignable-subjects solo devuelve asignaturas donde el teacher es owner (editor)', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-a'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: (s: string) => ({
        from: (t: string) => {
          if (s === 'lmsalquimia' && t === 'profiles') {
            return {
              select: (cols: string) => {
                if (cols === 'tenant_id') {
                  return {
                    eq: () => ({
                      maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                    }),
                  };
                }
                const chain = {
                  eq: () => chain,
                  order: async () => ({
                    data: [
                      {
                        id: 'stu-1',
                        display_name: 'Ana',
                        email: 'ana@centro.test',
                        tenant_id: 'tenant-a',
                      },
                    ],
                    error: null,
                  }),
                };
                return chain;
              },
            };
          }
          if (s === 'nutricionista' && t === 'asignaturas') {
            const chain = {
              eq: () => chain,
              order: async () => ({
                data: [
                  {
                    id: 'asig-1',
                    slug: 'nutricion-basica',
                    nombre: 'Nutrición Básica',
                    tenant_id: 'tenant-a',
                    owner_id: 'teacher-a',
                  },
                  {
                    id: 'asig-2',
                    slug: 'solo-lectura',
                    nombre: 'Asignatura Ajena',
                    tenant_id: 'tenant-a',
                    owner_id: 'teacher-b',
                  },
                ],
                error: null,
              }),
            };
            return { select: () => chain };
          }
          throw new Error(`Unexpected query: ${s}.${t}`);
        },
      }),
    });

    const res = await getAssignableSubjects(
      new NextRequest('http://localhost:3000/api/tasks/assignable-subjects')
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subjects).toEqual([
      { id: 'asig-1', slug: 'nutricion-basica', nombre: 'Nutrición Básica' },
    ]);
    expect(body.students).toHaveLength(1);
  });

  it('POST /api/tasks rechaza 403 si el teacher no es editor de la asignatura enviada', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-a'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: (s: string) => ({
        from: (t: string) => {
          if (s === 'lmsalquimia' && t === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                }),
              }),
            };
          }
          if (s === 'nutricionista' && t === 'asignaturas') {
            const chain = {
              eq: () => chain,
              order: async () => ({
                data: [
                  {
                    id: 'asig-1',
                    slug: 'nutricion-basica',
                    nombre: 'Nutrición Básica',
                    tenant_id: 'tenant-a',
                    owner_id: 'teacher-a',
                  },
                ],
                error: null,
              }),
            };
            return { select: () => chain };
          }
          throw new Error(`Unexpected query: ${s}.${t}`);
        },
      }),
    });

    const res = await createTask(
      new NextRequest('http://localhost:3000/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Práctica prohibida',
          subject_slug: 'otra-asignatura',
          audience: 'all_subject_students',
        }),
      })
    );
    expect(res.status).toBe(403);
  });
});

describe('Kanban docente · Broadcast a todos los alumnos con entregas aisladas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('dos alumnos del mismo tenant ven la tarea broadcast y cada uno recibe solo su propia entrega', async () => {
    const broadcastTask = {
      id: 'task-broadcast-1',
      tenant_id: 'tenant-a',
      created_by: 'teacher-a',
      assigned_to: null,
      subject_slug: 'nutricion-basica',
      origin: 'teacher',
      title: 'Caso clínico grupal',
      description: null,
      due_at: null,
      grading_mode: 'numeric_10',
      status: 'pending',
      attachments: [],
      created_at: '2026-12-31T10:00:00Z',
      updated_at: '2026-12-31T10:00:00Z',
    };

    const allSubs = [
      { id: 'sub-1', task_id: 'task-broadcast-1', student_id: 'stu-1', tenant_id: 'tenant-a' },
      { id: 'sub-2', task_id: 'task-broadcast-1', student_id: 'stu-2', tenant_id: 'tenant-a' },
    ];

    for (const studentId of ['stu-1', 'stu-2']) {
      mockGetUser.mockResolvedValueOnce(makeAuthUser('student', studentId));
      mockGetSupabaseAdminClient.mockReturnValueOnce({
        schema: (s: string) => ({
          from: (t: string) => {
            if (s === 'lmsalquimia' && t === 'profiles') {
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                  }),
                }),
              };
            }
            if (s === 'nutricionista' && t === 'tasks') {
              const chain = {
                eq: () => chain,
                order: () => chain,
                or: async () => ({ data: [broadcastTask], error: null }),
              };
              return { select: () => chain };
            }
            if (s === 'nutricionista' && t === 'task_submissions') {
              let filteredStudent = '';
              const chain = {
                eq: (col: string, val: string) => {
                  if (col === 'student_id') filteredStudent = val;
                  return chain;
                },
                in: () => chain,
                then: (resolve: (v: unknown) => void) =>
                  resolve({
                    data: allSubs.filter((sub) => sub.student_id === filteredStudent),
                    error: null,
                  }),
              };
              return { select: () => chain };
            }
            throw new Error(`Unexpected query: ${s}.${t}`);
          },
        }),
      });

      const res = await getTasks(new NextRequest('http://localhost:3000/api/tasks'));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.tasks).toHaveLength(1);
      expect(body.tasks[0].assigned_to).toBeNull();
      expect(body.tasks[0].submissions).toHaveLength(1);
      expect(body.tasks[0].submissions[0].student_id).toBe(studentId);
    }
  });
});

describe('Kanban docente · Validación y permisos de adjuntos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('valida MIME permitido (pdf/docx/png/jpg) y tamaño máximo 10 MB', () => {
    expect(validateTaskAttachmentMeta({ mimeType: 'application/pdf', sizeBytes: 1024 }).ok).toBe(true);
    expect(validateTaskAttachmentMeta({ mimeType: 'image/png', sizeBytes: 2048 }).ok).toBe(true);
    expect(validateTaskAttachmentMeta({ mimeType: 'image/jpeg', sizeBytes: 2048 }).ok).toBe(true);
    expect(
      validateTaskAttachmentMeta({
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 2048,
      }).ok
    ).toBe(true);

    expect(
      validateTaskAttachmentMeta({ mimeType: 'application/javascript', sizeBytes: 512 }).ok
    ).toBe(false);
    expect(
      validateTaskAttachmentMeta({
        mimeType: 'application/pdf',
        sizeBytes: TASK_ATTACHMENT_MAX_BYTES + 1,
      }).ok
    ).toBe(false);

    const key = buildTaskAttachmentS3Key('tenant-a', 'task-1', 'Guía Clínica (v1).pdf', 'abc12345');
    expect(key).toBe('tenant-a/tasks/task-1/abc12345-Guia_Clinica_v1_.pdf');
  });

  it('POST /api/tasks/[id]/attachments rechaza 403 a un alumno', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    const res = await uploadAttachments(
      new NextRequest('http://localhost:3000/api/tasks/task-1/attachments', { method: 'POST' }),
      { params: Promise.resolve({ id: 'task-1' }) }
    );
    expect(res.status).toBe(403);
  });

  it('GET /api/tasks/[id]/attachments/download rechaza 403 si el alumno no tiene acceso a la tarea', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-other'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: (s: string) => ({
        from: (t: string) => {
          if (s === 'lmsalquimia' && t === 'profiles') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                }),
              }),
            };
          }
          if (s === 'nutricionista' && t === 'tasks') {
            const chain = {
              eq: () => chain,
              maybeSingle: async () => ({
                data: {
                  id: 'task-1',
                  tenant_id: 'tenant-a',
                  created_by: 'teacher-a',
                  assigned_to: 'stu-owner',
                  origin: 'teacher',
                  attachments: [],
                },
                error: null,
              }),
            };
            return { select: () => chain };
          }
          throw new Error(`Unexpected query: ${s}.${t}`);
        },
      }),
    });

    const res = await downloadAttachment(
      new NextRequest(
        'http://localhost:3000/api/tasks/task-1/attachments/download?key=tenant-a/tasks/task-1/x.pdf'
      ),
      { params: Promise.resolve({ id: 'task-1' }) }
    );
    expect(res.status).toBe(403);
  });
});
