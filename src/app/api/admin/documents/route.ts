import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_PANEL_ROLES, requireRole } from "@/lib/auth/sessionAuth";
import { toKebabCase } from "@/lib/domain/content";
import { getCerebroHeaders } from "@/lib/shared/cerebroClient";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

function getSupabaseAdmin() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Configuración de Supabase de servidor incompleta.");
  }
  return createClient(supabaseUrl, serviceRoleKey);
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: "No autorizado",
    });
    if (!auth.ok) return auth.response;

    const supabaseAdmin = getSupabaseAdmin();

    const { data, error } = await supabaseAdmin
      .schema("nutricionista")
      .from("documentos")
      .select("id, nombre, carpeta, url, orden, contenido, estado, verification_report, tarjetas(id)")
      .order("carpeta", { ascending: true })
      .order("nombre", { ascending: true });

    if (error) throw error;
    return NextResponse.json({ success: true, documents: data || [] });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/admin/documents [GET]");
    logger.error("Documents GET Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudieron obtener los documentos.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: "No autorizado",
    });
    if (!auth.ok) return auth.response;
    const { session } = auth;

    const body = await request.json();
    const { action, name, id, newName, folder, doc_id, pdf_url } = body;

    const supabaseAdmin = getSupabaseAdmin();

    // Los borrados globales quedan restringidos exclusivamente a admin
    if ((action === "delete_document" || action === "delete_asignatura") && session.role !== "admin") {
      return NextResponse.json(
        { error: "Solo el administrador puede eliminar documentos o asignaturas." },
        { status: 403 }
      );
    }

    // 1. Auto-estructurar PDF con PyMuPDF (Tablas Markdown, OCR y coordenadas de página)
    if (action === "structure") {
      const targetDocId = doc_id || id;
      if (!targetDocId || !pdf_url) {
        return NextResponse.json({ error: "doc_id y pdf_url son requeridos" }, { status: 400 });
      }

      const cerebroPyUrl = process.env.CEREBRO_PY_URL || "http://127.0.0.1:8155";
      interface StructuredBlock {
        id: number;
        title: string;
        content: string;
        orden: number;
        pagina: number;
      }
      interface PyCard {
        titulo: string;
        contenido: string;
        orden?: number;
        pagina?: number;
      }
      let blocks: StructuredBlock[] = [];
      let joinedContent = "";

      // Delegar el parseo de PDF al microservicio Python PyMuPDF (cerebro-py)
      try {
        const pyRes = await fetch(`${cerebroPyUrl}/api/pdf/structure`, {
          method: "POST",
          headers: getCerebroHeaders(),
          body: JSON.stringify({ pdf_url }),
        });
        if (!pyRes.ok) {
          const logger = createRequestLogger("/api/admin/documents [POST:structure]");
          const errText = await pyRes.text().catch(() => "");
          logger.error("cerebro-py structure failed", {
            status: pyRes.status,
            upstream: errText.slice(0, 500),
          });
          return NextResponse.json(
            {
              error: "cerebro-py no pudo estructurar el PDF.",
              correlation_id: logger.correlationId,
            },
            { status: 502 }
          );
        }
        const pyData = await pyRes.json();
        if (pyData && Array.isArray(pyData.cards) && pyData.cards.length > 0) {
          blocks = (pyData.cards as PyCard[]).map((c, idx) => ({
            id: idx + 1,
            title: c.titulo,
            content: c.contenido,
            orden: c.orden ?? idx,
            pagina: c.pagina ?? 1
          }));
          joinedContent = blocks.map(b => `## ${b.title}\n${b.content}`).join("\n\n");
        }
      } catch (pyErr: unknown) {
        const logger = createRequestLogger("/api/admin/documents [POST:structure]");
        logger.error("cerebro-py unavailable", { error: getErrorMessage(pyErr) });
        return NextResponse.json(
          {
            error: "El servicio cerebro-py no está disponible para estructurar el PDF.",
            correlation_id: logger.correlationId,
          },
          { status: 503 }
        );
      }

      if (blocks.length === 0) {
        return NextResponse.json(
          { error: "El PDF no contiene texto estructurable." },
          { status: 400 }
        );
      }

      await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .update({ contenido: joinedContent })
        .eq("id", targetDocId);

      const cardsToInsert = blocks.map((b, idx) => ({
        documento_id: targetDocId,
        titulo: b.title || `Sección ${idx + 1}`,
        contenido: b.content,
        orden: idx,
        updated_at: new Date().toISOString()
      }));

      // Borrar tarjetas viejas
      await supabaseAdmin.schema("nutricionista").from("tarjetas").delete().eq("documento_id", targetDocId);

      // Insertar en lotes de 50 para garantizar estabilidad en bases de datos y red
      const allInsertedCards: Record<string, unknown>[] = [];
      const batchSize = 50;
      for (let i = 0; i < cardsToInsert.length; i += batchSize) {
        const batch = cardsToInsert.slice(i, i + batchSize);
        const { data: batchResult, error: insErr } = await supabaseAdmin
          .schema("nutricionista")
          .from("tarjetas")
          .insert(batch)
          .select();

        if (insErr) throw insErr;
        if (batchResult) allInsertedCards.push(...batchResult);
      }

      return NextResponse.json({
        success: true,
        cards: allInsertedCards,
        total: allInsertedCards.length
      });
    }

    // 2. Crear Asignatura
    if (action === "create_asignatura" && name) {
      const folderName = toKebabCase(name.trim());
      const uniqueUrl = "placeholder://" + folderName + "-" + Date.now();
      const { data, error } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .insert([{
          nombre: ".emptyFolderPlaceholder",
          carpeta: folderName,
          url: uniqueUrl,
          orden: 0
        }])
        .select()
        .single();

      if (error) throw error;
      return NextResponse.json({ success: true, document: data });
    }

    // 3. Renombrar Documento
    if (action === "rename_document" && id && newName) {
      const { error } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .update({ nombre: newName })
        .eq("id", id);

      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    // 4. Borrar Documento
    if (action === "delete_document" && id) {
      await supabaseAdmin.schema("nutricionista").from("tarjetas").delete().eq("documento_id", id);
      const { error } = await supabaseAdmin.schema("nutricionista").from("documentos").delete().eq("id", id);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    // 5. Borrar Asignatura
    if (action === "delete_asignatura" && folder) {
      const { data: docs } = await supabaseAdmin.schema("nutricionista").from("documentos").select("id").eq("carpeta", folder);
      if (docs && docs.length > 0) {
        for (const doc of docs) {
          await supabaseAdmin.schema("nutricionista").from("tarjetas").delete().eq("documento_id", doc.id);
        }
      }
      const { error } = await supabaseAdmin.schema("nutricionista").from("documentos").delete().eq("carpeta", folder);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    // 6. Publicar Documento (Flujo Docente Fase B: borrador -> publicado + indexación Qdrant)
    if (action === "publish_document" && id) {
      const { data: doc, error: docErr } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .select("id, nombre, carpeta, s3_key")
        .eq("id", id)
        .single();
      if (docErr || !doc) throw docErr || new Error("Documento no encontrado");

      const { data: cards, error: cardsErr } = await supabaseAdmin
        .schema("nutricionista")
        .from("tarjetas")
        .select("id, titulo, contenido, orden, needs_review, content_hash")
        .eq("documento_id", id)
        .order("orden", { ascending: true });
      if (cardsErr) throw cardsErr;

      if (!cards || cards.length === 0) {
        return NextResponse.json(
          { error: "No se puede publicar una unidad sin tarjetas." },
          { status: 400 }
        );
      }

      const pendingCards = cards.filter((c: { needs_review?: boolean | null }) =>
        Boolean(c.needs_review)
      );
      if (pendingCards.length > 0) {
        return NextResponse.json(
          {
            error: `No se puede publicar: quedan ${pendingCards.length} tarjeta(s) pendiente(s) de verificación docente.`,
            pendingCount: pendingCards.length,
          },
          { status: 400 }
        );
      }

      let qdrantIndexed = false;
      let indexedCount = 0;
      let qdrantWarning: string | null = null;
      const cerebroPyUrl = process.env.CEREBRO_PY_URL || "http://127.0.0.1:8155";
      const parsedTimeout = Number(process.env.CEREBRO_INDEX_TIMEOUT_MS || "30000");
      const indexTimeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30000;
      try {
        const vecRes = await fetch(`${cerebroPyUrl}/api/vector/index-document`, {
          method: "POST",
          headers: getCerebroHeaders(),
          body: JSON.stringify({
            documento_id: doc.id,
            asignatura: doc.carpeta || "general",
            documento_origen: doc.nombre,
            estado: "publicado",
            s3_key: doc.s3_key || undefined,
            cards: cards || [],
          }),
          signal: AbortSignal.timeout(indexTimeoutMs),
        });
        if (vecRes.ok) {
          const vecData = await vecRes.json().catch(() => ({}));
          qdrantIndexed = Boolean(vecData.success);
          indexedCount = Number(vecData.indexed || 0);
          if (!qdrantIndexed) {
            qdrantWarning = String(
              vecData.error || "cerebro-py no confirmó la indexación en Qdrant."
            );
          }
        } else {
          const errBody = await vecRes.json().catch(() => null);
          const detail =
            errBody && typeof errBody === "object"
              ? (errBody as { detail?: { error?: string; correlation_id?: string } | string; error?: string })
              : null;
          const upstreamError =
            (typeof detail?.detail === "object" && detail.detail?.error) ||
            (typeof detail?.detail === "string" && detail.detail) ||
            detail?.error ||
            "Error al indexar en Qdrant.";
          const corrId =
            typeof detail?.detail === "object" && detail.detail?.correlation_id
              ? ` [correlation_id=${detail.detail.correlation_id}]`
              : "";
          qdrantWarning = `HTTP ${vecRes.status} al indexar en Qdrant: ${upstreamError}${corrId}`;
          const logger = createRequestLogger("/api/admin/documents [POST:publish_document]");
          logger.error("Qdrant index-document failed", {
            status: vecRes.status,
            documento_id: doc.id,
          });
        }
      } catch (vecErr: unknown) {
        const isTimeout =
          vecErr instanceof Error &&
          (vecErr.name === "TimeoutError" || vecErr.name === "AbortError");
        qdrantWarning = isTimeout
          ? `Timeout (${indexTimeoutMs} ms) al indexar en Qdrant.`
          : vecErr instanceof Error
            ? `Error al conectar con cerebro-py para indexar en Qdrant: ${vecErr.message}`
            : "Qdrant no disponible";
        const logger = createRequestLogger("/api/admin/documents [POST:publish_document]");
        logger.error("Qdrant index-document request error", {
          error: getErrorMessage(vecErr),
          documento_id: doc.id,
        });
      }

      const { error: pubErr } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .update({ estado: "publicado" })
        .eq("id", id);
      if (pubErr) throw pubErr;

      return NextResponse.json({
        success: true,
        estado: "publicado",
        qdrantIndexed,
        indexedCount,
        qdrantWarning,
      });
    }

    return NextResponse.json({ error: "Acción no válida" }, { status: 400 });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/admin/documents [POST]");
    logger.error("Documents Route Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "Error interno al procesar la operación sobre documentos.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
