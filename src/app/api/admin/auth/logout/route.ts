import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST() {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut();
  } catch {
    // Ignorar errores de red al limpiar la sesión local
  }

  const response = NextResponse.json({ success: true, message: 'Sesión cerrada correctamente' });

  // Limpiar cualquier cookie legacy residual si existiese en navegadores antiguos
  response.cookies.set({
    name: 'alquimia_admin_session',
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  return response;
}
