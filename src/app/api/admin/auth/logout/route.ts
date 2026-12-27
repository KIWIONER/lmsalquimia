import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST() {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut();
  } catch {
    // Ignorar errores de red al limpiar la sesión local
  }

  return NextResponse.json({ success: true, message: 'Sesión cerrada correctamente' });
}
