import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as cerebroPost } from '../app/api/cerebro/route';
import { GET as storageViewGet } from '../app/api/storage/view/route';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Mock de Supabase sin sesión activa
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
    },
  })),
}));

describe('Security hardening suite — Alquimia LMS', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 1. Manipulación de cookie de sesión de administrador (forged token)
  it('1. rechaza una cookie alquimia_admin_session manipulada con 401', async () => {
    const req = new NextRequest('http://localhost:3000/api/cerebro', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: 'alquimia_admin_session=token_falso.firma_invalida',
      },
      body: JSON.stringify({ query: 'ping' }),
    });

    const res = await cerebroPost(req);
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  // 2. Payload sobredimensionado sin sesión (defensa frente a consumo excesivo)
  it('2. corta con 401 un payload de gran tamaño en /api/cerebro antes de procesarlo', async () => {
    const hugeText = 'a'.repeat(100_000);
    const req = new NextRequest('http://localhost:3000/api/cerebro', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: hugeText }),
    });

    const res = await cerebroPost(req);
    expect([401, 413]).toContain(res.status);
  });

  // 3. Content-Type inesperado sin sesión
  it('3. rechaza peticiones con Content-Type no JSON en /api/cerebro sin devolver 500', async () => {
    const req = new NextRequest('http://localhost:3000/api/cerebro', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'query=ping',
    });

    const res = await cerebroPost(req);
    expect([400, 401, 415]).toContain(res.status);
  });

  // 4. Parámetros ausentes o con doble codificación en /api/storage/view
  it('4. bloquea peticiones sin key o con prefijos/codificación anómala en /api/storage/view', async () => {
    const cases = [
      'http://localhost:3000/api/storage/view',
      'http://localhost:3000/api/storage/view?key=',
      'http://localhost:3000/api/storage/view?key=%252e%252e%252fenv',
      'http://localhost:3000/api/storage/view?key=uploads%5C..%5C..%5Csecret',
    ];

    for (const url of cases) {
      const req = new NextRequest(url);
      const res = await storageViewGet(req);
      expect([400, 401, 403]).toContain(res.status);
    }
  });

  // 5. Verificación estática de cabeceras de seguridad en next.config
  it('5. mantiene definidas las cabeceras de seguridad principales en next.config', () => {
    const candidates = ['next.config.mjs', 'next.config.ts', 'next.config.js'];
    const configPath = candidates
      .map((file) => resolve(process.cwd(), file))
      .find((fullPath) => existsSync(fullPath));

    expect(configPath).toBeDefined();
    const content = readFileSync(configPath!, 'utf8');

    expect(content).toContain('Content-Security-Policy');
    expect(content).toContain('Strict-Transport-Security');
    expect(content).toContain('X-Content-Type-Options');
    expect(content).toContain('X-Frame-Options');
    expect(content).toContain('Referrer-Policy');
    expect(content).toContain('Permissions-Policy');
  });
});