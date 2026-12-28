import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const STUDENT_A = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'student-a@example.test',
  app_metadata: { role: 'student', approved: true },
};

const STUDENT_B = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'student-b@example.test',
  app_metadata: { role: 'student', approved: true },
};

const JOB_OWNED_BY_A = {
  id: 'aaaa1111-1111-4111-8111-111111111111',
  user_id: STUDENT_A.id,
  type: 'progress_report',
  status: 'completed',
  input_key: null,
  result_url: 'generated/reports/shared-slot/report-from-job-a.pdf',
  result_payload: { ok: true },
  error_message: null,
  attempts: 1,
  correlation_id: 'corr-a-1',
  created_at: '2026-12-27T00:00:00.000Z',
  updated_at: '2026-12-27T00:00:00.000Z',
};

const BUCKET = 'alquimia-test-bucket';

const DOCUMENTOS_DB = [
  {
    id: 'doc-pub-1',
    estado: 'publicado',
    url: `s3://${BUCKET}/uploads/pdfs/catalog/tema-publicado.pdf`,
  },
  {
    id: 'doc-draft-1',
    estado: 'borrador',
    url: `s3://${BUCKET}/uploads/pdfs/catalog/tema-borrador.pdf`,
  },
];

let activeUser: typeof STUDENT_A | typeof STUDENT_B | null = STUDENT_A;
const recordedEqFilters: Array<{ table: string; column: string; value: unknown }> = [];

function createMockSupabase() {
  const queryBuilder = (schemaName: string, table: string) => {
    const filters: Record<string, unknown> = {};
    let orClause = '';
    let inFilter: { column: string; values: unknown[] } | null = null;

    const resolveRow = () => {
      if (table === 'async_jobs') {
        const match = [JOB_OWNED_BY_A].find((row) => {
          if (filters.id !== undefined && row.id !== filters.id) return false;
          if (filters.user_id !== undefined && row.user_id !== filters.user_id) return false;
          if (filters.result_url !== undefined && row.result_url !== filters.result_url) return false;
          // Simula la política RLS async_jobs_select_own (auth.uid() = user_id)
          if (!activeUser || row.user_id !== activeUser.id) return false;
          return true;
        });
        return match ?? null;
      }

      if (schemaName === 'nutricionista' && table === 'documentos') {
        const match = DOCUMENTOS_DB.find((doc) => {
          if (filters.estado !== undefined && doc.estado !== filters.estado) return false;
          if (inFilter && inFilter.column === 'url') {
            if (!inFilter.values.includes(doc.url)) return false;
          }
          if (orClause) {
            const candidates = orClause
              .split(',')
              .map((part) => part.replace(/^url\.eq\./, ''));
            if (!candidates.includes(doc.url)) return false;
          }
          return true;
        });
        return match ?? null;
      }

      return null;
    };

    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        recordedEqFilters.push({ table, column, value });
        return chain;
      },
      or: (clause: string) => {
        orClause = clause;
        return chain;
      },
      in: (column: string, values: unknown[]) => {
        inFilter = { column, values };
        return chain;
      },
      limit: () => chain,
      single: async () => {
        const row = resolveRow();
        return row
          ? { data: row, error: null }
          : { data: null, error: { message: 'No rows found' } };
      },
      maybeSingle: async () => ({ data: resolveRow(), error: null }),
    };

    return chain;
  };

  return {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: activeUser },
        error: null,
      })),
    },
    from: (table: string) => queryBuilder('public', table),
    schema: (schemaName: string) => ({
      from: (table: string) => queryBuilder(schemaName, table),
    }),
  };
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => createMockSupabase()),
}));

vi.mock('@/lib/redis/rateLimiter', () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    remaining: 59,
    retryAfterSeconds: 0,
  })),
}));

vi.mock('@/lib/aws/clients', () => ({
  getS3BucketName: vi.fn(() => BUCKET),
  getS3Client: vi.fn(() => ({})),
}));

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(async (_client: unknown, cmd: { input?: { Key?: string } }) => {
    const key = cmd?.input?.Key ?? 'unknown.pdf';
    return `https://${BUCKET}.s3.eu-west-1.amazonaws.com/${key}?X-Amz-Signature=mock`;
  }),
}));

import { GET as jobGet } from '../app/api/jobs/[id]/route';
import { GET as storageViewGet } from '../app/api/storage/view/route';

describe('Aislamiento horizontal (IDOR) entre cuentas student A y B', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recordedEqFilters.length = 0;
    activeUser = STUDENT_A;
  });

  it('GET /api/jobs/[id]: Student A lee su propio job (200)', async () => {
    activeUser = STUDENT_A;
    const req = new NextRequest(`http://localhost:3100/api/jobs/${JOB_OWNED_BY_A.id}`);

    const res = await jobGet(req, { params: Promise.resolve({ id: JOB_OWNED_BY_A.id }) });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.job.id).toBe(JOB_OWNED_BY_A.id);
    expect(recordedEqFilters).toContainEqual({
      table: 'async_jobs',
      column: 'user_id',
      value: STUDENT_A.id,
    });
  });

  it('GET /api/jobs/[id]: Student B no puede leer el job de Student A (404)', async () => {
    activeUser = STUDENT_B;
    const req = new NextRequest(`http://localhost:3100/api/jobs/${JOB_OWNED_BY_A.id}`);

    const res = await jobGet(req, { params: Promise.resolve({ id: JOB_OWNED_BY_A.id }) });
    const body = await res.json();

    expect([403, 404]).toContain(res.status);
    expect(res.status).toBe(404);
    expect(body.job).toBeUndefined();
    expect(recordedEqFilters).toContainEqual({
      table: 'async_jobs',
      column: 'user_id',
      value: STUDENT_B.id,
    });
  });

  it('GET /api/storage/view: Student B no puede leer prefijos privados de Student A (403)', async () => {
    const privateKeysOfA = [
      `generated/reports/${STUDENT_A.id}/informe.pdf`,
      `generated/certificates/${STUDENT_A.id}/cert.pdf`,
      `uploads/pdfs/${STUDENT_A.id}/apuntes.pdf`,
    ];

    for (const key of privateKeysOfA) {
      activeUser = STUDENT_A;
      const resA = await storageViewGet(
        new NextRequest(`http://localhost:3100/api/storage/view?key=${encodeURIComponent(key)}`)
      );
      expect(resA.status).toBe(307);

      activeUser = STUDENT_B;
      const resB = await storageViewGet(
        new NextRequest(`http://localhost:3100/api/storage/view?key=${encodeURIComponent(key)}`)
      );
      expect(resB.status).toBe(403);
      expect(resB.headers.get('location')).toBeNull();
    }
  });

  it('GET /api/storage/view: Student B no puede leer el result_url del job de Student A (403)', async () => {
    const key = JOB_OWNED_BY_A.result_url;

    activeUser = STUDENT_A;
    const resA = await storageViewGet(
      new NextRequest(`http://localhost:3100/api/storage/view?key=${encodeURIComponent(key)}`)
    );
    expect(resA.status).toBe(307);

    activeUser = STUDENT_B;
    const resB = await storageViewGet(
      new NextRequest(`http://localhost:3100/api/storage/view?key=${encodeURIComponent(key)}`)
    );
    expect(resB.status).toBe(403);
    expect(resB.headers.get('location')).toBeNull();
  });

  it('GET /api/storage/view: Student B lee documento publicado (307) pero no borrador (403)', async () => {
    activeUser = STUDENT_B;

    const pubRes = await storageViewGet(
      new NextRequest(
        `http://localhost:3100/api/storage/view?key=${encodeURIComponent(
          'uploads/pdfs/catalog/tema-publicado.pdf'
        )}`
      )
    );
    expect(pubRes.status).toBe(307);

    const draftRes = await storageViewGet(
      new NextRequest(
        `http://localhost:3100/api/storage/view?key=${encodeURIComponent(
          'uploads/pdfs/catalog/tema-borrador.pdf'
        )}`
      )
    );
    expect(draftRes.status).toBe(403);
    expect(draftRes.headers.get('location')).toBeNull();
  });
});
