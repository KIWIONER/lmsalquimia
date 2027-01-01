import React from 'react';
import ProfileWorkspace from '@/components/profile/ProfileWorkspace';
import { requirePageSession } from '@/lib/auth/sessionAuth';

export const dynamic = 'force-dynamic';

export default async function PerfilPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requirePageSession({ nextPath: '/perfil' });
  const params = await searchParams;
  const initialTab = typeof params?.tab === 'string' ? params.tab : 'cuenta';

  return (
    <div className="h-full bg-slate-50 flex flex-col">
      <ProfileWorkspace initialTab={initialTab} />
    </div>
  );
}
