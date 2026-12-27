import React from 'react';
import QuizEngine from '@/components/quiz/QuizEngine';
import { getLibraryStructure } from '@/lib/domain/books';
import { requirePageSession } from '@/lib/auth/sessionAuth';
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export default async function EvaluacionPage() {
  const session = await requirePageSession({ nextPath: '/evaluacion' });
  const supabase = await createClient();
  const modules = await getLibraryStructure(session.userId, supabase);

  return (
    <div className="h-full bg-white flex flex-col">
      <QuizEngine modules={modules} />
    </div>
  );
}
