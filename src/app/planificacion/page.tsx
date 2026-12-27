import React from 'react';
import GanttTimeline from '@/components/GanttTimeline';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function PlanificacionPage() {
  await requirePageSession({ nextPath: '/planificacion' });

  return (
    <div className="h-full bg-slate-50 flex flex-col">
      <GanttTimeline />
    </div>
  );
}
