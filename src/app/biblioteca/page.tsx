import React from 'react';
import LibraryExplorer from '@/components/LibraryExplorer';
import AIStudyButton from '@/components/AIStudyButton';
import { getLibraryStructure } from '@/lib/domain/books';
import { requirePageSession } from '@/lib/auth/sessionAuth';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export default async function BibliotecaPage() {
  const session = await requirePageSession({ nextPath: '/biblioteca' });
  const supabase = await createClient();
  const modules = await getLibraryStructure(session.userId, supabase);

  return (
    <div className="p-6">
      <header className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-slate-800 tracking-tight">Biblioteca Académica</h1>
          <p className="text-slate-500 text-sm mt-1">
            Explora tu material de estudio y consulta con el Profesor Alquimia.
          </p>
        </div>
        <AIStudyButton />
      </header>

      <LibraryExplorer modules={modules} />
    </div>
  );
}
