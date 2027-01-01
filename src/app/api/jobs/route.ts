import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createClient as createSupabaseAdminClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { ADMIN_PANEL_ROLES, getAuthenticatedSession } from "@/lib/auth/sessionAuth";
import { resolveStrictTenantId } from "@/lib/domain/tasks";
import { getS3BucketName, getS3Client, getSQSClient, getSQSQueueUrl } from "@/lib/aws/clients";
import { AsyncJobEnqueueSchema, isS3KeyScopedToTenant } from "@/lib/aws/jobContracts";
import { getCerebroHeaders, getCerebroPyUrl } from "@/lib/shared/cerebroClient";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function getServiceSupabase() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      "Faltan SUPABASE_URL/NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SECRET_KEY."
    );
  }
  return createSupabaseAdminClient(url, serviceKey);
}

function resolveJobUserId(supabaseUserId?: string): string {
  const cleanUserId = (supabaseUserId || "").trim();
  if (!cleanUserId) {
    throw new Error("Se requiere una identidad de usuario autenticada para crear el job.");
  }
  return cleanUserId;
}

interface StructuredCardPayload {
  titulo?: string;
  contenido?: string;
  orden?: number;
}

async function runLocalPdfJob(params: {
  serviceDb: ReturnType<typeof getServiceSupabase>;
  jobId: string;
  s3Key: string;
  documentoId?: string;
  mode: "local_gpu" | "prod_api";
}) {
  const { serviceDb, jobId, s3Key, documentoId, mode } = params;
  try {
    // RACE-3: Transición atómica pending -> processing (CAS). Si otro worker ya tomó el job, abortar.
    const { data: claimed } = await serviceDb
      .schema("lmsalquimia")
      .from("async_jobs")
      .update({ status: "processing", attempts: 1 })
      .eq("id", jobId)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();

    if (!claimed) {
      return;
    }

    const bucket = getS3BucketName();
    const signedUrl = await getSignedUrl(
      getS3Client(),
      new GetObjectCommand({ Bucket: bucket, Key: s3Key }),
      { expiresIn: 300 }
    );

    const cerebroPyUrl = getCerebroPyUrl();
    const pyRes = await fetch(`${cerebroPyUrl}/api/pdf/structure-4layers`, {
      method: "POST",
      headers: getCerebroHeaders(),
      body: JSON.stringify({ s3_key: s3Key, pdf_url: signedUrl, mode }),
    });
    if (!pyRes.ok) {
      const errText = await pyRes.text();
      throw new Error(`cerebro-py error (${pyRes.status}): ${errText}`);
    }

    const pyData = await pyRes.json();
    const cards: StructuredCardPayload[] = Array.isArray(pyData.cards) ? pyData.cards : [];
    const report = pyData.report || {};

    if (documentoId && cards.length > 0) {
      const joinedContent = cards
        .map((c: StructuredCardPayload) => `## ${c.titulo || "Tema"}\n${c.contenido || ""}`)
        .join("\n\n");
      await serviceDb
        .schema(DB_SCHEMA)
        .from("documentos")
        .update({
          contenido: joinedContent,
          verification_report: report,
        })
        .eq("id", documentoId);

      await serviceDb
        .schema(DB_SCHEMA)
        .from("tarjetas")
        .delete()
        .eq("documento_id", documentoId);

      const rows = cards.map((c: StructuredCardPayload, idx: number) => ({
        documento_id: documentoId,
        titulo: c.titulo || `Tema #${idx + 1}`,
        contenido: c.contenido || "",
        orden: c.orden ?? idx,
        needs_review: true,
        updated_at: new Date().toISOString(),
      }));
      await serviceDb.schema(DB_SCHEMA).from("tarjetas").insert(rows);
    }

    await serviceDb
      .schema("lmsalquimia")
      .from("async_jobs")
      .update({
        status: "completed",
        result_payload: {
          total_cards: cards.length,
          verification_report: report,
          mode,
          documento_id: documentoId || null,
        },
      })
      .eq("id", jobId);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Error procesando PDF en local";
    await serviceDb
      .schema("lmsalquimia")
      .from("async_jobs")
      .update({ status: "failed", error_message: msg })
      .eq("id", jobId);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getAuthenticatedSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "No autorizado. Se requiere sesión Supabase o de administrador." },
        { status: 401 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = AsyncJobEnqueueSchema.safeParse(rawBody);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Contrato de trabajo asíncrono inválido.",
          details: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { jobType, payload } = parsed.data;
    const jobId = randomUUID();
    const correlationId = request.headers.get("x-correlation-id") || randomUUID();
    const createdAt = new Date().toISOString();
    const inputKey = "s3Key" in payload ? payload.s3Key : null;

    const serviceDb = getServiceSupabase();

    if (jobType === "pdf_structure" && !ADMIN_PANEL_ROLES.includes(session.role)) {
      return NextResponse.json(
        { error: "Solo docentes aprobados o administradores pueden estructurar PDFs." },
        { status: 403 }
      );
    }

    const jobUserId = resolveJobUserId(session.userId);
    const tenantId = await resolveStrictTenantId(serviceDb, jobUserId);
    if (!tenantId) {
      return NextResponse.json(
        { error: "Tu cuenta no tiene un centro asignado válido." },
        { status: 403 }
      );
    }

    if ("s3Key" in payload && !isS3KeyScopedToTenant(payload.s3Key, tenantId)) {
      return NextResponse.json(
        { error: "La clave de archivo S3 no pertenece a tu centro." },
        { status: 403 }
      );
    }
    const contentHash =
      rawBody && typeof rawBody === "object"
        ? typeof (rawBody as Record<string, unknown>).contentHash === "string"
          ? String((rawBody as Record<string, unknown>).contentHash).trim() || null
          : typeof (rawBody as Record<string, unknown>).content_hash === "string"
            ? String((rawBody as Record<string, unknown>).content_hash).trim() || null
            : null
        : null;

    const { error: dbError } = await serviceDb
      .schema("lmsalquimia")
      .from("async_jobs")
      .insert([
      {
        id: jobId,
        user_id: jobUserId,
        type: jobType,
        status: "pending",
        input_key: inputKey,
        correlation_id: correlationId,
        ...(contentHash ? { content_hash: contentHash } : {}),
      },
    ]);

    if (dbError) {
      if ((dbError as { code?: string }).code === "23505") {
        return NextResponse.json(
          {
            error: "Ya existe un trabajo de estructuración activo para este PDF.",
            correlation_id: correlationId,
          },
          { status: 409 }
        );
      }
      const logger = createRequestLogger("/api/jobs", correlationId, jobUserId);
      logger.error("Error insertando async_job en Supabase", {
        error: getErrorMessage(dbError),
      });
      return NextResponse.json(
        {
          error: "No se pudo registrar el trabajo en base de datos.",
          correlation_id: logger.correlationId,
        },
        { status: 500 }
      );
    }

    const useLocalGpu =
      jobType === "pdf_structure" &&
      (process.env.USE_LOCAL_CEREBRO === "true" ||
        (process.env.NODE_ENV !== "production" &&
          "mode" in payload &&
          payload.mode === "local_gpu"));

    if (useLocalGpu && "s3Key" in payload) {
      void runLocalPdfJob({
        serviceDb,
        jobId,
        s3Key: payload.s3Key,
        documentoId: payload.documentoId,
        mode: "local_gpu",
      });

      return NextResponse.json(
        {
          jobId,
          status: "pending",
          jobType,
          executionMode: "local_gpu",
          correlationId,
          createdAt,
        },
        { status: 202 }
      );
    }

    try {
      const sqs = getSQSClient();
      const queueUrl = getSQSQueueUrl();
      await sqs.send(
        new SendMessageCommand({
          QueueUrl: queueUrl,
          MessageBody: JSON.stringify({
            job_id: jobId,
            user_id: jobUserId,
            tenant_id: tenantId,
            owner_id: jobUserId,
            job_type: jobType,
            payload,
            correlation_id: correlationId,
            created_at: createdAt,
          }),
        })
      );
    } catch (sqsError: unknown) {
      const details = sqsError instanceof Error ? sqsError.message : "Error SQS";
      await serviceDb
        .schema("lmsalquimia")
        .from("async_jobs")
        .update({ status: "failed", error_message: `Error encolando en SQS: ${details}` })
        .eq("id", jobId);

      return NextResponse.json(
        { error: "No se pudo encolar el trabajo en SQS.", jobId },
        { status: 502 }
      );
    }

    return NextResponse.json(
      {
        jobId,
        status: "pending",
        jobType,
        executionMode: "sqs_lambda",
        correlationId,
        createdAt,
      },
      { status: 202 }
    );
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/jobs");
    logger.error("POST /api/jobs Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "Error procesando solicitud asíncrona.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
