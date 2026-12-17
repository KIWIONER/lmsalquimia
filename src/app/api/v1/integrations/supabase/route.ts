import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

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
    console.log("Evento recibido desde Supabase:", payload.type || "database_event", payload.record?.nombre || "");

    const n8nProcesarPdfUrl = process.env.N8N_PROCESAR_PDF_URL?.trim();
    if (!n8nProcesarPdfUrl) {
      return NextResponse.json({
        success: true,
        message: "Evento de Supabase recibido (integración n8n legacy deshabilitada).",
      });
    }

    let n8nResponseData = null;
    try {
      const n8nRes = await fetch(n8nProcesarPdfUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "supabase_database_webhook",
          event: payload,
          document: payload.record || null,
          timestamp: new Date().toISOString()
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (n8nRes.ok) {
        n8nResponseData = await n8nRes.json().catch(() => null);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "error desconocido";
      console.warn("Aviso: webhook externo no respondió:", msg);
    }

    return NextResponse.json({
      success: true,
      message: "Evento de Supabase recibido y canalizado.",
      n8nResponse: n8nResponseData
    });
  } catch (error: unknown) {
    console.error("Supabase Integration Route Error:", error);
    return NextResponse.json({ error: "Error procesando webhook de Supabase" }, { status: 500 });
  }
}
