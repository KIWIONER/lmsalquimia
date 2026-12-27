import React from 'react';
import { ADMIN_PANEL_ROLES, requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requirePageSession({
    nextPath: '/admin',
    allowedRoles: ADMIN_PANEL_ROLES,
    loginPath: '/login/profesor',
  });

  return <>{children}</>;
}
