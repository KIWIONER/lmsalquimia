import { NextResponse, type NextRequest } from "next/server";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ADMIN_PANEL_ROLES, requireRole } from "@/lib/auth/sessionAuth";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveStrictTenantId } from "@/lib/domain/tasks";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import {
  PRESIGN_EXPIRES_SECONDS,
  PresignRequestSchema,
  buildTenantS3ObjectKey,
} from "@/lib/aws/jobContracts";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
      unauthorizedMessage: "No autorizado. Se requiere sesión docente o de administrador.",
      forbiddenMessage: "Solo docentes aprobados o administradores pueden solicitar URLs de almacenamiento.",
    });
    if (!auth.ok) return auth.response;

    const rawBody = await request.json().catch(() => null);
    const parsed = PresignRequestSchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Solicitud de Presigned URL inválida.",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, auth.session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: "Tu cuenta no tiene un centro asignado válido." },
        { status: 403 }
      );
    }

    const { operation, prefix, fileName, contentType } = parsed.data;
    const bucket = getS3BucketName();
    const s3 = getS3Client();
    const key = buildTenantS3ObjectKey(tenantId, prefix, auth.session.userId, fileName);

    const command =
      operation === "upload"
        ? new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            ContentType: contentType,
          })
        : new GetObjectCommand({
            Bucket: bucket,
            Key: key,
          });

    const signedUrl = await getSignedUrl(s3, command, {
      expiresIn: PRESIGN_EXPIRES_SECONDS,
    });

    return NextResponse.json({
      url: signedUrl,
      key,
      tenantId,
      operation,
      expiresIn: PRESIGN_EXPIRES_SECONDS,
    });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/storage/presign");
    logger.error("Presign Route Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudo generar la Presigned URL.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
