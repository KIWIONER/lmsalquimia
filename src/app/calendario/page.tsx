import React from 'react';
import FullCalendar from '@/components/FullCalendar';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function CalendarioPage() {
  await requirePageSession({ nextPath: '/calendario' });

  return (
    <div className="h-full bg-slate-50 flex flex-col">
      <FullCalendar />
    </div>
  );
}
