import React from 'react';
import CalendarWorkspace from '@/components/calendar/CalendarWorkspace';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function CalendarioPage() {
  const session = await requirePageSession({ nextPath: '/calendario' });
  const canManage = session.role === 'teacher' || session.role === 'admin';

  return (
    <div className="h-full bg-slate-50 flex flex-col">
      <CalendarWorkspace canManage={canManage} />
    </div>
  );
}
