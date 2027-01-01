import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MIN_PASSWORD_LENGTH,
  mapPasswordUpdateErrorToSpanish,
  validateNewPassword,
} from '@/lib/auth/passwordValidation';

const mockExchangeCodeForSession = vi.fn();
const mockVerifyOtp = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
      verifyOtp: mockVerifyOtp,
    },
  }),
}));

describe('/auth/callback redirect behavior for invite/recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirige type=invite verificado a /auth/set-password preservando next sanitizado', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ error: null });
    const { GET } = await import('@/app/auth/callback/route');

    const res = await GET(
      new Request(
        'https://lmsalquimia.vercel.app/auth/callback?token_hash=tok-inv&type=invite&next=/dashboard'
      )
    );

    expect(mockVerifyOtp).toHaveBeenCalledWith({
      token_hash: 'tok-inv',
      type: 'invite',
    });
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://lmsalquimia.vercel.app/auth/set-password?next=%2Fdashboard'
    );
  });

  it('redirige type=recovery verificado a /auth/set-password y neutraliza open-redirect en next', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ error: null });
    const { GET } = await import('@/app/auth/callback/route');

    const res = await GET(
      new Request(
        'https://lmsalquimia.vercel.app/auth/callback?token_hash=tok-rec&type=recovery&next=//evil.example'
      )
    );

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://lmsalquimia.vercel.app/auth/set-password?next=%2Fdashboard'
    );
  });

  it('mantiene el flujo directo para type=magiclink y PKCE code', async () => {
    mockVerifyOtp.mockResolvedValueOnce({ error: null });
    mockExchangeCodeForSession.mockResolvedValueOnce({ error: null });
    const { GET } = await import('@/app/auth/callback/route');

    const resMagic = await GET(
      new Request(
        'https://lmsalquimia.vercel.app/auth/callback?token_hash=tok-ml&type=magiclink&next=/biblioteca'
      )
    );
    expect(resMagic.headers.get('location')).toBe('https://lmsalquimia.vercel.app/biblioteca');

    const resCode = await GET(
      new Request('https://lmsalquimia.vercel.app/auth/callback?code=pkce-123&next=/dashboard')
    );
    expect(resCode.headers.get('location')).toBe('https://lmsalquimia.vercel.app/dashboard');
  });
});

describe('validateNewPassword y mapPasswordUpdateErrorToSpanish', () => {
  it('valida longitud mínima y coincidencia de contraseñas', () => {
    expect(validateNewPassword('', '')).toBeTruthy();
    expect(validateNewPassword('1234', '1234')).toContain(String(MIN_PASSWORD_LENGTH));
    expect(validateNewPassword('Segura1234', 'Otra1234')).toBe('Las contraseñas no coinciden.');
    expect(validateNewPassword('Segura1234', 'Segura1234')).toBeNull();
  });

  it('mapea errores de Supabase Auth al español sin filtrar internals', () => {
    expect(mapPasswordUpdateErrorToSpanish('New password should be different from the old password')).toContain(
      'diferente'
    );
    expect(mapPasswordUpdateErrorToSpanish('rate limit exceeded')).toContain('intentos');
    expect(mapPasswordUpdateErrorToSpanish('unexpected raw db detail')).toBe(
      'No se pudo guardar la contraseña. Inténtalo de nuevo.'
    );
  });
});
