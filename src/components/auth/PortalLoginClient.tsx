'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { GraduationCap, ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { extractRoleFromSupabaseUser, isUserApproved } from '@/lib/auth/roles';
import { buildNextQuery, resolvePostLoginPath } from '@/lib/auth/redirect';
import { getErrorMessage } from '@/lib/shared/errors';
import { mapAuthErrorToSpanish } from '@/lib/auth/authErrorMessages';
import AccessRequestForm from './AccessRequestForm';

export interface PortalLoginClientProps {
  role: 'student' | 'teacher';
}

const PORTAL_COPY = {
  student: {
    title: 'Portal Alumno',
    subtitle: 'Acceso formal con cuenta aprobada en Alquimia LMS',
    requestTab: 'Solicitar acceso',
    emailLabel: 'Correo electrónico',
    emailPlaceholder: 'alumno@email.com',
    submitIdle: 'Entrar como Alumno',
    submitLoading: 'Verificando...',
    switchHref: '/login/profesor',
    switchLabel: 'Acceso Profesor →',
    bgClass: 'bg-[#f6fbf9]',
    cardBorderClass: 'border-emerald-100 shadow-xl shadow-emerald-900/5',
    badgeClass: 'bg-emerald-50 border border-emerald-200 text-emerald-700',
    ringClass: 'focus:ring-emerald-500',
    buttonClass: 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/20',
    switchClass: 'text-slate-700 hover:text-emerald-700',
    errors: {
      pending_approval: 'Tu cuenta está pendiente de aprobación manual por el administrador.',
      unauthorized: 'Tu cuenta no tiene un rol válido para acceder a esa sección.',
      'auth-failed': 'No se pudo completar la verificación de acceso.',
    } as Record<string, string>,
  },
  teacher: {
    title: 'Portal Profesor',
    subtitle: 'Acceso exclusivo para docentes aprobados y administración',
    requestTab: 'Solicitar acceso docente',
    emailLabel: 'Correo institucional',
    emailPlaceholder: 'docente@lmsalquimia.com',
    submitIdle: 'Entrar al Panel Docente',
    submitLoading: 'Verificando permisos...',
    switchHref: '/login/alumno',
    switchLabel: 'Acceso Alumno →',
    bgClass: 'bg-slate-950',
    cardBorderClass: 'border-slate-200 shadow-2xl',
    badgeClass: 'bg-slate-900 text-emerald-400',
    ringClass: 'focus:ring-slate-900',
    buttonClass: 'bg-slate-900 hover:bg-slate-800 shadow-slate-900/20',
    switchClass: 'text-emerald-700 hover:text-emerald-800',
    errors: {
      unauthorized: 'Esta cuenta no tiene permisos para acceder al portal docente.',
      pending_approval: 'Tu cuenta docente está pendiente de aprobación por el administrador.',
      'auth-failed': 'No se pudo completar la verificación de acceso.',
    } as Record<string, string>,
  },
} as const;

export default function PortalLoginClient({ role }: PortalLoginClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get('next');
  const queryError = searchParams.get('error');
  const initialTab = searchParams.get('tab') === 'request' ? 'request' : 'login';

  const copy = PORTAL_COPY[role];
  const isTeacher = role === 'teacher';

  const [mode, setMode] = useState<'login' | 'request'>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    queryError ? copy.errors[queryError] || null : null
  );

  const supabase = createClient();
  const emailInputId = `${role}-login-email`;
  const passwordInputId = `${role}-login-password`;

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
        throw new Error(mapAuthErrorToSpanish(error?.message));
      }

      const userRole = extractRoleFromSupabaseUser(data.user);
      const approved = isUserApproved(data.user);

      if (isTeacher) {
        if (userRole !== 'admin' && userRole !== 'teacher') {
          await supabase.auth.signOut().catch(() => {});
          throw new Error('Esta cuenta no tiene permisos para acceder al portal docente.');
        }
        if (userRole === 'teacher' && !approved) {
          await supabase.auth.signOut().catch(() => {});
          throw new Error('Tu cuenta docente está pendiente de aprobación por el administrador.');
        }
      } else {
        if (!userRole) {
          await supabase.auth.signOut().catch(() => {});
          throw new Error('Esta cuenta no tiene un rol válido activo.');
        }
        if ((userRole === 'student' || userRole === 'teacher') && !approved) {
          await supabase.auth.signOut().catch(() => {});
          throw new Error('Tu cuenta está pendiente de aprobación manual por el administrador.');
        }
      }

      const targetRoute = resolvePostLoginPath(userRole, rawNext);
      router.push(targetRoute);
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(mapAuthErrorToSpanish(getErrorMessage(err)));
    } finally {
      setLoading(false);
    }
  };

  const nextQuery = buildNextQuery(rawNext);
  const Icon = isTeacher ? ShieldCheck : GraduationCap;

  return (
    <div className={`min-h-screen flex items-center justify-center p-6 ${copy.bgClass}`}>
      <div className={`w-full max-w-md bg-white p-8 rounded-3xl border space-y-6 ${copy.cardBorderClass}`}>
        <div className="text-center space-y-2">
          <Link
            href="/"
            aria-label="Volver al inicio"
            className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto shadow-sm ${copy.badgeClass}`}
          >
            <Icon className="w-6 h-6" aria-hidden="true" />
          </Link>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            {copy.title}
          </h1>
          <p className="text-xs text-slate-500">
            {copy.subtitle}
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
            {copy.requestTab}
          </button>
        </div>

        {mode === 'login' ? (
          <>
            {errorMsg && (
              <div
                role="alert"
                className="p-3 bg-rose-50 border border-rose-200 text-rose-600 text-xs font-semibold rounded-xl text-center"
              >
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label
                  htmlFor={emailInputId}
                  className="block text-xs font-bold text-slate-500 mb-1 uppercase tracking-wider"
                >
                  {copy.emailLabel}
                </label>
                <input
                  id={emailInputId}
                  type="email"
                  required
                  disabled={loading}
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={copy.emailPlaceholder}
                  className={`w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 transition-all disabled:opacity-60 ${copy.ringClass}`}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor={passwordInputId}
                    className="block text-xs font-bold text-slate-500 uppercase tracking-wider"
                  >
                    Contraseña
                  </label>
                  <Link
                    href="/auth/forgot-password"
                    className="text-xs font-semibold text-slate-500 hover:text-emerald-700 transition-colors"
                  >
                    ¿Olvidaste tu contraseña?
                  </Link>
                </div>
                <input
                  id={passwordInputId}
                  type="password"
                  required
                  disabled={loading}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className={`w-full px-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 transition-all disabled:opacity-60 ${copy.ringClass}`}
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className={`w-full py-3.5 text-white font-bold text-sm rounded-xl shadow-lg transition-all disabled:opacity-50 ${copy.buttonClass}`}
              >
                {loading ? copy.submitLoading : copy.submitIdle}
              </button>
            </form>
          </>
        ) : (
          <AccessRequestForm
            requestedRole={role}
            onBackToLogin={() => setMode('login')}
          />
        )}

        <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
          <Link href="/" className="hover:text-slate-800 font-medium">
            ← Volver al inicio
          </Link>
          <Link
            href={`${copy.switchHref}${nextQuery}`}
            className={`font-bold ${copy.switchClass}`}
          >
            {copy.switchLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}
