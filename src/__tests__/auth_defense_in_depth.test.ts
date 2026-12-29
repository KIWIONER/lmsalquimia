import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

const mockServerGetUser = vi.fn();
const mockServerFrom = vi.fn();
const mockAdminFrom = vi.fn();
const mockMiddlewareGetUser = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mockServerGetUser },
    schema: () => ({ from: mockServerFrom }),
    from: mockServerFrom,
  })),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mockMiddlewareGetUser },
  })),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    from: mockAdminFrom,
  })),
}));

import { proxy, config as proxyConfig } from '@/proxy';
import { ADMIN_PANEL_ROLES, requirePageSession } from '@/lib/auth/sessionAuth';
import { GET as getJobById } from '@/app/api/jobs/[id]/route';

describe('Defensa en profundidad de auth (Next.js 16 proxy + guards server-side)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role');
    mockServerGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockMiddlewareGetUser.mockResolvedValue({ data: { user: null }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('usa src/proxy.ts (sin ./middleware.ts en raíz y sin config.runtime)', () => {
    const cwd = process.cwd();
    expect(existsSync(path.join(cwd, 'src', 'proxy.ts'))).toBe(true);
    expect(existsSync(path.join(cwd, 'middleware.ts'))).toBe(false);
    expect(typeof proxy).toBe('function');
    expect('runtime' in proxyConfig).toBe(false);
  });

  it('proxy redirige 307 con Cache-Control: private, no-store en todas las rutas protegidas sin sesión', async () => {
    const studentRoutes = [
      '/dashboard',
      '/dashboard/',
      '/biblioteca',
      '/calendario',
      '/evaluacion',
      '/historial',
      '/planificacion',
      '/leccion/foo',
    ];

    for (const route of studentRoutes) {
      const res = await proxy(new NextRequest(`http://localhost:3100${route}`));
      expect(res.status, `status for ${route}`).toBe(307);
      expect(res.headers.get('cache-control'), `cache-control for ${route}`).toBe(
        'private, no-store'
      );
      expect(res.headers.get('location'), `location for ${route}`).toContain(
        `/login/alumno?next=${encodeURIComponent(route)}`
      );
    }

    for (const route of ['/admin', '/admin/calendario']) {
      const res = await proxy(new NextRequest(`http://localhost:3100${route}`));
      expect(res.status, `status for ${route}`).toBe(307);
      expect(res.headers.get('cache-control'), `cache-control for ${route}`).toBe(
        'private, no-store'
      );
      expect(res.headers.get('location'), `location for ${route}`).toContain(
        `/login/profesor?next=${encodeURIComponent(route)}`
      );
    }
  });

  it('proxy añade Cache-Control: private, no-store cuando la sesión sí es válida', async () => {
    mockMiddlewareGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-student-ok',
          email: 'alumno@alquimia.es',
          app_metadata: { role: 'student', approved: true },
        },
      },
      error: null,
    });

    const res = await proxy(new NextRequest('http://localhost:3100/dashboard'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('requirePageSession redirige si falta sesión o aprobación, y permite roles válidos', async () => {
    // 1. Anónimo -> /login/alumno
    await expect(requirePageSession({ nextPath: '/dashboard' })).rejects.toThrow(
      'NEXT_REDIRECT:/login/alumno?next=%2Fdashboard'
    );

    // 2. Alumno sin approved=true -> pending_approval
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-s-pend',
          email: 'pend@alquimia.es',
          app_metadata: { role: 'student', approved: false },
        },
      },
      error: null,
    });
    await expect(requirePageSession({ nextPath: '/biblioteca' })).rejects.toThrow(
      'NEXT_REDIRECT:/login/alumno?next=%2Fbiblioteca&error=pending_approval'
    );

    // 3. Alumno aprobado intentando /admin -> unauthorized
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-s-ok',
          email: 'ok@alquimia.es',
          app_metadata: { role: 'student', approved: true },
        },
      },
      error: null,
    });
    await expect(
      requirePageSession({
        nextPath: '/admin',
        allowedRoles: ADMIN_PANEL_ROLES,
        loginPath: '/login/profesor',
      })
    ).rejects.toThrow('NEXT_REDIRECT:/login/profesor?next=%2Fadmin&error=unauthorized');

    // 4. Alumno aprobado en ruta app -> pasa
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-s-ok',
          email: 'ok@alquimia.es',
          app_metadata: { role: 'student', approved: true },
        },
      },
      error: null,
    });
    const studentSession = await requirePageSession({ nextPath: '/dashboard' });
    expect(studentSession.role).toBe('student');

    // 5. Teacher aprobado en /admin -> pasa
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-t-ok',
          email: 'prof@alquimia.es',
          app_metadata: { role: 'teacher', approved: true },
        },
      },
      error: null,
    });
    const teacherSession = await requirePageSession({
      nextPath: '/admin',
      allowedRoles: ADMIN_PANEL_ROLES,
      loginPath: '/login/profesor',
    });
    expect(teacherSession.role).toBe('teacher');

    // 6. Admin sin flag approved en /admin -> pasa
    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-admin',
          email: 'director@lmsalquimia.com',
          app_metadata: { role: 'admin' },
        },
      },
      error: null,
    });
    const adminSession = await requirePageSession({
      nextPath: '/admin',
      allowedRoles: ADMIN_PANEL_ROLES,
      loginPath: '/login/profesor',
    });
    expect(adminSession.role).toBe('admin');
  });

  it('GET /api/jobs/[id] filtra por user_id para teacher (no usa serviceDb) y devuelve 404 en jobs ajenos', async () => {
    const eqCalls: Array<[string, string]> = [];
    mockServerFrom.mockReturnValue({
      select: () => ({
        eq: (col: string, val: string) => {
          eqCalls.push([col, val]);
          return {
            eq: (col2: string, val2: string) => {
              eqCalls.push([col2, val2]);
              return {
                single: async () => ({ data: null, error: { code: 'PGRST116' } }),
              };
            },
          };
        },
      }),
    });

    mockServerGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'u-teacher-1',
          email: 'prof@alquimia.es',
          app_metadata: { role: 'teacher', approved: true },
        },
      },
      error: null,
    });

    const res = await getJobById(
      new NextRequest('http://localhost:3100/api/jobs/job-other-user'),
      { params: Promise.resolve({ id: 'job-other-user' }) }
    );

    expect(res.status).toBe(404);
    expect(mockAdminFrom).not.toHaveBeenCalled();
    expect(eqCalls).toContainEqual(['user_id', 'u-teacher-1']);
  });
});
