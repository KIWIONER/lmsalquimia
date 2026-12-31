'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import SidebarHierarchy from '@/components/SidebarHierarchy';
import ChatDrawer from '@/components/ChatDrawer';
import SidebarCollapseButton from '@/components/SidebarCollapseButton';
import BottomNavigation from '@/components/BottomNavigation';
import { createClient } from '@/lib/supabase/client';
import { canRoleAccessPath, type AppRole } from '@/lib/auth/routePermissions';
import { useUIStore } from '@/store/uiStore';
import { Lock, LogOut, Mail, User } from 'lucide-react';

interface NavLinkItem {
  name: string;
  href: string;
}

interface ActiveUser {
  email: string;
  role: AppRole;
}

const BASE_NAV_LINKS: NavLinkItem[] = [
  { name: 'Dashboard', href: '/dashboard' },
  { name: 'Planificación', href: '/planificacion' },
  { name: 'Calendario', href: '/calendario' },
  { name: 'Biblioteca', href: '/biblioteca' },
  { name: 'Evaluación', href: '/evaluacion' },
  { name: 'Historial', href: '/historial' },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/';
  const router = useRouter();
  const [activeUser, setActiveUser] = useState<ActiveUser | null>(null);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const setUserAuthState = useUIStore((state) => state.setUserAuthState);

  const isPublicPage =
    pathname === '/' ||
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname.startsWith('/auth');

  useEffect(() => {
    if (isPublicPage) {
      setActiveUser(null);
      setUserAuthState(null, false);
      return;
    }

    let cancelled = false;
    const supabase = createClient();

    supabase.auth
      .getUser()
      .then(({ data }) => {
        if (cancelled) return;
        const user = data?.user;
        if (user) {
          const rawRole = user.app_metadata?.role;
          const role: ActiveUser['role'] =
            rawRole === 'admin' || rawRole === 'teacher'
              ? rawRole
              : 'student';
          const approved = role === 'admin' || user.app_metadata?.approved === true;
          setActiveUser({ email: user.email || '', role });
          setUserAuthState(role, approved);
        } else {
          setActiveUser(null);
          setUserAuthState(null, false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setActiveUser(null);
        setUserAuthState(null, false);
      });

    return () => {
      cancelled = true;
    };
  }, [pathname, isPublicPage, setUserAuthState]);

  if (isPublicPage) {
    return <div className="min-h-screen bg-slate-50 flex flex-col">{children}</div>;
  }

  const isFullAdmin = activeUser?.role === 'admin';
  const hasPanelAccess = canRoleAccessPath('/admin', activeUser?.role ?? null);

  const navLinks = hasPanelAccess
    ? [
        ...BASE_NAV_LINKS,
        { name: 'Alumnos', href: '/admin/alumnos' },
        { name: 'Admin', href: '/admin' },
      ]
    : BASE_NAV_LINKS;

  const handleLogout = async () => {
    const supabase = createClient();
    await fetch('/api/admin/auth/logout', { method: 'POST' }).catch(() => {});
    await supabase.auth.signOut().catch(() => {});
    setActiveUser(null);
    setUserAuthState(null, false);
    router.push('/login');
    router.refresh();
  };

  return (
    <div className="h-screen overflow-hidden flex flex-col bg-slate-50">
      {/* Global Navbar Responsivo */}
      <nav className="h-16 border-b border-slate-200 bg-white flex items-center px-4 sm:px-6 justify-between shrink-0 z-50 shadow-sm relative">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-9 h-9 sm:w-10 sm:h-10 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-center text-xl sm:text-2xl shadow-sm">
            🏺
          </div>
          <span className="font-bold text-lg sm:text-xl tracking-tight text-slate-800 italic">
            Alquimia <span className="text-medical-green-500 not-italic">LMS</span>
          </span>
        </Link>

        <div className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-500">
          {navLinks.map((link) => {
            const isLocked = !canRoleAccessPath(link.href, activeUser?.role ?? null);
            return isLocked ? (
              <span
                key={link.href}
                aria-disabled="true"
                title="Disponible solo para administradores"
                className="inline-flex items-center gap-1.5 text-slate-300 cursor-not-allowed select-none py-2"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                {link.name}
              </span>
            ) : (
              <Link
                key={link.href}
                href={link.href}
                className="hover:text-medical-green-600 transition-all relative py-2"
              >
                {link.name}
              </Link>
            );
          })}
        </div>

        <div className="flex items-center gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3">
            {activeUser && (
              <div className="hidden sm:flex flex-col items-end">
                <span className="text-[10px] text-slate-400 font-bold uppercase">
                  {isFullAdmin
                    ? 'Administrador'
                    : activeUser.role === 'teacher'
                      ? 'Docente'
                      : 'Alumno'}
                </span>
                <span className="text-xs font-semibold text-slate-900">
                  {activeUser.email}
                </span>
              </div>
            )}
            {activeUser ? (
              <button
                type="button"
                onClick={handleLogout}
                className="px-2.5 sm:px-3 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-lg hover:bg-red-600 transition-all touch-target"
              >
                Salir
              </button>
            ) : (
              <Link
                href="/login"
                className="px-2.5 sm:px-3 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-lg hover:bg-slate-800 transition-all touch-target"
              >
                Acceso
              </Link>
            )}
          </div>
          {activeUser ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setAvatarMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={avatarMenuOpen}
                aria-label="Menú de cuenta"
                className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center text-slate-600 hover:border-medical-green-400 hover:bg-slate-50 transition-all shrink-0"
              >
                <User className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
              </button>

              {avatarMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setAvatarMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="menu"
                    aria-label="Opciones de cuenta"
                    className="absolute right-0 mt-2 w-56 bg-white border border-slate-200 rounded-2xl shadow-xl z-50 p-1.5 space-y-0.5"
                  >
                    <div className="px-3 py-2 border-b border-slate-100 mb-1">
                      <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                        {isFullAdmin
                          ? 'Administrador'
                          : activeUser.role === 'teacher'
                            ? 'Profesor'
                            : 'Estudiante'}
                      </p>
                      <p className="text-xs font-semibold text-slate-800 truncate">
                        {activeUser.email}
                      </p>
                    </div>
                    <Link
                      href="/perfil"
                      role="menuitem"
                      onClick={() => setAvatarMenuOpen(false)}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <User className="w-4 h-4 text-slate-400" aria-hidden="true" />
                      Mi perfil
                    </Link>
                    <Link
                      href="/perfil?tab=notificaciones"
                      role="menuitem"
                      onClick={() => setAvatarMenuOpen(false)}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <Mail className="w-4 h-4 text-slate-400" aria-hidden="true" />
                      Correo de avisos
                    </Link>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAvatarMenuOpen(false);
                        void handleLogout();
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-rose-700 hover:bg-rose-50 text-left"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" />
                      Cerrar sesión
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center text-slate-400 shrink-0">
              <User className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </div>
          )}
        </div>
      </nav>

      {/* 3-Pane Layout */}
      <main className="flex flex-1 overflow-hidden pb-16 md:pb-0">
        <aside
          id="primary-sidebar"
          className="hidden md:flex w-[360px] shrink-0 z-40 shadow-xl shadow-slate-200/50 bg-white flex-col relative transition-all duration-500 ease-in-out overflow-visible"
        >
          <SidebarCollapseButton />
          <SidebarHierarchy />
        </aside>

        <section className="flex-1 bg-slate-50 flex flex-col overflow-y-auto relative min-w-0">
          {children}
        </section>

        <ChatDrawer />
      </main>

      <BottomNavigation />
    </div>
  );
}
