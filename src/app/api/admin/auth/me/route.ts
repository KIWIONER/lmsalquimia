import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_PANEL_ROLES, getAuthenticatedSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const session = await getAuthenticatedSession(request);

    if (!session || !ADMIN_PANEL_ROLES.includes(session.role)) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    return NextResponse.json({
      authenticated: true,
      user: {
        id: session.userId,
        email: session.email,
        role: session.role,
        approved: session.approved,
      },
    });
  } catch {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }
}
