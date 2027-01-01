import { redirect } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { sanitizeCallbackNextPath } from '@/lib/auth/redirect';
import SetPasswordForm from '@/components/auth/SetPasswordForm';

export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const safeNext = sanitizeCallbackNextPath(params.next);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?error=auth-failed');
  }

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md mx-auto bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
            <KeyRound size={22} aria-hidden="true" />
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Crea tu contraseña
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Define una contraseña para acceder directamente a Alquimia LMS en tus próximos inicios
            de sesión.
          </p>
        </div>

        <SetPasswordForm mode="onboarding" nextPath={safeNext} />
      </div>
    </main>
  );
}
