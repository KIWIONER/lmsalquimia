import React from 'react';
import CalendarWorkspace from '@/components/calendar/CalendarWorkspace';
import { ADMIN_PANEL_ROLES, requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function AdminCalendarioPage() {
  await requirePageSession({
    nextPath: '/admin/calendario',
    allowedRoles: ADMIN_PANEL_ROLES,
    loginPath: '/login/profesor',
  });

  return (
    <div className="h-full bg-slate-50 flex flex-col">
      <CalendarWorkspace
        canManage
        heading="Panel de Control: Calendario"
        subheading="Gestión de fechas críticas y eventos sincronizables para alumnos."
      />
    </div>
  );
}
