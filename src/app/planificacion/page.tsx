import React from 'react';
import KanbanBoard from '@/components/kanban/KanbanBoard';
import NotificationEmailCard from '@/components/profile/NotificationEmailCard';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function PlanificacionPage() {
  const session = await requirePageSession({ nextPath: '/planificacion' });

  return (
    <div className="h-full bg-slate-50 flex flex-col space-y-4">
      <KanbanBoard userRole={session.role} userId={session.userId} />
      <div className="px-4 sm:px-6 md:px-8 pb-8 max-w-7xl mx-auto w-full">
        <NotificationEmailCard />
      </div>
    </div>
  );
}
