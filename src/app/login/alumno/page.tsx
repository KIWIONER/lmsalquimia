import { Suspense } from 'react';
import StudentLoginClient from '@/components/auth/StudentLoginClient';

export const dynamic = 'force-dynamic';

export default function StudentLoginPage() {
  const allowDemoStudent = process.env.ALLOW_DEMO_STUDENT === 'true';

  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#f6fbf9] text-xs font-bold uppercase tracking-widest text-slate-400">
          Cargando acceso alumno...
        </div>
      }
    >
      <StudentLoginClient allowDemoStudent={allowDemoStudent} />
    </Suspense>
  );
}
