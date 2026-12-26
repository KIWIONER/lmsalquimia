import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

function safeCompareSecret(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function POST(request: Request) {
  try {
    const webhookSecret = process.env.SUPABASE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return NextResponse.json(
        { error: "SUPABASE_WEBHOOK_SECRET no configurado en el servidor." },
        { status: 500 }
      );
    }
    const authHeader =
      request.headers.get("x-supabase-webhook-secret") ||
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
      "";

    if (!authHeader || !safeCompareSecret(authHeader, webhookSecret)) {
      return NextResponse.json({ error: "No autorizado. Secreto de webhook inválido." }, { status: 401 });
    }

    const payload = await request.json().catch(() => null);
    if (!payload || typeof payload !== "object") {
      return NextResponse.json({ error: "Payload JSON inválido." }, { status: 400 });
    }
    const logger = createRequestLogger("/api/v1/integrations/supabase");
    logger.info("Evento recibido desde Supabase", {
      eventType: payload.type || "database_event",
      recordName: payload.record?.nombre || "",
    });

    return NextResponse.json({
      success: true,
      message: "Evento de Supabase recibido.",
    });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/v1/integrations/supabase");
    logger.error("Supabase Integration Route Error", {
      error: getErrorMessage(error),
    });
    return NextResponse.json(
      {
        error: "Error procesando webhook de Supabase",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
