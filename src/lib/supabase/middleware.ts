import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

const VALID_ROLES = new Set(['student', 'demo_student', 'teacher', 'admin']);
const ADMIN_PANEL_ROLES = new Set(['admin', 'teacher']);

const PROTECTED_APP_PREFIXES = [
  '/dashboard',
  '/biblioteca',
  '/calendario',
  '/planificacion',
  '/evaluacion',
  '/historial',
  '/leccion',
];

function extractRole(user: { app_metadata?: Record<string, unknown> | null } | null): string | null {
  if (!user) return null;
  const rawRole = user.app_metadata?.role;
  if (rawRole === undefined || rawRole === null) return 'student';
  if (typeof rawRole === 'string' && VALID_ROLES.has(rawRole)) return rawRole;
  return null;
}

function isApprovedAccess(
  user: { app_metadata?: Record<string, unknown> | null } | null,
  role: string | null
): boolean {
  if (!user || !role) return false;
  if (role === 'admin') return true;
  if (role === 'demo_student') return process.env.ALLOW_DEMO_STUDENT === 'true';
  return user.app_metadata?.approved === true;
}

function redirectTo(
  request: NextRequest,
  pathname: string,
  nextPath: string,
  errorCode?: string
): NextResponse {
  const target = request.nextUrl.clone();
  target.pathname = pathname;
  target.search = '';
  target.searchParams.set('next', nextPath);
  if (errorCode) {
    target.searchParams.set('error', errorCode);
  }
  return NextResponse.redirect(target, { status: 307 });
}

function isProtectedAppRoute(pathname: string): boolean {
  return PROTECTED_APP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const url = request.nextUrl.clone();

  // Las rutas API devuelven JSON 401/403/429 directamente desde cada handler
  if (
    url.pathname.startsWith('/api/admin') ||
    url.pathname.startsWith('/api/v1/integrations') ||
    url.pathname.startsWith('/api/auth/') ||
    url.pathname.startsWith('/api/access-requests')
  ) {
    return supabaseResponse;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://tu-proyecto.supabase.co';
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    'tu-anon-key-aqui';

  let authenticatedUser: { app_metadata?: Record<string, unknown> | null } | null = null;

  try {
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser();
    authenticatedUser = user;
  } catch {
    // En rutas públicas se ignora; en rutas protegidas se deniega abajo (fail-closed)
  }

  const nextPath = `${url.pathname}${url.search}`;
  const role = extractRole(authenticatedUser);
  const accessAllowed = isApprovedAccess(authenticatedUser, role);

  // 1. Protección server-side del panel /admin/* (admin o teacher aprobado)
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
    if (authenticatedUser && role && ADMIN_PANEL_ROLES.has(role) && accessAllowed) {
      return supabaseResponse;
    }

    const errorCode = !authenticatedUser
      ? undefined
      : !role || !ADMIN_PANEL_ROLES.has(role)
        ? 'unauthorized'
        : 'pending_approval';

    return redirectTo(request, '/login/profesor', nextPath, errorCode);
  }

  // 2. Protección fail-closed de rutas de aplicación (exige sesión + aprobación o demo_student activo)
  if (isProtectedAppRoute(url.pathname)) {
    if (authenticatedUser && role && accessAllowed) {
      return supabaseResponse;
    }

    const loginPath = role === 'teacher' ? '/login/profesor' : '/login/alumno';
    const errorCode = !authenticatedUser
      ? undefined
      : role === 'demo_student' && process.env.ALLOW_DEMO_STUDENT !== 'true'
        ? 'demo_disabled'
        : !role
          ? 'unauthorized'
          : 'pending_approval';

    return redirectTo(request, loginPath, nextPath, errorCode);
  }

  return supabaseResponse;
}
