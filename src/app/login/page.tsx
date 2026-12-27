import Link from 'next/link';
import { ArrowRight, GraduationCap, ShieldCheck } from 'lucide-react';
import { buildNextQuery } from '@/lib/auth/redirect';

export const dynamic = 'force-dynamic';

interface LoginSelectorPageProps {
  searchParams: Promise<{ next?: string; error?: string }>;
}

const ERROR_MESSAGES: Record<string, string> = {
  'auth-failed': 'No se pudo completar la verificación de acceso.',
  pending_approval: 'Tu cuenta está pendiente de aprobación manual.',
  unauthorized: 'Tu cuenta no tiene permisos para acceder a esa sección.',
  demo_disabled: 'El acceso Demo Alumno está deshabilitado.',
};

export default async function LoginSelectorPage({ searchParams }: LoginSelectorPageProps) {
  const params = await searchParams;
  const nextQuery = buildNextQuery(params.next);
  const errorMessage = params.error ? ERROR_MESSAGES[params.error] : null;

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#f6fbf9]">
      <div className="w-full max-w-2xl bg-white p-8 sm:p-10 rounded-3xl border border-emerald-100 shadow-xl shadow-emerald-900/5 space-y-8">
        <div className="text-center space-y-2">
          <Link
            href="/"
            className="w-12 h-12 bg-emerald-50 border border-emerald-100 text-2xl rounded-2xl flex items-center justify-center mx-auto shadow-sm"
          >
            🏺
          </Link>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            Acceso a Alquimia LMS
          </h1>
          <p className="text-sm text-slate-500">
            Elige tu portal para iniciar sesión o solicitar una cuenta verificada.
          </p>
        </div>

        {errorMessage && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-600 text-xs font-semibold rounded-xl text-center">
            {errorMessage}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Link
            href={`/login/alumno${nextQuery}`}
            className="group p-6 rounded-2xl border-2 border-emerald-100 bg-emerald-50/40 hover:border-emerald-400 hover:bg-emerald-50 transition-all flex flex-col justify-between gap-5"
          >
            <div className="space-y-3">
              <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
                <GraduationCap className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-black text-slate-900">Soy Alumno</h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Accede a tu temario, evaluaciones y progreso, o solicita acceso con aprobación manual.
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-emerald-700 group-hover:translate-x-0.5 transition-transform">
              Entrar como Alumno <ArrowRight className="w-4 h-4" />
            </span>
          </Link>

          <Link
            href={`/login/profesor${nextQuery}`}
            className="group p-6 rounded-2xl border-2 border-slate-200 bg-slate-50/60 hover:border-slate-800 hover:bg-slate-50 transition-all flex flex-col justify-between gap-5"
          >
            <div className="space-y-3">
              <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shadow-sm">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-black text-slate-900">Soy Profesor</h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Revisa, edita y publica unidades didácticas en el panel docente con cuenta aprobada.
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-slate-900 group-hover:translate-x-0.5 transition-transform">
              Entrar como Profesor <ArrowRight className="w-4 h-4" />
            </span>
          </Link>
        </div>

        <div className="text-center pt-2 border-t border-slate-100">
          <Link href="/" className="text-xs font-medium text-slate-500 hover:text-slate-800">
            ← Volver a la página principal
          </Link>
        </div>
      </div>
    </div>
  );
}
