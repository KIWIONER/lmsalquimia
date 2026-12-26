import { NextResponse, type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { createClient } from "@supabase/supabase-js";
import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/auth/adminAuth";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import { hasPdfMagicBytes, validatePdfUploadMetadata } from "@/lib/security/pdfUploadValidation";
import { toKebabCase } from "@/lib/domain/content";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
    const session = token ? await verifyAdminToken(token) : null;

    if (!session) {
      return NextResponse.json({ error: "No autorizado. Sesión de administrador requerida." }, { status: 401 });
    }
    if (session.role === "demo_teacher") {
      return NextResponse.json(
        { error: "El modo Demo Profesor no permite subir PDFs externos. Usa el PDF de muestra incluido." },
        { status: 403 }
      );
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

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { error: "Configuración de Supabase de servidor incompleta." },
        { status: 500 }
      );
    }
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

    const folderName = toKebabCase(asignatura.trim()) || "general";
    const s3Key = `uploads/pdfs/biblioteca/dietetica-nutricion/${folderName}/${Date.now()}_${randomUUID()}.pdf`;

    // 1. Subir a AWS S3
    const bucket = getS3BucketName();
    const s3 = getS3Client();
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: s3Key,
        Body: buffer,
        ContentType: file.type || "application/pdf",
      })
    );

    const s3Url = `s3://${bucket}/${s3Key}`;

    // 2. Insertar en tabla documentos en estado borrador (Flujo Docente Fase B)
    const docName = file.name.replace(/\.[^/.]+$/, "");
    const { data: docData, error: dbError } = await supabaseAdmin
      .schema("nutricionista")
      .from("documentos")
      .insert([{
        nombre: docName,
        carpeta: folderName,
        url: s3Url,
        orden: 99,
        estado: "borrador",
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
      s3Key,
      s3Url,
      publicUrl: s3Url,
    });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/admin/upload");
    logger.error("Upload Route Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "Error al subir el PDF a S3 y registrar en la base de datos",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
