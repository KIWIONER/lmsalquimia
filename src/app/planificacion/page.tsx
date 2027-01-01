import React from 'react';
import Link from 'next/link';
import KanbanBoard from '@/components/kanban/KanbanBoard';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function PlanificacionPage() {
  const session = await requirePageSession({ nextPath: '/planificacion' });

  return (
    <div className="h-full bg-slate-50 flex flex-col space-y-2">
      <KanbanBoard userRole={session.role} userId={session.userId} />
      <div className="px-4 sm:px-6 md:px-8 pb-8 max-w-7xl mx-auto w-full flex justify-end">
        <Link
          href="/perfil?tab=notificaciones"
          className="text-xs font-bold text-slate-500 hover:text-medical-green-700 underline underline-offset-4"
        >
          Configurar correo de avisos
        </Link>
      </div>
    </div>
  );
}
