'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { GraduationCap, Sparkles } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { extractRoleFromSupabaseUser, isUserApproved } from '@/lib/auth/roles';
import { buildNextQuery, resolvePostLoginPath } from '@/lib/auth/redirect';
import { getErrorMessage } from '@/lib/shared/errors';
import AccessRequestForm from './AccessRequestForm';

interface StudentLoginClientProps {
  allowDemoStudent: boolean;
}

const ERROR_MESSAGES: Record<string, string> = {
  pending_approval: 'Tu cuenta está pendiente de aprobación manual por el administrador.',
  unauthorized: 'Tu cuenta no tiene un rol válido para acceder a la plataforma.',
  demo_disabled: 'El acceso Demo Alumno está deshabilitado actualmente.',
  'auth-failed': 'No se pudo completar la verificación de acceso.',
};

export default function StudentLoginClient({ allowDemoStudent }: StudentLoginClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get('next');
  const queryError = searchParams.get('error');
  const initialTab = searchParams.get('tab') === 'request' ? 'request' : 'login';

  const [mode, setMode] = useState<'login' | 'request'>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    queryError ? ERROR_MESSAGES[queryError] || null : null
  );

  const supabase = createClient();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error || !data?.user) {
        throw new Error(error?.message || 'Credenciales incorrectas.');
      }

      const role = extractRoleFromSupabaseUser(data.user);
      const approved = isUserApproved(data.user);

      if (!role) {
        await supabase.auth.signOut().catch(() => {});
        throw new Error('Esta cuenta no tiene un rol válido activo.');
      }
      if (role === 'demo_student' && !allowDemoStudent) {
        await supabase.auth.signOut().catch(() => {});
        throw new Error('El acceso Demo Alumno está deshabilitado actualmente.');
      }
      if ((role === 'student' || role === 'teacher') && !approved) {
        await supabase.auth.signOut().catch(() => {});
        throw new Error('Tu cuenta está pendiente de aprobación manual por el administrador.');
      }

      const targetRoute = resolvePostLoginPath(role, rawNext);
      router.push(targetRoute);
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err) || 'Error en la autenticación.');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoStudent = async () => {
    setDemoLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/auth/demo-student', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rawNext ? { next: rawNext } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        redirectTo?: string;
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'No se pudo iniciar la sesión Demo Alumno.');
        return;
      }
      router.push(data.redirectTo || '/dashboard');
      router.refresh();
    } catch {
      setErrorMsg('No se pudo conectar con el servidor para iniciar la demo.');
    } finally {
      setDemoLoading(false);
    }
  };

  const nextQuery = buildNextQuery(rawNext);

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#f6fbf9]">
      <div className="w-full max-w-md bg-white p-8 rounded-3xl border border-emerald-100 shadow-xl shadow-emerald-900/5 space-y-6">
        <div className="text-center space-y-2">
          <Link
            href="/"
            className="w-12 h-12 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-2xl flex items-center justify-center mx-auto shadow-sm"
          >
            <GraduationCap className="w-6 h-6" />
          </Link>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Portal Alumno
          </h1>
          <p className="text-xs text-slate-500">
            Acceso formal con cuenta aprobada en Alquimia LMS
          </p>
        </div>

        <div className="grid grid-cols-2 p-1 rounded-2xl bg-slate-100 border border-slate-200/60">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setErrorMsg(null);
            }}
            className={`py-2 rounded-xl text-xs font-bold transition-all ${
              mode === 'login'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            Iniciar sesión
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('request');
              setErrorMsg(null);
            }}
            className={`py-2 rounded-xl text-xs font-bold transition-all ${
              mode === 'request'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            Solicitar acceso
          </button>
        </div>

        {mode === 'login' ? (
          <>
            {errorMsg && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-600 text-xs font-semibold rounded-xl text-center">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Correo electrónico
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alumno@email.com"
                  className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Contraseña
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={loading || demoLoading}
                className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl shadow-lg shadow-emerald-600/20 transition-all disabled:opacity-50"
              >
                {loading ? 'Verificando...' : 'Entrar como Alumno'}
              </button>
            </form>

            {allowDemoStudent && (
              <div className="pt-4 border-t border-slate-100 space-y-2.5">
                <button
                  type="button"
                  disabled={loading || demoLoading}
                  onClick={handleDemoStudent}
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 font-bold text-xs uppercase tracking-wider transition-all disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {demoLoading ? 'Iniciando Demo...' : 'Probar Demo Alumno'}
                </button>
                <p className="text-[11px] text-center text-slate-400">
                  Acceso limitado de solo lectura con cuota diaria controlada.
                </p>
              </div>
            )}
          </>
        ) : (
          <AccessRequestForm
            requestedRole="student"
            onBackToLogin={() => setMode('login')}
          />
        )}

        <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <Link href="/" className="hover:text-slate-800 font-medium">
            ← Volver al inicio
          </Link>
          <Link
            href={`/login/profesor${nextQuery}`}
            className="text-slate-700 hover:text-emerald-700 font-bold"
          >
            Acceso Profesor →
          </Link>
        </div>
      </div>
    </div>
  );
}
