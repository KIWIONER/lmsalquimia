import { NextResponse, type NextRequest } from "next/server";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_PANEL_ROLES, requireRole } from "@/lib/auth/sessionAuth";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import { toKebabCase } from "@/lib/domain/content";
import { callCerebroVector, getCerebroHeaders, getCerebroPyUrl } from "@/lib/shared/cerebroClient";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

async function tryDeleteS3Keys(
  s3Keys: string[],
  logContext: string
): Promise<string | null> {
  const uniqueKeys = [...new Set(s3Keys.map((k) => k.trim()).filter(Boolean))];
  if (uniqueKeys.length === 0) return null;

  const logger = createRequestLogger(logContext);
  try {
    const bucket = getS3BucketName();
    const s3 = getS3Client();
    let failed = 0;
    for (const key of uniqueKeys) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (err: unknown) {
        failed += 1;
        logger.error("S3 DeleteObject failed", { error: getErrorMessage(err) });
      }
    }
    if (failed > 0) {
      return `No se pudo eliminar ${failed} archivo(s) en S3 [correlation_id=${logger.correlationId}].`;
    }
    return null;
  } catch (err: unknown) {
    logger.error("S3 cleanup unavailable", { error: getErrorMessage(err) });
    return `No se pudo conectar con S3 para limpiar archivos [correlation_id=${logger.correlationId}].`;
  }
}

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

      const cerebroPyUrl = getCerebroPyUrl();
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

    // 4. Borrar Documento (Supabase + Qdrant + S3 si existe s3_key)
    if (action === "delete_document" && id) {
      const { data: docMeta } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .select("id, s3_key")
        .eq("id", id)
        .maybeSingle();

      await supabaseAdmin.schema("nutricionista").from("tarjetas").delete().eq("documento_id", id);
      const { error } = await supabaseAdmin.schema("nutricionista").from("documentos").delete().eq("id", id);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        "/api/vector/delete-document",
        { documento_id: id },
        "/api/admin/documents [POST:delete_document]",
        "eliminar el documento"
      );
      const s3Key = docMeta && typeof docMeta.s3_key === "string" ? docMeta.s3_key : "";
      const s3Warning = s3Key
        ? await tryDeleteS3Keys([s3Key], "/api/admin/documents [POST:delete_document]")
        : null;

      return NextResponse.json({
        success: true,
        qdrantSynced: vecRes.ok,
        qdrantWarning: vecRes.warning,
        s3Warning,
      });
    }

    // 5. Borrar Asignatura (Supabase + Qdrant + S3 si existen s3_key)
    if (action === "delete_asignatura" && folder) {
      const { data: docs } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .select("id, s3_key")
        .eq("carpeta", folder);
      const s3Keys: string[] = [];
      if (docs && docs.length > 0) {
        for (const doc of docs) {
          if (doc && typeof doc.s3_key === "string" && doc.s3_key.trim()) {
            s3Keys.push(doc.s3_key);
          }
          await supabaseAdmin.schema("nutricionista").from("tarjetas").delete().eq("documento_id", doc.id);
        }
      }
      const { error } = await supabaseAdmin.schema("nutricionista").from("documentos").delete().eq("carpeta", folder);
      if (error) throw error;

      const vecRes = await callCerebroVector(
        "/api/vector/delete-asignatura",
        { asignatura: folder },
        "/api/admin/documents [POST:delete_asignatura]",
        "eliminar la asignatura"
      );
      const s3Warning = await tryDeleteS3Keys(
        s3Keys,
        "/api/admin/documents [POST:delete_asignatura]"
      );

      return NextResponse.json({
        success: true,
        qdrantSynced: vecRes.ok,
        qdrantWarning: vecRes.warning,
        s3Warning,
      });
    }

    // 5b. Despublicar Documento (publicado -> borrador + actualización estado en Qdrant)
    if (action === "unpublish_document" && id) {
      const { error: unpubErr } = await supabaseAdmin
        .schema("nutricionista")
        .from("documentos")
        .update({ estado: "borrador" })
        .eq("id", id);
      if (unpubErr) throw unpubErr;

      const vecRes = await callCerebroVector(
        "/api/vector/set-estado",
        { documento_id: id, estado: "borrador" },
        "/api/admin/documents [POST:unpublish_document]",
        "despublicar"
      );

      return NextResponse.json({
        success: true,
        estado: "borrador",
        qdrantSynced: vecRes.ok,
        qdrantWarning: vecRes.warning,
      });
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

      const vecRes = await callCerebroVector(
        "/api/vector/index-document",
        {
          documento_id: doc.id,
          asignatura: doc.carpeta || "general",
          documento_origen: doc.nombre,
          estado: "publicado",
          s3_key: doc.s3_key || undefined,
          cards: cards || [],
        },
        "/api/admin/documents [POST:publish_document]",
        "indexar"
      );
      const qdrantIndexed = vecRes.ok;
      const indexedCount = vecRes.ok ? Number(vecRes.data?.indexed || 0) : 0;
      const qdrantWarning = vecRes.warning;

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
