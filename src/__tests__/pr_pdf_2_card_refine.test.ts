import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRequireRole = vi.fn();
const mockResolveUserTenantId = vi.fn();
const mockAssertDocumentAccess = vi.fn();

vi.mock('@/lib/auth/sessionAuth', () => ({
  ADMIN_PANEL_ROLES: ['admin', 'teacher'],
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
}));

vi.mock('@/lib/auth/bola', () => ({
  resolveUserTenantId: (...args: unknown[]) => mockResolveUserTenantId(...args),
  assertDocumentAccess: (...args: unknown[]) => mockAssertDocumentAccess(...args),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({})),
}));

import { POST as refinePost } from '@/app/api/admin/cards/refine/route';

describe('PR-PDF-2 · /api/admin/cards/refine BFF', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
    process.env.CEREBRO_PY_URL = 'http://127.0.0.1:8155';
    process.env.ALQUIMIA_BACKEND_API_KEY = 'test-m2m-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('devuelve 401 si no hay sesión autorizada', async () => {
    mockRequireRole.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401 }),
    });

    const req = new NextRequest('http://localhost:3100/api/admin/cards/refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documento_id: 'doc-1',
        titulo: 'Tema 1',
        contenido: 'Contenido',
      }),
    });
    const res = await refinePost(req);
    expect(res.status).toBe(401);
  });

  it('rechaza 400 con campos extra o payload inválido (Zod strict)', async () => {
    mockRequireRole.mockResolvedValue({
      ok: true,
      session: { userId: 'teacher-1', role: 'teacher' },
    });

    const req = new NextRequest('http://localhost:3100/api/admin/cards/refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documento_id: 'doc-1',
        titulo: 'Tema 1',
        contenido: 'Contenido',
        extra: 'no-permitido',
      }),
    });
    const res = await refinePost(req);
    expect(res.status).toBe(400);
  });

  it('reenvía X-API-Key, X-Correlation-Id y tenant_id real tras validar acceso BOLA write', async () => {
    mockRequireRole.mockResolvedValue({
      ok: true,
      session: { userId: 'teacher-1', role: 'teacher' },
    });
    mockResolveUserTenantId.mockResolvedValue('tenant-a');
    mockAssertDocumentAccess.mockResolvedValue({
      ok: true,
      document: { id: 'doc-1', tenant_id: 'tenant-a', owner_id: 'teacher-1' },
    });

    let seenUrl = '';
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        seenUrl = url;
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        seenBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            success: true,
            titulo: '1. Pescados y leche',
            contenido: 'Contenido refinado con 120 mg.',
            verification: {
              diff_ok: true,
              missing_in_output: [],
              invented_in_output: [],
              errors: [],
              src_tables: 0,
              out_tables: 0,
              table_structure_preserved: true,
              language_is_spanish: true,
              language_retried: false,
              ocr_score_before: 0.7,
              ocr_score_after: 1.0,
              ocr_needs_review: false,
              needs_review: false,
              warnings: [],
            },
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
            latency_ms: 420,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const req = new NextRequest('http://localhost:3100/api/admin/cards/refine', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Correlation-Id': 'corr-bff-refine',
      },
      body: JSON.stringify({
        documento_id: 'doc-1',
        card_id: 'card-1',
        titulo: '1. Peixes e leite',
        contenido: 'O peixe e o leite con 120 mg.',
        action: 'translate_es',
      }),
    });
    const res = await refinePost(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(mockAssertDocumentAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: 'teacher-1' }),
      'tenant-a',
      'doc-1',
      'write'
    );
    expect(seenUrl).toBe('http://127.0.0.1:8155/api/cards/refine');
    expect(seenHeaders['X-API-Key']).toBe('test-m2m-key');
    expect(seenHeaders['X-Correlation-Id']).toBe('corr-bff-refine');
    expect(seenBody.tenant_id).toBe('tenant-a');
    expect(seenBody.user_id).toBe('teacher-1');
    expect(data.titulo).toBe('1. Pescados y leche');
    expect(data.correlation_id).toBe('corr-bff-refine');
  });

  it('useCardActions marca unsaved (no saved falso) al aplicar refinamiento y renombra onRefineCardWithIA', () => {
    const actionsSource = readFileSync(
      resolve(process.cwd(), 'src/components/admin/editor/hooks/useCardActions.ts'),
      'utf8'
    );
    const sortableSource = readFileSync(
      resolve(process.cwd(), 'src/components/admin/editor/SortableCard.tsx'),
      'utf8'
    );
    const paneSource = readFileSync(
      resolve(process.cwd(), 'src/components/admin/editor/components/CardPreviewPane.tsx'),
      'utf8'
    );

    expect(actionsSource).toContain('applyCardRefinementLocal');
    expect(actionsSource).toContain("setSaveStatus('unsaved')");
    const refineBlock = actionsSource.slice(actionsSource.indexOf('const applyCardRefinementLocal'));
    expect(refineBlock.slice(0, 700)).not.toContain("setSaveStatus('saved')");
    expect(sortableSource).toContain('onRefineCardWithIA');
    expect(sortableSource).not.toContain('onSplitIA');
    expect(paneSource).toContain('onRefineCardWithIA');
    expect(paneSource).not.toContain('onSplitIA');
  });
});
