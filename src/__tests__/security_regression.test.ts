import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as cerebroPost } from '../app/api/cerebro/route';
import { GET as storageViewGet } from '../app/api/storage/view/route';
import * as redirectHelpers from '@/lib/auth/redirect';

// Mock base de Supabase sin sesión activa
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
    },
  })),
}));

// Resuelve la función de sanitización exportada en src/lib/auth/redirect.ts
const getRedirectSanitizer = (): ((target: string | null | undefined) => string) => {
  const fn = (Object.values(redirectHelpers) as unknown[]).find(
    (value): value is (target: string | null | undefined) => string =>
      typeof value === 'function'
  );
  if (!fn) {
    throw new Error(
      'No se encontró ninguna función exportada en src/lib/auth/redirect.ts'
    );
  }
  return fn;
};

describe('Security regression suite — Alquimia LMS', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 1. Auth antes de validación en /api/cerebro (fail-closed)
  it('1. rechaza con 401 y no-store en /api/cerebro sin sesión aunque el body esté vacío', async () => {
    const req = new NextRequest('http://localhost:3000/api/cerebro', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const res = await cerebroPost(req);
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(JSON.stringify(body)).not.toContain('query'); // no filtra esquema
  });

  // 2. Open Redirect en callback de autenticación
  it('2. bloquea redirecciones externas o protocol-relative', () => {
    const sanitizeRedirect = getRedirectSanitizer();
    const malicious = [
      'https://example.com',
      '//example.com',
      '///example.com/dashboard',
      'javascript:alert(1)',
      '/\\example.com',
    ];

    for (const target of malicious) {
      const safe = sanitizeRedirect(target);
      expect(safe.startsWith('/')).toBe(true);
      expect(safe.startsWith('//')).toBe(false);
      expect(safe).not.toContain('example.com');
      expect(safe).not.toContain('javascript:');
    }
  });

  // 3. Acceso no autenticado en /api/storage/view
  it('3. bloquea lectura de archivos sin sesión en /api/storage/view', async () => {
    const req = new NextRequest(
      'http://localhost:3000/api/storage/view?key=uploads/pdfs/test.pdf'
    );

    const res = await storageViewGet(req);
    expect([401, 403]).toContain(res.status);
  });

  // 4. Path traversal en clave de almacenamiento
  it('4. rechaza rutas con traversal o prefijos no permitidos', async () => {
    const traversalKeys = [
      '../../etc/passwd',
      'uploads/pdfs/../../secrets.env',
      'private/admin/export.pdf',
    ];

    for (const key of traversalKeys) {
      const req = new NextRequest(
        `http://localhost:3000/api/storage/view?key=${encodeURIComponent(key)}`
      );
      const res = await storageViewGet(req);
      // Debe rechazar siempre con 400/401/403, nunca 200 ni 500
      expect([400, 401, 403]).toContain(res.status);
    }
  });

  // 5. Payload malformado sin sesión no debe provocar 500 ni filtrar stack trace
  it('5. maneja JSON inválido en /api/cerebro sin devolver 500 ni detalles internos', async () => {
    const req = new NextRequest('http://localhost:3000/api/cerebro', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{json-roto',
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toMatch(/SyntaxError|node_modules|at\s+\w+\s+\(/);
  });
});