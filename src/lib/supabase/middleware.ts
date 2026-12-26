import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_COOKIE_NAME, verifyAdminToken } from '@/lib/auth/adminAuth';

const ADMIN_PANEL_ROLES = new Set(['admin', 'demo_teacher']);

function isLegacyAdminAuthEnabled(): boolean {
  return process.env.ALLOW_LEGACY_ADMIN_AUTH === 'true';
}

function redirectToLogin(request: NextRequest, nextPath: string): NextResponse {
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = '/login';
  loginUrl.search = '';
  loginUrl.searchParams.set('next', nextPath);
  return NextResponse.redirect(loginUrl, { status: 307 });
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const url = request.nextUrl.clone();

  // Las rutas API devuelven JSON 401/403 directamente desde cada handler
  if (url.pathname.startsWith('/api/admin') || url.pathname.startsWith('/api/v1/integrations')) {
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
    // En rutas públicas se ignora; en /admin/* se deniega abajo (fail-closed)
  }

  // Protección server-side del panel /admin/*
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
    const supabaseRole =
      typeof authenticatedUser?.app_metadata?.role === 'string'
        ? authenticatedUser.app_metadata.role
        : null;

    if (authenticatedUser && supabaseRole && ADMIN_PANEL_ROLES.has(supabaseRole)) {
      return supabaseResponse;
    }

    if (isLegacyAdminAuthEnabled()) {
      const legacyToken = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
      if (legacyToken) {
        const legacyPayload = await verifyAdminToken(legacyToken);
        if (legacyPayload?.role && ADMIN_PANEL_ROLES.has(legacyPayload.role)) {
          return supabaseResponse;
        }
      }
    }

    return redirectToLogin(request, `${url.pathname}${url.search}`);
  }

  return supabaseResponse;
}
