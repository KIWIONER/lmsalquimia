import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireRole } from "@/lib/auth/sessionAuth";
import { getErrorMessage } from "@/lib/shared/errors";
import { createRequestLogger } from "@/lib/shared/logger";

export const dynamic = "force-dynamic";

const LESSON_ALLOWED_ROLES = ["student", "teacher", "admin"] as const;

export async function GET(request: NextRequest) {
  try {
    const auth = await requireRole(request, LESSON_ALLOWED_ROLES, {
      unauthorizedMessage: "No autorizado",
    });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const docId = searchParams.get("doc_id");
    if (!docId) {
      return NextResponse.json({ success: true, cards: [] });
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SECRET_KEY ||
      "";

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { error: "Configuración de Supabase de servidor incompleta." },
        { status: 500 }
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

    // Solo devolver tarjetas si el documento está publicado (aislamiento de borradores)
    const { data: doc, error: docErr } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from("documentos")
      .select("id, estado")
      .eq("id", docId)
      .eq("estado", "publicado")
      .maybeSingle();

    if (docErr) throw docErr;
    if (!doc) {
      return NextResponse.json({ success: true, cards: [] });
    }

    const { data: cards, error: cardsErr } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from("tarjetas")
      .select("id, documento_id, titulo, contenido, orden, created_at, updated_at")
      .eq("documento_id", docId)
      .order("orden", { ascending: true });

    if (cardsErr) throw cardsErr;
    return NextResponse.json({ success: true, cards: cards || [] });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/lesson/tarjetas [GET]");
    logger.error("Lesson Tarjetas GET Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudieron cargar las tarjetas.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
