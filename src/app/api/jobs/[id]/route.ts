import { NextResponse, type NextRequest } from "next/server";
import { createClient as createSupabaseAdminClient } from "@supabase/supabase-js";
import { ADMIN_ONLY_ROLES, getAuthenticatedSession } from "@/lib/auth/sessionAuth";
import { createClient } from "@/lib/supabase/server";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const session = await getAuthenticatedSession(request);

    if (!session) {
      return NextResponse.json(
        { error: "No autorizado. Se requiere sesión autenticada." },
        { status: 401 }
      );
    }

    if (ADMIN_ONLY_ROLES.includes(session.role)) {
      const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "";
      const serviceDb = createSupabaseAdminClient(url, serviceKey);
      const { data, error } = await serviceDb
        .schema("lmsalquimia")
        .from("async_jobs")
        .select(
          "id, type, status, input_key, result_url, result_payload, error_message, attempts, correlation_id, created_at, updated_at"
        )
        .eq("id", id)
        .single();

      if (error || !data) {
        return NextResponse.json(
          { error: "Trabajo asíncrono no encontrado." },
          { status: 404 }
        );
      }
      return NextResponse.json({ job: data });
    }

    const supabase = await createClient();
    const { data, error } = await supabase
      .schema("lmsalquimia")
      .from("async_jobs")
      .select(
        "id, type, status, input_key, result_url, result_payload, error_message, attempts, correlation_id, created_at, updated_at"
      )
      .eq("id", id)
      .eq("user_id", session.userId)
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: "Trabajo asíncrono no encontrado." },
        { status: 404 }
      );
    }

    return NextResponse.json({ job: data });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/jobs/[id]");
    logger.error("GET /api/jobs/[id] Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "Error consultando estado del trabajo.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
