import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_PANEL_ROLES, requireRole } from "@/lib/auth/sessionAuth";
import { resolveStrictTenantId } from "@/lib/domain/tasks";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import {
  hasPdfMagicBytes,
  validatePdfStructureAndPages,
  validatePdfUploadMetadata,
} from "@/lib/security/pdfUploadValidation";
import { toKebabCase } from "@/lib/domain/content";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: "No autorizado. Sesión docente o de administrador requerida.",
    });
    if (!auth.ok) return auth.response;

    const ownerId = (auth.session.userId || "").trim();
    if (!ownerId) {
      return NextResponse.json({ error: "Identidad de usuario no válida." }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const asignatura = (formData.get("asignatura") as string) || "General";

    if (!file) {
      return NextResponse.json({ error: "No se ha proporcionado ningún archivo PDF" }, { status: 400 });
    }

    const metadataError = validatePdfUploadMetadata({
      name: file.name,
      size: file.size,
      type: file.type,
    });
    if (metadataError) {
      return NextResponse.json({ error: metadataError }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (!hasPdfMagicBytes(buffer)) {
      return NextResponse.json(
        { error: "El archivo no contiene una cabecera PDF válida (%PDF-)." },
        { status: 400 }
      );
    }

    const structureError = validatePdfStructureAndPages(buffer);
    if (structureError) {
      return NextResponse.json({ error: structureError }, { status: 400 });
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { error: "Configuración de Supabase de servidor incompleta." },
        { status: 500 }
      );
    }
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

    const tenantId = await resolveStrictTenantId(supabaseAdmin, ownerId);
    if (!tenantId) {
      return NextResponse.json(
        { error: "Tu cuenta no tiene un centro asignado válido." },
        { status: 403 }
      );
    }

    const folderName = toKebabCase(asignatura.trim()) || "general";
    const docName = file.name.replace(/\.[^/.]+$/, "");
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");

    // 0. Detección idempotente de duplicado acotada estrictamente al tenant_id
    const { data: existingDoc } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from("documentos")
      .select("id, nombre, carpeta, url, estado, tenant_id")
      .eq("tenant_id", tenantId)
      .eq("carpeta", folderName)
      .eq("nombre", docName)
      .maybeSingle();

    if (existingDoc) {
      return NextResponse.json(
        {
          error: "Ya existe un documento con este nombre en la asignatura seleccionada.",
          code: "DUPLICATE_DOCUMENT",
          existingDocument: existingDoc,
          contentSha256,
        },
        { status: 409 }
      );
    }

    const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, "");
    const s3Key = `tenants/${safeTenant}/uploads/pdfs/${folderName}/${Date.now()}_${randomUUID()}.pdf`;

    // 1. Subir a almacenamiento seguro aislado por tenant
    const bucket = getS3BucketName();
    const s3 = getS3Client();
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: s3Key,
        Body: buffer,
        ContentType: file.type || "application/pdf",
        Metadata: {
          "content-sha256": contentSha256,
          "tenant-id": safeTenant,
        },
      })
    );

    const s3Url = `s3://${bucket}/${s3Key}`;

    // 2. Insertar en tabla documentos en estado borrador con tenant_id y owner_id autoritativos
    const { data: docData, error: dbError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from("documentos")
      .insert([{
        nombre: docName,
        carpeta: folderName,
        url: s3Url,
        orden: 99,
        estado: "borrador",
        tenant_id: tenantId,
        owner_id: ownerId,
      }])
      .select()
      .single();

    if (dbError) {
      const logger = createRequestLogger("/api/admin/upload");
      logger.error("Database Insert Error", { error: getErrorMessage(dbError) });
      throw dbError;
    }

    return NextResponse.json({
      success: true,
      document: docData,
      tenantId,
      ownerId,
      s3Key,
      s3Url,
      publicUrl: s3Url,
    });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/admin/upload");
    logger.error("Upload Route Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudo subir el documento PDF en este momento.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
