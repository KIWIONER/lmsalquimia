import Link from 'next/link';
import { KeyRound } from 'lucide-react';
import ForgotPasswordForm from '@/components/auth/ForgotPasswordForm';

export default function ForgotPasswordPage() {
  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md mx-auto bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
            <KeyRound size={22} aria-hidden="true" />
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            ¿Olvidaste tu contraseña?
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Introduce tu correo y te enviaremos un enlace seguro para restablecerla.
          </p>
        </div>

        <ForgotPasswordForm />

        <div className="pt-4 border-t border-slate-100 text-center">
          <Link
            href="/login"
            className="text-xs font-bold text-slate-600 hover:text-slate-900 transition-colors"
          >
            ← Volver a iniciar sesión
          </Link>
        </div>
      </div>
    </main>
  );
}
