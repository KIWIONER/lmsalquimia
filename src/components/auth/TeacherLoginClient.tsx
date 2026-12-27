'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { extractRoleFromSupabaseUser, isUserApproved } from '@/lib/auth/roles';
import { buildNextQuery, resolvePostLoginPath } from '@/lib/auth/redirect';
import { getErrorMessage } from '@/lib/shared/errors';
import AccessRequestForm from './AccessRequestForm';

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized: 'Esta cuenta no tiene permisos para acceder al portal docente.',
  pending_approval: 'Tu cuenta docente está pendiente de aprobación por el administrador.',
  'auth-failed': 'No se pudo completar la verificación de acceso.',
};

export default function TeacherLoginClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get('next');
  const queryError = searchParams.get('error');
  const initialTab = searchParams.get('tab') === 'request' ? 'request' : 'login';

  const [mode, setMode] = useState<'login' | 'request'>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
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

      if (role !== 'admin' && role !== 'teacher') {
        await supabase.auth.signOut().catch(() => {});
        throw new Error('Esta cuenta no tiene permisos para acceder al portal docente.');
      }

      if (role === 'teacher' && !approved) {
        await supabase.auth.signOut().catch(() => {});
        throw new Error('Tu cuenta docente está pendiente de aprobación por el administrador.');
      }

      const targetRoute = resolvePostLoginPath(role, rawNext);
      router.push(targetRoute);
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err) || 'Error en la autenticación docente.');
    } finally {
      setLoading(false);
    }
  };

  const nextQuery = buildNextQuery(rawNext);

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-950">
      <div className="w-full max-w-md bg-white p-8 rounded-3xl border border-slate-200 shadow-2xl space-y-6">
        <div className="text-center space-y-2">
          <Link
            href="/"
            className="w-12 h-12 bg-slate-900 text-emerald-400 rounded-2xl flex items-center justify-center mx-auto shadow-sm"
          >
            <ShieldCheck className="w-6 h-6" />
          </Link>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Portal Profesor
          </h1>
          <p className="text-xs text-slate-500">
            Acceso exclusivo para docentes aprobados y administración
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
            Solicitar acceso docente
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
                  Correo institucional
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="docente@lmsalquimia.com"
                  className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 transition-all"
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
                  className="w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm rounded-xl shadow-lg shadow-slate-900/20 transition-all disabled:opacity-50"
              >
                {loading ? 'Verificando permisos...' : 'Entrar al Panel Docente'}
              </button>
            </form>
          </>
        ) : (
          <AccessRequestForm
            requestedRole="teacher"
            onBackToLogin={() => setMode('login')}
          />
        )}

        <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <Link href="/" className="hover:text-slate-800 font-medium">
            ← Volver al inicio
          </Link>
          <Link
            href={`/login/alumno${nextQuery}`}
            className="text-emerald-700 hover:text-emerald-800 font-bold"
          >
            Acceso Alumno →
          </Link>
        </div>
      </div>
    </div>
  );
}
