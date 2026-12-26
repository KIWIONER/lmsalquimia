import { NextResponse, type NextRequest } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createClient } from "@/lib/supabase/server";
import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/auth/adminAuth";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import { ALLOWED_S3_PREFIXES, PRESIGN_EXPIRES_SECONDS } from "@/lib/aws/jobContracts";
import { checkRateLimit } from "@/lib/redis/rateLimiter";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export const dynamic = "force-dynamic";

async function resolveActor(request: NextRequest): Promise<{ isAdmin: boolean; userId: string | null }> {
  const adminToken = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
  if (adminToken) {
    const adminSession = await verifyAdminToken(adminToken);
    if (adminSession?.email) {
      return { isAdmin: true, userId: null };
    }
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return { isAdmin: false, userId: user?.id ?? null };
}

async function canStudentAccessKey(userId: string, key: string): Promise<boolean> {
  const supabase = await createClient();

  // 1. Reportes o certificados generados para el propio usuario
  if (key.startsWith(`generated/reports/${userId}/`) || key.startsWith(`generated/certificates/${userId}/`)) {
    return true;
  }
  if (key.startsWith(`uploads/pdfs/${userId}/`)) {
    return true;
  }

  // 2. Resultado de un async_job propio del usuario (protegido por RLS user_id = auth.uid())
  const { data: ownJob } = await supabase
    .from("async_jobs")
    .select("id")
    .eq("user_id", userId)
    .eq("result_url", key)
    .limit(1)
    .maybeSingle();
  if (ownJob) return true;

  // 3. Documento publicado del catálogo docente en nutricionista.documentos
  if (key.startsWith("uploads/pdfs/")) {
    const bucket = getS3BucketName();
    const s3Uri = `s3://${bucket}/${key}`;
    const { data: pubDoc } = await supabase
      .schema("nutricionista")
      .from("documentos")
      .select("id")
      .eq("estado", "publicado")
      .or(`url.eq.${s3Uri},url.eq.${key}`)
      .limit(1)
      .maybeSingle();
    if (pubDoc) return true;
  }

  return false;
}

function sanitizeS3Key(rawKey: string | null): string | null {
  if (!rawKey) return null;
  let key = rawKey.trim();
  if (key.startsWith("s3://")) {
    const withoutScheme = key.slice(5);
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx === -1) return null;
    key = withoutScheme.slice(slashIdx + 1);
  }
  key = key.replace(/^\/+/, "");
  if (!key || key.includes("..") || key.includes("\\")) return null;
  const allowedPrefix = ALLOWED_S3_PREFIXES.some((p) => key.startsWith(`${p}/`));
  if (!allowedPrefix || !key.toLowerCase().endsWith(".pdf")) return null;
  return key;
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActor(request);
    if (!actor.isAdmin && !actor.userId) {
      return NextResponse.json(
        { error: "No autorizado. Se requiere sesión autenticada." },
        { status: 401 }
      );
    }

    const rawKey = request.nextUrl.searchParams.get("key");
    const key = sanitizeS3Key(rawKey);
    if (!key) {
      return NextResponse.json(
        { error: "Clave S3 inválida o fuera de los prefijos permitidos." },
        { status: 400 }
      );
    }

    if (!actor.isAdmin && actor.userId) {
      const rl = await checkRateLimit(actor.userId, "storage_view");
      if (!rl.allowed) {
        return NextResponse.json(
          {
            error: "Has superado el límite temporal de descargas. Inténtalo más tarde.",
            retryAfterSeconds: rl.retryAfterSeconds,
          },
          {
            status: 429,
            headers: { "Retry-After": String(rl.retryAfterSeconds) },
          }
        );
      }

      const allowed = await canStudentAccessKey(actor.userId, key);
      if (!allowed) {
        return NextResponse.json(
          { error: "Acceso denegado a este recurso." },
          { status: 403 }
        );
      }
    }

    const bucket = getS3BucketName();
    const s3 = getS3Client();
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: "inline",
      ResponseContentType: "application/pdf",
    });

    const signedUrl = await getSignedUrl(s3, command, {
      expiresIn: PRESIGN_EXPIRES_SECONDS,
    });

    return NextResponse.redirect(signedUrl, { status: 307 });
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/storage/view");
    logger.error("Storage View Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudo resolver la visualización del PDF.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
