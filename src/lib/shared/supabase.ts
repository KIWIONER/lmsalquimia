import { createClient as createSupabaseClient } from '@supabase/supabase-js';

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.PUBLIC_SUPABASE_URL ||
  'https://tu-proyecto.supabase.co';

const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.PUBLIC_SUPABASE_ANON_KEY ||
  'tu-anon-key-aqui';

/**
 * @deprecated Cliente `@supabase/supabase-js` legado que no comparte cookies de
 * sesión con `@supabase/ssr`. Usa `createClient()` de `@/lib/supabase/client`
 * en componentes cliente o `@/lib/supabase/server` en Server Components / API.
 *
 * Pendientes de migración en PRs posteriores:
 * - `src/components/lesson/hooks/useLessonCards.ts`
 * - `src/components/ChatSidebar.tsx`
 * - `src/lib/domain/books.ts`
 * - `src/lib/domain/tracking.ts`
 */
export const supabase = createSupabaseClient(supabaseUrl, supabaseAnonKey);
