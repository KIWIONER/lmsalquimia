import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { canRoleAccessPath, findRouteRule } from '@/lib/auth/routePermissions';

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

import { PATCH as patchProfile } from '@/app/api/profile/route';
import {
  PATCH as patchCollaborator,
  POST as addCollaborator,
} from '@/app/api/subjects/[subjectId]/collaborators/route';

const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const COLLAB_ID = '44444444-4444-4444-8444-444444444444';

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

describe('PR 6 · Permisos de ruta /perfil', () => {
  it('está registrada para ALL_AUTHENTICATED_ROLES y bloquea sin sesión', () => {
    const rule = findRouteRule('/perfil');
    expect(rule?.prefix).toBe('/perfil');
    expect(canRoleAccessPath('/perfil', null)).toBe(false);
    expect(canRoleAccessPath('/perfil', 'student')).toBe(true);
    expect(canRoleAccessPath('/perfil', 'teacher')).toBe(true);
    expect(canRoleAccessPath('/perfil', 'admin')).toBe(true);
  });
});

describe('PR 6 · PATCH /api/profile (solo display_name)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rechaza 400 si el cliente intenta alterar role o tenant_id', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    const resRole = await patchProfile(
      new NextRequest('http://localhost:3000/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: 'Ana', role: 'admin' }),
      })
    );
    expect(resRole.status).toBe(400);

    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    const resTenant = await patchProfile(
      new NextRequest('http://localhost:3000/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: 'Ana', tenant_id: 'otro-centro' }),
      })
    );
    expect(resTenant.status).toBe(400);
  });

  it('actualiza únicamente display_name en el propio tenant', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    let capturedPayload: Record<string, unknown> = {};

    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            capturedPayload = payload;
            const chain = {
              eq: () => chain,
              select: () => ({
                single: async () => ({
                  data: {
                    id: 'stu-1',
                    email: 'stu-1@centro.test',
                    display_name: 'Ana Nueva',
                    role: 'student',
                    tenant_id: 'tenant-a',
                  },
                  error: null,
                }),
              }),
            };
            return chain;
          },
        }),
      }),
    });

    const res = await patchProfile(
      new NextRequest('http://localhost:3000/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: 'Ana Nueva' }),
      })
    );
    expect(res.status).toBe(200);
    expect(capturedPayload.display_name).toBe('Ana Nueva');
    expect(capturedPayload.role).toBeUndefined();
    expect(capturedPayload.tenant_id).toBeUndefined();
  });
});

describe('PR 6 · /api/subjects/[subjectId]/collaborators (RBAC + multi-tenant)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rechaza 403 si un student intenta añadir un colaborador', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    const res = await addCollaborator(
      new NextRequest(`http://localhost:3000/api/subjects/${SUBJECT_ID}/collaborators`, {
        method: 'POST',
        body: JSON.stringify({ email: 'otro@centro.test' }),
      }),
      { params: Promise.resolve({ subjectId: SUBJECT_ID }) }
    );
    expect(res.status).toBe(403);
  });

  it('rechaza 403 si un colaborador (no owner_id) intenta editar sus propios toggles', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', COLLAB_ID));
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
              maybeSingle: async () => ({
                data: {
                  id: SUBJECT_ID,
                  owner_id: 'teacher-owner',
                  tenant_id: 'tenant-a',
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

    const res = await patchCollaborator(
      new NextRequest(`http://localhost:3000/api/subjects/${SUBJECT_ID}/collaborators`, {
        method: 'PATCH',
        body: JSON.stringify({ user_id: COLLAB_ID, can_edit_drafts: true }),
      }),
      { params: Promise.resolve({ subjectId: SUBJECT_ID }) }
    );
    expect(res.status).toBe(403);
  });

  it('devuelve 404 (sin cruzar tenant_id) si la asignatura pertenece a otro centro', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('admin', 'admin-a'));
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
              maybeSingle: async () => ({ data: null, error: null }),
            };
            return { select: () => chain };
          }
          throw new Error(`Unexpected query: ${s}.${t}`);
        },
      }),
    });

    const res = await addCollaborator(
      new NextRequest(`http://localhost:3000/api/subjects/${SUBJECT_ID}/collaborators`, {
        method: 'POST',
        body: JSON.stringify({ email: 'profe@centro.test' }),
      }),
      { params: Promise.resolve({ subjectId: SUBJECT_ID }) }
    );
    expect(res.status).toBe(404);
  });
});
