import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import {
  buildCardPasoId,
  canAdvancePastCard,
  readCompletedCardIds,
  saveCardCompletion,
} from '@/lib/domain/lessonProgress';
import { canRoleAccessPath, findRouteRule } from '@/lib/auth/routePermissions';
import { extractOcrBadgeInfo, formatOcrBadgeTooltip } from '@/lib/domain/ocrQuality';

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

import { GET as getStudentsProgress } from '@/app/api/admin/students/progress/route';

function createCardMockSupabase(options?: {
  insertError?: { code?: string; message?: string } | null;
  selectRows?: Array<{ paso_id: string }>;
}) {
  const insert = vi.fn().mockResolvedValue({ error: options?.insertError ?? null });
  const eq = vi.fn();
  const selectResult = Promise.resolve({ data: options?.selectRows ?? [], error: null });
  const chain = { eq };
  eq.mockImplementation(() => (eq.mock.calls.length === 2 ? selectResult : chain));
  const select = vi.fn(() => chain);
  const from = vi.fn(() => ({ insert, select }));
  const schema = vi.fn(() => ({ from }));
  return {
    client: { schema } as unknown as SupabaseClient,
    spies: { schema, from, insert, select, eq },
  };
}

describe('PR 5A · Bloqueo blando de minicuestionario por tarjeta', () => {
  it('bloquea avance si requireQuizToAdvance=true y faltan preguntas por responder', () => {
    expect(
      canAdvancePastCard({
        requireQuizToAdvance: true,
        isCardCompleted: false,
        answeredCount: 0,
        totalQuestions: 2,
      })
    ).toBe(false);

    expect(
      canAdvancePastCard({
        requireQuizToAdvance: true,
        isCardCompleted: false,
        answeredCount: 1,
        totalQuestions: 2,
      })
    ).toBe(false);
  });

  it('desbloquea avance al responder todas las preguntas o si requireQuizToAdvance=false', () => {
    expect(
      canAdvancePastCard({
        requireQuizToAdvance: true,
        isCardCompleted: false,
        answeredCount: 2,
        totalQuestions: 2,
      })
    ).toBe(true);

    expect(
      canAdvancePastCard({
        requireQuizToAdvance: false,
        isCardCompleted: false,
        answeredCount: 0,
        totalQuestions: 3,
      })
    ).toBe(true);

    expect(
      canAdvancePastCard({
        requireQuizToAdvance: true,
        isCardCompleted: true,
        answeredCount: 0,
        totalQuestions: 3,
      })
    ).toBe(true);
  });

  it('persiste card:<id> de forma idempotente (23505) y filtra en lectura', async () => {
    const { client, spies } = createCardMockSupabase({
      insertError: { code: '23505', message: 'duplicate' },
    });

    const res = await saveCardCompletion(client, {
      userId: 'student-1',
      unidad: 'doc-1',
      cardId: 'card-42',
    });
    expect(res).toEqual({ ok: true });
    expect(spies.insert).toHaveBeenCalledWith({
      user_id: 'student-1',
      unidad: 'doc-1',
      paso_id: buildCardPasoId('card-42'),
    });

    const reader = createCardMockSupabase({
      selectRows: [
        { paso_id: 'unit_complete' },
        { paso_id: 'card:c1' },
        { paso_id: 'card:c2' },
      ],
    });
    expect(
      await readCompletedCardIds(reader.client, { userId: 'student-1', unidad: 'doc-1' })
    ).toEqual(['c1', 'c2']);
  });

  it('CardMiniQuiz muestra explicación inmediata y opción de reintento', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/lesson/components/CardMiniQuiz.tsx'),
      'utf8'
    );
    expect(source).toContain('Explicación:');
    expect(source).toContain('Reintentar');
    expect(source).toContain('onAllAnswered(cardId)');
  });
});

describe('PR 5A · Permisos de ruta /admin/alumnos', () => {
  it('está registrada en routePermissions y restringida a teacher/admin', () => {
    const rule = findRouteRule('/admin/alumnos');
    expect(rule?.prefix).toBe('/admin/alumnos');
    expect(canRoleAccessPath('/admin/alumnos', 'teacher')).toBe(true);
    expect(canRoleAccessPath('/admin/alumnos', 'admin')).toBe(true);
    expect(canRoleAccessPath('/admin/alumnos', 'student')).toBe(false);
    expect(canRoleAccessPath('/admin/alumnos', null)).toBe(false);
  });
});

describe('PR 5A · Aislamiento multi-tenant en GET /api/admin/students/progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeReq() {
    return new NextRequest('http://localhost:3000/api/admin/students/progress');
  }

  it('devuelve 401 sin sesión válida', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const res = await getStudentsProgress(makeReq());
    expect(res.status).toBe(401);
  });

  it('devuelve 403 para rol student', async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'stu-1',
          email: 'stu@test.com',
          app_metadata: { role: 'student', approved: true },
        },
      },
    });
    const res = await getStudentsProgress(makeReq());
    expect(res.status).toBe(403);
  });

  it('devuelve 403 fail-closed si el docente no tiene tenant_id válido', async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'teacher-no-tenant',
          email: 't@test.com',
          app_metadata: { role: 'teacher', approved: true },
        },
      },
    });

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

    const res = await getStudentsProgress(makeReq());
    expect(res.status).toBe(403);
  });

  it('aísla estrictamente alumnos y progreso por tenant_id', async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: 'teacher-a',
          email: 'teacher@a.test',
          app_metadata: { role: 'teacher', approved: true },
        },
      },
    });

    const tenantFilters: Array<{ table: string; field: string; value: unknown }> = [];

    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: (schemaName: string) => ({
        from: (table: string) => {
          if (schemaName === 'lmsalquimia' && table === 'profiles') {
            return {
              select: (cols: string) => {
                if (cols === 'tenant_id') {
                  return {
                    eq: () => ({
                      maybeSingle: async () => ({ data: { tenant_id: 'tenant-a' }, error: null }),
                    }),
                  };
                }
                const state: { tenant?: string } = {};
                const chain = {
                  eq: (col: string, val: unknown) => {
                    tenantFilters.push({ table, field: col, value: val });
                    if (col === 'tenant_id') state.tenant = String(val);
                    return chain;
                  },
                  order: async () => ({
                    data: [
                      {
                        id: 'stu-a1',
                        email: 'ana@a.test',
                        full_name: 'Ana A',
                        tenant_id: 'tenant-a',
                      },
                      {
                        id: 'stu-b1',
                        email: 'bob@b.test',
                        full_name: 'Bob B',
                        tenant_id: 'tenant-b',
                      },
                    ].filter((r) => r.tenant_id === state.tenant),
                    error: null,
                  }),
                };
                return chain;
              },
            };
          }

          if (schemaName === 'nutricionista' && table === 'documentos') {
            const chain = {
              eq: (col: string, val: unknown) => {
                tenantFilters.push({ table, field: col, value: val });
                if (col === 'estado') {
                  return Promise.resolve({
                    data: [
                      { id: 'doc-a1', nombre: 'UD1 Nutrición', carpeta: 'nutricion' },
                      { id: 'doc-a2', nombre: 'UD2 Vitaminas', carpeta: 'nutricion' },
                    ],
                    error: null,
                  });
                }
                return chain;
              },
            };
            return { select: () => chain };
          }

          if (schemaName === 'nutricionista' && table === 'pasos_completados') {
            let requestedIds: string[] = [];
            const chain = {
              in: (_col: string, ids: string[]) => {
                requestedIds = ids;
                return chain;
              },
              eq: () => chain,
              order: async () => ({
                data: [
                  {
                    user_id: 'stu-a1',
                    unidad: 'doc-a1',
                    paso_id: 'unit_complete',
                    completed_at: '2026-12-30T10:00:00Z',
                  },
                  {
                    user_id: 'stu-b1',
                    unidad: 'doc-b1',
                    paso_id: 'unit_complete',
                    completed_at: '2026-12-30T12:00:00Z',
                  },
                ].filter((r) => requestedIds.includes(r.user_id)),
                error: null,
              }),
            };
            return { select: () => chain };
          }

          throw new Error(`Unexpected query: ${schemaName}.${table}`);
        },
      }),
    });

    const res = await getStudentsProgress(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.tenant_id).toBe('tenant-a');
    expect(body.total_units).toBe(2);
    expect(body.students).toHaveLength(1);
    expect(body.students[0]).toMatchObject({
      user_id: 'stu-a1',
      full_name: 'Ana A',
      completed_units: 1,
      total_units: 2,
      progress_percent: 50,
      status: 'in_progress',
    });
    expect(
      tenantFilters.some((f) => f.table === 'profiles' && f.field === 'tenant_id' && f.value === 'tenant-a')
    ).toBe(true);
    expect(
      tenantFilters.some((f) => f.table === 'documentos' && f.field === 'tenant_id' && f.value === 'tenant-a')
    ).toBe(true);
  });
});

describe('PR 5A · Badge "Revisar OCR" en /admin', () => {
  it('solo marca needsReview=true cuando ocr_needs_review === true', () => {
    expect(extractOcrBadgeInfo(null).needsReview).toBe(false);
    expect(extractOcrBadgeInfo({ ocr_needs_review: false }).needsReview).toBe(false);
    expect(
      extractOcrBadgeInfo({
        review_notes: {
          ocr_needs_review: true,
          ocr_quality_score: 0.42,
          ocr_reasons: ['high_symbol_ratio', 'inline_caps_anomaly'],
        },
      })
    ).toEqual({
      needsReview: true,
      score: 0.42,
      reasons: ['high_symbol_ratio', 'inline_caps_anomaly'],
    });
  });

  it('formatea tooltip accesible con score y motivos', () => {
    const text = formatOcrBadgeTooltip({
      needsReview: true,
      score: 0.55,
      reasons: ['truncated_words'],
    });
    expect(text).toContain('55%');
    expect(text).toContain('truncated_words');
  });

  it('SortableCard y DocItem muestran "Revisar OCR" condicionado a extractOcrBadgeInfo', () => {
    const sortableSrc = readFileSync(
      resolve(process.cwd(), 'src/components/admin/editor/SortableCard.tsx'),
      'utf8'
    );
    const docItemSrc = readFileSync(
      resolve(process.cwd(), 'src/components/admin/editor/DocItem.tsx'),
      'utf8'
    );
    expect(sortableSrc).toContain('extractOcrBadgeInfo');
    expect(sortableSrc).toContain('if (!ocr.needsReview) return null;');
    expect(sortableSrc).toContain('Revisar OCR');
    expect(docItemSrc).toContain('extractOcrBadgeInfo');
    expect(docItemSrc).toContain('if (!ocr.needsReview) return null;');
    expect(docItemSrc).toContain('Revisar OCR');
  });
});
