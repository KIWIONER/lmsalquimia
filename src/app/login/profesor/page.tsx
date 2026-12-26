import { Suspense } from 'react';
import TeacherLoginClient from '@/components/auth/TeacherLoginClient';

export const dynamic = 'force-dynamic';

export default function TeacherLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center p-6 bg-slate-950 text-xs font-bold uppercase tracking-widest text-slate-400">
          Cargando acceso docente...
        </div>
      }
    >
      <TeacherLoginClient />
    </Suspense>
  );
}
