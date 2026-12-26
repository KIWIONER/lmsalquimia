import { NextResponse, type NextRequest } from "next/server";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ADMIN_PANEL_ROLES, getAuthenticatedSession } from "@/lib/auth/sessionAuth";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import {
  PRESIGN_EXPIRES_SECONDS,
  PresignRequestSchema,
  buildS3ObjectKey,
} from "@/lib/aws/jobContracts";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export const dynamic = "force-dynamic";

async function resolveAuthenticatedActorId(request: NextRequest): Promise<string | null> {
  const session = await getAuthenticatedSession(request);
  if (!session) return null;
  if (session.source === "legacy_cookie" || ADMIN_PANEL_ROLES.includes(session.role)) {
    return session.source === "supabase"
      ? session.userId
      : `admin_${session.email.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  }
  return session.userId;
}

export async function POST(request: NextRequest) {
  try {
    const actorId = await resolveAuthenticatedActorId(request);
    if (!actorId) {
      return NextResponse.json(
        { error: "No autorizado. Se requiere sesión autenticada." },
        { status: 401 }
      );
    }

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

    const { operation, prefix, fileName, contentType } = parsed.data;
    const bucket = getS3BucketName();
    const s3 = getS3Client();
    const key = buildS3ObjectKey(prefix, actorId, fileName);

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
