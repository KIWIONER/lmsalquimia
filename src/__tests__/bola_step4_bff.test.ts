import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  session: {
    userId: 'teacher-a',
    email: 'a@alquimia.test',
    role: 'teacher' as 'admin' | 'teacher' | 'student',
    approved: true,
  },
  profiles: new Map<string, { id: string; tenant_id: string }>(),
  asignaturas: new Map<
    string,
    { id: string; tenant_id: string; slug: string; nombre: string; owner_id: string }
  >(),
  collaborators: [] as Array<{ id: string; tenant_id: string; asignatura_id: string; user_id: string }>,
  documents: new Map<
    string,
    {
      id: string;
      nombre: string;
      carpeta: string;
      estado: string;
      s3_key: string | null;
      tenant_id: string;
      owner_id: string;
      asignatura_id: string;
    }
  >(),
  cards: new Map<string, Record<string, unknown>>(),
  changeRequests: new Map<string, Record<string, unknown>>(),
  vectorCalls: [] as Array<{ path: string; body: Record<string, unknown> }>,
  fetchCalls: [] as Array<{ url: string; body: Record<string, unknown> }>,
}));

function makeFakeSupabase() {
  function fromTable(schema: string, table: string) {
    const filters: Record<string, unknown> = {};
    let pendingOp: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let pendingPayload: unknown = null;

    const getStore = () => {
      if (schema === 'lmsalquimia' && table === 'profiles') return [...mockState.profiles.values()];
      if (schema === 'nutricionista' && table === 'asignaturas') return [...mockState.asignaturas.values()];
      if (schema === 'nutricionista' && table === 'asignatura_collaborators') return [...mockState.collaborators];
      if (schema === 'nutricionista' && table === 'documentos') return [...mockState.documents.values()];
      if (schema === 'nutricionista' && table === 'tarjetas') return [...mockState.cards.values()];
      if (schema === 'nutricionista' && table === 'content_change_requests') return [...mockState.changeRequests.values()];
      return [];
    };

    const matchRows = () =>
      getStore().filter((row) =>
        Object.entries(filters).every(([k, v]) => (row as Record<string, unknown>)[k] === v)
      );

    const execute = async () => {
      if (pendingOp === 'insert') {
        const rows = Array.isArray(pendingPayload) ? pendingPayload : [pendingPayload];
        const inserted = rows.map((r) => {
          const id = (r as Record<string, unknown>).id || randomUUID();
          const rec = { ...(r as Record<string, unknown>), id };
          if (table === 'content_change_requests') mockState.changeRequests.set(String(id), rec);
          if (table === 'tarjetas') mockState.cards.set(String(id), rec);
          if (table === 'documentos') {
            mockState.documents.set(
              String(id),
              rec as (typeof mockState.documents extends Map<string, infer V> ? V : never)
            );
          }
          return rec;
        });
        return { data: inserted, error: null };
      }

      if (pendingOp === 'update') {
        const matched = matchRows();
        const updated = matched.map((row) => {
          const next = { ...(row as Record<string, unknown>), ...(pendingPayload as Record<string, unknown>) };
          const id = String(next.id);
          if (table === 'content_change_requests') mockState.changeRequests.set(id, next);
          if (table === 'tarjetas') mockState.cards.set(id, next);
          if (table === 'documentos') {
            mockState.documents.set(
              id,
              next as (typeof mockState.documents extends Map<string, infer V> ? V : never)
            );
          }
          return next;
        });
        return { data: updated, error: null };
      }

      return { data: matchRows(), error: null };
    };

    const builder = {
      select: () => builder,
      insert: (payload: unknown) => {
        pendingOp = 'insert';
        pendingPayload = payload;
        return builder;
      },
      update: (payload: unknown) => {
        pendingOp = 'update';
        pendingPayload = payload;
        return builder;
      },
      delete: () => {
        pendingOp = 'delete';
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return builder;
      },
      in: () => builder,
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        const res = await execute();
        return { data: (res.data as unknown[])[0] ?? null, error: null };
      },
      single: async () => {
        const res = await execute();
        return { data: (res.data as unknown[])[0] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        execute().then(resolve, reject),
    };

    return builder;
  }

  return {
    schema: (s: string) => ({
      from: (t: string) => fromTable(s, t),
    }),
    from: (t: string) => fromTable('public', t),
  };
}

vi.mock('@/lib/auth/sessionAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/sessionAuth')>('@/lib/auth/sessionAuth');
  return {
    ...actual,
    getAuthenticatedSession: vi.fn(async () => mockState.session),
    requireRole: vi.fn(async (_req: NextRequest, allowed: readonly string[]) => {
      if (!allowed.includes(mockState.session.role)) {
        return { ok: false, response: new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }) };
      }
      return { ok: true, session: mockState.session };
    }),
  };
});

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: vi.fn(() => makeFakeSupabase()),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => makeFakeSupabase()),
}));

vi.mock('@/lib/shared/cerebroClient', async () => {
  const actual = await vi.importActual<typeof import('@/lib/shared/cerebroClient')>('@/lib/shared/cerebroClient');
  return {
    ...actual,
    getCerebroPyUrl: () => 'http://cerebro.test',
    callCerebroVector: vi.fn(async (path: string, body: Record<string, unknown>) => {
      mockState.vectorCalls.push({ path, body });
      return { ok: true, data: { indexed: 1 }, warning: null };
    }),
  };
});

vi.mock('@/lib/redis/rateLimiter', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })),
  buildKnowledgeCacheKey: vi.fn(() => 'cache-key-test'),
  getCachedJson: vi.fn(async () => null),
  setCachedJson: vi.fn(async () => undefined),
}));

import { GET as tarjetasGet, POST as tarjetasPost } from '@/app/api/admin/tarjetas/route';
import { POST as documentsPost } from '@/app/api/admin/documents/route';
import { POST as changeRequestsPost } from '@/app/api/admin/change-requests/route';
import { POST as cerebroPost } from '@/app/api/cerebro/route';

const ASIG_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const CARD_ID = '33333333-3333-4333-8333-333333333333';
const REQ_ID = '44444444-4444-4444-8444-444444444444';

describe('Step 4 BFF BOLA regression tests', () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
    mockState.vectorCalls = [];
    mockState.fetchCalls = [];
    mockState.profiles.clear();
    mockState.asignaturas.clear();
    mockState.collaborators = [];
    mockState.documents.clear();
    mockState.cards.clear();
    mockState.changeRequests.clear();

    mockState.profiles.set('teacher-a', { id: 'teacher-a', tenant_id: 'tenant_a' });
    mockState.profiles.set('teacher-b', { id: 'teacher-b', tenant_id: 'tenant_a' });
    mockState.profiles.set('collab-1', { id: 'collab-1', tenant_id: 'tenant_a' });
    mockState.profiles.set('admin-1', { id: 'admin-1', tenant_id: 'tenant_a' });

    mockState.asignaturas.set(ASIG_ID, {
      id: ASIG_ID,
      tenant_id: 'tenant_a',
      slug: 'nutricion',
      nombre: 'Nutrición',
      owner_id: 'teacher-a',
    });
    mockState.collaborators.push({
      id: 'col-row-1',
      tenant_id: 'tenant_a',
      asignatura_id: ASIG_ID,
      user_id: 'collab-1',
    });
    mockState.documents.set(DOC_ID, {
      id: DOC_ID,
      nombre: 'Unidad 1',
      carpeta: 'nutricion',
      estado: 'publicado',
      s3_key: null,
      tenant_id: 'tenant_a',
      owner_id: 'teacher-a',
      asignatura_id: ASIG_ID,
    });
    mockState.cards.set(CARD_ID, {
      id: CARD_ID,
      documento_id: DOC_ID,
      tenant_id: 'tenant_a',
      owner_id: 'teacher-a',
      titulo: 'Glucosa',
      contenido: 'Contenido original',
      orden: 0,
    });
  });

  it('denies teacher_B from reading or mutating teacher_A document/cards (403)', async () => {
    mockState.session = { userId: 'teacher-b', email: 'b@t.test', role: 'teacher', approved: true };

    const getRes = await tarjetasGet(
      new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`)
    );
    expect(getRes.status).toBe(403);

    const renameRes = await documentsPost(
      new NextRequest('http://localhost/api/admin/documents', {
        method: 'POST',
        body: JSON.stringify({ action: 'rename_document', id: DOC_ID, newName: 'Hack' }),
      })
    );
    expect(renameRes.status).toBe(403);
  });

  it('allows collaborator to read and propose create/update, denies direct write/delete/approve (403)', async () => {
    mockState.session = { userId: 'collab-1', email: 'c@t.test', role: 'teacher', approved: true };

    const getRes = await tarjetasGet(
      new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`)
    );
    expect(getRes.status).toBe(200);

    const directWrite = await tarjetasPost(
      new NextRequest('http://localhost/api/admin/tarjetas', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_card',
          id: CARD_ID,
          fields: { titulo: 'Cambio directo' },
        }),
      })
    );
    expect(directWrite.status).toBe(403);

    const directDelete = await tarjetasPost(
      new NextRequest('http://localhost/api/admin/tarjetas', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete_card', id: CARD_ID }),
      })
    );
    expect(directDelete.status).toBe(403);

    const proposeRes = await changeRequestsPost(
      new NextRequest('http://localhost/api/admin/change-requests', {
        method: 'POST',
        body: JSON.stringify({
          action: 'propose',
          asignatura_id: ASIG_ID,
          change_action: 'create',
          target_type: 'card',
          target_id: null,
          proposed_payload: {
            documento_id: DOC_ID,
            titulo: 'Nueva propuesta',
            contenido: 'Texto propuesto',
          },
        }),
      })
    );
    expect(proposeRes.status).toBe(201);
    const propJson = await proposeRes.json();
    expect(propJson.request.status).toBe('pending');
    expect(propJson.request.owner_id).toBe('teacher-a');
    expect(propJson.request.requester_id).toBe('collab-1');

    const selfApprove = await changeRequestsPost(
      new NextRequest('http://localhost/api/admin/change-requests', {
        method: 'POST',
        body: JSON.stringify({ action: 'approve', id: propJson.request.id }),
      })
    );
    expect(selfApprove.status).toBe(403);
  });

  it('admin approves proposal preserving real owner_id and propagating tenant_id/owner_id/actor_user_id to Qdrant', async () => {
    mockState.changeRequests.set(REQ_ID, {
      id: REQ_ID,
      tenant_id: 'tenant_a',
      asignatura_id: ASIG_ID,
      requester_id: 'collab-1',
      owner_id: 'teacher-a',
      action: 'update',
      target_type: 'card',
      target_id: CARD_ID,
      proposed_payload: { titulo: 'Glucosa aprobada' },
      status: 'pending',
    });

    mockState.session = { userId: 'admin-1', email: 'admin@t.test', role: 'admin', approved: true };

    const approveRes = await changeRequestsPost(
      new NextRequest('http://localhost/api/admin/change-requests', {
        method: 'POST',
        body: JSON.stringify({ action: 'approve', id: REQ_ID }),
      })
    );
    expect(approveRes.status).toBe(200);
    const approvedJson = await approveRes.json();
    expect(approvedJson.request.status).toBe('approved');
    expect(approvedJson.applied.owner_id).toBe('teacher-a');

    expect(mockState.vectorCalls).toHaveLength(1);
    expect(mockState.vectorCalls[0].path).toBe('/api/vector/index-document');
    expect(mockState.vectorCalls[0].body.tenant_id).toBe('tenant_a');
    expect(mockState.vectorCalls[0].body.owner_id).toBe('teacher-a');
    expect(mockState.vectorCalls[0].body.asignatura_id).toBe(ASIG_ID);
    expect(mockState.vectorCalls[0].body.actor_user_id).toBe('admin-1');
  });

  it('/api/cerebro rejects spoofed tenant_id (.strict) and always sends session tenant_id', async () => {
    mockState.session = { userId: 'teacher-a', email: 'a@t.test', role: 'teacher', approved: true };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      mockState.fetchCalls.push({
        url: String(url),
        body: JSON.parse(String(init?.body || '{}')),
      });
      return new Response(JSON.stringify({ response: 'ok' }), { status: 200 });
    });

    const spoofedRes = await cerebroPost(
      new NextRequest('http://localhost/api/cerebro', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'glucosa',
          tenant_id: 'evil_tenant',
          tenantId: 'evil_tenant',
        }),
      })
    );
    expect(spoofedRes.status).toBe(400);
    expect(mockState.fetchCalls).toHaveLength(0);

    const validRes = await cerebroPost(
      new NextRequest('http://localhost/api/cerebro', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'glucosa' }),
      })
    );
    fetchSpy.mockRestore();

    expect(validRes.status).toBe(200);
    expect(mockState.fetchCalls).toHaveLength(1);
    expect(mockState.fetchCalls[0].body.tenant_id).toBe('tenant_a');
  });
});
