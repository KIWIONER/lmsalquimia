import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

interface MatrixRow {
  caso: string;
  esperado: string;
  obtenido: string;
  ok: boolean;
}

const state = vi.hoisted(() => ({
  currentUser: null as null | {
    id: string;
    email: string;
    app_metadata: Record<string, unknown>;
  },
  profiles: new Map<string, { id: string; tenant_id: string }>(),
  asignaturas: new Map<
    string,
    { id: string; tenant_id: string; slug: string; nombre: string; owner_id: string }
  >(),
  collaborators: [] as Array<{
    id: string;
    tenant_id: string;
    asignatura_id: string;
    user_id: string;
  }>,
  documents: new Map<string, Record<string, unknown>>(),
  cards: new Map<string, Record<string, unknown>>(),
  changeRequests: new Map<string, Record<string, unknown>>(),
}));

function makeDb() {
  function fromTable(schema: string, table: string) {
    const eqFilters: Array<[string, unknown]> = [];
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: unknown = null;

    const rowsRef = (): Record<string, unknown>[] => {
      if (schema === 'lmsalquimia' && table === 'profiles') {
        return [...state.profiles.values()] as unknown as Record<string, unknown>[];
      }
      if (schema === 'nutricionista' && table === 'asignaturas') {
        return [...state.asignaturas.values()] as unknown as Record<string, unknown>[];
      }
      if (schema === 'nutricionista' && table === 'asignatura_collaborators') {
        return [...state.collaborators] as unknown as Record<string, unknown>[];
      }
      if (schema === 'nutricionista' && table === 'documentos') {
        return [...state.documents.values()];
      }
      if (schema === 'nutricionista' && table === 'tarjetas') {
        return [...state.cards.values()];
      }
      if (schema === 'nutricionista' && table === 'content_change_requests') {
        return [...state.changeRequests.values()];
      }
      return [];
    };

    const matches = (row: Record<string, unknown>) =>
      eqFilters.every(([col, val]) => row[col] === val);

    const exec = async () => {
      if (op === 'insert') {
        const list = Array.isArray(payload) ? payload : [payload];
        const inserted = list.map((r) => {
          const rec = { ...(r as Record<string, unknown>) };
          const id = typeof rec.id === 'string' && rec.id ? rec.id : randomUUID();
          rec.id = id;
          if (table === 'content_change_requests') state.changeRequests.set(id, rec);
          if (table === 'asignatura_collaborators') {
            state.collaborators.push(
              rec as (typeof state.collaborators)[number]
            );
          }
          if (table === 'documentos') state.documents.set(id, rec);
          if (table === 'tarjetas') state.cards.set(id, rec);
          if (table === 'asignaturas') {
            state.asignaturas.set(
              id,
              rec as {
                id: string;
                tenant_id: string;
                slug: string;
                nombre: string;
                owner_id: string;
              }
            );
          }
          return rec;
        });
        return { data: inserted, error: null };
      }

      if (op === 'update') {
        const matched = rowsRef().filter(matches);
        const updated = matched.map((row) => {
          const next = { ...row, ...(payload as Record<string, unknown>) };
          const id = String(next.id);
          if (table === 'content_change_requests') state.changeRequests.set(id, next);
          if (table === 'documentos') state.documents.set(id, next);
          if (table === 'tarjetas') state.cards.set(id, next);
          return next;
        });
        return { data: updated, error: null };
      }

      if (op === 'delete') {
        const matched = rowsRef().filter(matches);
        for (const row of matched) {
          const id = String(row.id);
          if (table === 'content_change_requests') state.changeRequests.delete(id);
          if (table === 'documentos') state.documents.delete(id);
          if (table === 'tarjetas') state.cards.delete(id);
          if (table === 'asignaturas') state.asignaturas.delete(id);
          if (table === 'asignatura_collaborators') {
            state.collaborators = state.collaborators.filter((c) => c.id !== id);
          }
        }
        return { data: matched, error: null };
      }

      return { data: rowsRef().filter(matches), error: null };
    };

    const builder = {
      select: () => builder,
      insert: (p: unknown) => {
        op = 'insert';
        payload = p;
        return builder;
      },
      update: (p: unknown) => {
        op = 'update';
        payload = p;
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (col: string, val: unknown) => {
        eqFilters.push([col, val]);
        return builder;
      },
      in: () => builder,
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: async () => {
        const res = await exec();
        return { data: (res.data as unknown[])[0] ?? null, error: null };
      },
      single: async () => {
        const res = await exec();
        return { data: (res.data as unknown[])[0] ?? null, error: null };
      },
      then: (resolve: (v: unknown) => unknown, reject: (r: unknown) => unknown) =>
        exec().then(resolve, reject),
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

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({ data: { user: state.currentUser }, error: null })),
    },
  })),
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: vi.fn(() => makeDb()),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => makeDb()),
}));

vi.mock('@/lib/shared/cerebroClient', async () => {
  const actual = await vi.importActual<typeof import('@/lib/shared/cerebroClient')>(
    '@/lib/shared/cerebroClient'
  );
  return {
    ...actual,
    callCerebroVector: vi.fn(async () => ({ ok: true, data: { indexed: 1 }, warning: null })),
  };
});

import { GET as documentsGet, POST as documentsPost } from '@/app/api/admin/documents/route';
import { GET as tarjetasGet } from '@/app/api/admin/tarjetas/route';
import {
  GET as changeRequestsGet,
  POST as changeRequestsPost,
} from '@/app/api/admin/change-requests/route';

const ASIG_ID = '11111111-1111-4111-8111-000000000001';
const DOC_ID = '22222222-2222-4222-8222-000000000001';
const CARD_ID = '33333333-3333-4333-8333-000000000001';
const COLLAB_ROW_ID = '44444444-4444-4444-8444-000000000001';

describe('BOLA / Auth regression matrix (ephemeral bola_test_ fixtures)', () => {
  const results: MatrixRow[] = [];

  afterAll(() => {
    // Cleanup ephemeral bola_test_ fixtures (mirrors finally block)
    state.changeRequests.clear();
    state.collaborators = [];
    state.cards.clear();
    state.documents.clear();
    state.asignaturas.clear();
    state.profiles.clear();
    state.currentUser = null;

    const lines = [
      '',
      '| CASO | ESPERADO | OBTENIDO | PASS/FAIL |',
      '| --- | --- | --- | --- |',
      ...results.map(
        (r) => `| ${r.caso} | ${r.esperado} | ${r.obtenido} | ${r.ok ? 'PASS' : 'FAIL'} |`
      ),
      '',
    ];
    console.log(lines.join('\n'));
  });

  it('executes full 8-case BOLA/auth matrix with cleanup', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'ephemeral-test-key';

    const teacherA = {
      id: 'bola_test_teacher_a',
      email: 'bola_a@test.local',
      app_metadata: { role: 'teacher', approved: true },
    };
    const teacherB = {
      id: 'bola_test_teacher_b',
      email: 'bola_b@test.local',
      app_metadata: { role: 'teacher', approved: true },
    };
    const studentApproved = {
      id: 'bola_test_student_ok',
      email: 'bola_s_ok@test.local',
      app_metadata: { role: 'student', approved: true },
    };
    const studentPending = {
      id: 'bola_test_student_pend',
      email: 'bola_s_pend@test.local',
      app_metadata: { role: 'student', approved: false },
    };
    const tenantOtherTeacher = {
      id: 'bola_test_tenant_other',
      email: 'bola_other@test.local',
      app_metadata: { role: 'teacher', approved: true },
    };

    try {
      // Seed ephemeral fixtures
      state.profiles.set(teacherA.id, { id: teacherA.id, tenant_id: 'default' });
      state.profiles.set(teacherB.id, { id: teacherB.id, tenant_id: 'default' });
      state.profiles.set(studentApproved.id, { id: studentApproved.id, tenant_id: 'default' });
      state.profiles.set(studentPending.id, { id: studentPending.id, tenant_id: 'default' });
      state.profiles.set(tenantOtherTeacher.id, {
        id: tenantOtherTeacher.id,
        tenant_id: 'bola_test_tenant_b',
      });

      state.asignaturas.set(ASIG_ID, {
        id: ASIG_ID,
        tenant_id: 'default',
        slug: 'bola_test_asig',
        nombre: 'bola_test_asig',
        owner_id: teacherA.id,
      });
      state.documents.set(DOC_ID, {
        id: DOC_ID,
        nombre: 'bola_test_doc',
        carpeta: 'bola_test_asig',
        estado: 'borrador',
        s3_key: null,
        tenant_id: 'default',
        owner_id: teacherA.id,
        asignatura_id: ASIG_ID,
      });
      state.cards.set(CARD_ID, {
        id: CARD_ID,
        documento_id: DOC_ID,
        tenant_id: 'default',
        owner_id: teacherA.id,
        titulo: 'bola_test_card',
        contenido: 'contenido',
        orden: 0,
      });

      // 1. Sin sesión / cookie inválida -> 401 en los 3 endpoints
      state.currentUser = null;
      const r1Docs = (
        await documentsGet(
          new NextRequest('http://localhost/api/admin/documents', {
            headers: { cookie: 'sb-invalid=bad' },
          })
        )
      ).status;
      const r1Cards = (
        await tarjetasGet(
          new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`, {
            headers: { cookie: 'sb-invalid=bad' },
          })
        )
      ).status;
      const r1Cr = (
        await changeRequestsGet(
          new NextRequest('http://localhost/api/admin/change-requests', {
            headers: { cookie: 'sb-invalid=bad' },
          })
        )
      ).status;
      results.push({
        caso: '1. Sin sesión / cookie inválida (3 endpoints)',
        esperado: '401 / 401 / 401',
        obtenido: `${r1Docs} / ${r1Cards} / ${r1Cr}`,
        ok: r1Docs === 401 && r1Cards === 401 && r1Cr === 401,
      });

      // 2. Rol student (aprobado -> 403, no aprobado -> 401)
      state.currentUser = studentApproved;
      const r2OkDocs = (
        await documentsGet(new NextRequest('http://localhost/api/admin/documents'))
      ).status;
      const r2OkCards = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      const r2OkCr = (
        await changeRequestsGet(new NextRequest('http://localhost/api/admin/change-requests'))
      ).status;

      state.currentUser = studentPending;
      const r2PendDocs = (
        await documentsGet(new NextRequest('http://localhost/api/admin/documents'))
      ).status;
      const r2PendCards = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      const r2PendCr = (
        await changeRequestsGet(new NextRequest('http://localhost/api/admin/change-requests'))
      ).status;
      results.push({
        caso: '2. Student aprobado / no aprobado (3 endpoints)',
        esperado: '403,403,403 / 401,401,401',
        obtenido: `${r2OkDocs},${r2OkCards},${r2OkCr} / ${r2PendDocs},${r2PendCards},${r2PendCr}`,
        ok:
          r2OkDocs === 403 &&
          r2OkCards === 403 &&
          r2OkCr === 403 &&
          r2PendDocs === 401 &&
          r2PendCards === 401 &&
          r2PendCr === 401,
      });

      // 3. teacher-b sin relación (BOLA-2) -> 403 GET tarjetas y POST rename_document
      state.currentUser = teacherB;
      const r3Get = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      const r3Ren = (
        await documentsPost(
          new NextRequest('http://localhost/api/admin/documents', {
            method: 'POST',
            body: JSON.stringify({
              action: 'rename_document',
              id: DOC_ID,
              newName: 'bola_test_hack',
            }),
          })
        )
      ).status;
      results.push({
        caso: '3. teacher-b sin relación (BOLA-2)',
        esperado: 'GET 403 / rename 403',
        obtenido: `GET ${r3Get} / rename ${r3Ren}`,
        ok: r3Get === 403 && r3Ren === 403,
      });

      // 4. teacher-b como colaborador (BOLA-3) -> 200 GET, 403 rename, 201 propose
      state.collaborators.push({
        id: COLLAB_ROW_ID,
        tenant_id: 'default',
        asignatura_id: ASIG_ID,
        user_id: teacherB.id,
      });
      const r4Get = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      const r4Ren = (
        await documentsPost(
          new NextRequest('http://localhost/api/admin/documents', {
            method: 'POST',
            body: JSON.stringify({
              action: 'rename_document',
              id: DOC_ID,
              newName: 'bola_test_direct_edit',
            }),
          })
        )
      ).status;
      const r4PropRes = await changeRequestsPost(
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
              titulo: 'bola_test_prop_card',
              contenido: 'Texto propuesto',
            },
          }),
        })
      );
      const propBody = await r4PropRes.json();
      const propId = String(propBody?.request?.id || '');
      results.push({
        caso: '4. teacher-b colaborador (BOLA-3)',
        esperado: 'GET 200 / rename 403 / propose 201',
        obtenido: `GET ${r4Get} / rename ${r4Ren} / propose ${r4PropRes.status}`,
        ok: r4Get === 200 && r4Ren === 403 && r4PropRes.status === 201 && Boolean(propId),
      });

      // 5. teacher-b intentando approve/reject propuesta ajena -> 403
      const r5Approve = (
        await changeRequestsPost(
          new NextRequest('http://localhost/api/admin/change-requests', {
            method: 'POST',
            body: JSON.stringify({ action: 'approve', id: propId }),
          })
        )
      ).status;
      const r5Reject = (
        await changeRequestsPost(
          new NextRequest('http://localhost/api/admin/change-requests', {
            method: 'POST',
            body: JSON.stringify({ action: 'reject', id: propId }),
          })
        )
      ).status;
      results.push({
        caso: '5. teacher-b approve/reject propuesta ajena',
        esperado: '403 / 403',
        obtenido: `${r5Approve} / ${r5Reject}`,
        ok: r5Approve === 403 && r5Reject === 403,
      });

      // 6. teacher-a (owner) aprobando propuesta -> 200 + reviewed_by + reviewed_at
      state.currentUser = teacherA;
      const r6Res = await changeRequestsPost(
        new NextRequest('http://localhost/api/admin/change-requests', {
          method: 'POST',
          body: JSON.stringify({ action: 'approve', id: propId }),
        })
      );
      const r6Body = await r6Res.json();
      const hasTrace =
        r6Body?.request?.reviewed_by === teacherA.id && Boolean(r6Body?.request?.reviewed_at);
      results.push({
        caso: '6. teacher-a (owner) approve + trazabilidad',
        esperado: '200 (reviewed_by & reviewed_at)',
        obtenido: `${r6Res.status} (trace=${hasTrace})`,
        ok: r6Res.status === 200 && hasTrace,
      });

      // 7. Revocación: borrar fila de asignatura_collaborators -> teacher-b vuelve a 403 inmediato
      state.collaborators = state.collaborators.filter((c) => c.id !== COLLAB_ROW_ID);
      state.currentUser = teacherB;
      const r7Get = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      results.push({
        caso: '7. Revocación inmediata de colaborador',
        esperado: 'GET 403',
        obtenido: `GET ${r7Get}`,
        ok: r7Get === 403,
      });

      // 8. Aislamiento multi-tenant: usuario con tenant_id != default -> 404/403
      state.currentUser = tenantOtherTeacher;
      const r8Get = (
        await tarjetasGet(new NextRequest(`http://localhost/api/admin/tarjetas?doc_id=${DOC_ID}`))
      ).status;
      const r8Ren = (
        await documentsPost(
          new NextRequest('http://localhost/api/admin/documents', {
            method: 'POST',
            body: JSON.stringify({
              action: 'rename_document',
              id: DOC_ID,
              newName: 'bola_test_cross_tenant',
            }),
          })
        )
      ).status;
      results.push({
        caso: '8. Aislamiento multi-tenant (tenant != default)',
        esperado: '404/403',
        obtenido: `GET ${r8Get} / rename ${r8Ren}`,
        ok: [403, 404].includes(r8Get) && [403, 404].includes(r8Ren),
      });

      expect(results.every((r) => r.ok)).toBe(true);
    } finally {
      state.changeRequests.clear();
      state.collaborators = [];
      state.cards.clear();
      state.documents.clear();
      state.asignaturas.clear();
      state.profiles.clear();
      state.currentUser = null;
    }
  });
});
