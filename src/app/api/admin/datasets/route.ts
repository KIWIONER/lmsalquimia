import { NextResponse, type NextRequest } from "next/server";
import fs from "fs";
import path from "path";
import {
  GetObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/auth/adminAuth";
import { getS3BucketName, getS3Client } from "@/lib/aws/clients";
import {
  DATASET_INLINE_MAX_BYTES,
  PRESIGN_EXPIRES_SECONDS,
  buildDatasetObjectKey,
} from "@/lib/aws/jobContracts";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

const DatasetSegmentSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/, "Parámetro de dataset inválido");

function sortUnits(units: string[]): string[] {
  return [...units].sort((a, b) => {
    if (a === "consolidated") return 1;
    if (b === "consolidated") return -1;
    return a.localeCompare(b, undefined, { numeric: true });
  });
}

function parseJsonl(text: string): unknown[] {
  if (!text.trim()) return [];
  return text
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function isNotFoundS3Error(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e.name === "NoSuchKey" ||
    e.name === "NotFound" ||
    e.$metadata?.httpStatusCode === 404
  );
}

interface S3DatasetObject {
  exists: boolean;
  sizeBytes: number;
  text: string | null;
  presignedUrl?: string;
}

const EMPTY_S3_OBJECT: S3DatasetObject = {
  exists: false,
  sizeBytes: 0,
  text: null,
};

async function readS3ObjectIfExists(
  s3: ReturnType<typeof getS3Client>,
  bucket: string,
  key: string
): Promise<S3DatasetObject> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const contentLength = res.ContentLength ?? 0;

    if (contentLength > DATASET_INLINE_MAX_BYTES) {
      const presignedUrl = await getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { expiresIn: PRESIGN_EXPIRES_SECONDS }
      );
      return {
        exists: true,
        sizeBytes: contentLength,
        text: null,
        presignedUrl,
      };
    }

    const bodyText = res.Body ? await res.Body.transformToString("utf-8") : "";
    const actualBytes = Buffer.byteLength(bodyText, "utf-8");

    if (actualBytes > DATASET_INLINE_MAX_BYTES) {
      const presignedUrl = await getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { expiresIn: PRESIGN_EXPIRES_SECONDS }
      );
      return {
        exists: true,
        sizeBytes: actualBytes,
        text: null,
        presignedUrl,
      };
    }

    return {
      exists: true,
      sizeBytes: actualBytes,
      text: bodyText,
    };
  } catch (err) {
    if (isNotFoundS3Error(err)) {
      return { exists: false, sizeBytes: 0, text: null };
    }
    throw err;
  }
}

async function loadDatasetsFromS3(asignatura: string, unit: string) {
  const s3 = getS3Client();
  const bucket = getS3BucketName();
  const prefix = `datasets/${asignatura}/`;

  const listRes = await s3.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      Delimiter: "/",
    })
  );

  const rawUnits = (listRes.CommonPrefixes ?? [])
    .map((cp) => cp.Prefix?.slice(prefix.length).replace(/\/+$/, "") ?? "")
    .filter(Boolean);
  const availableUnits = sortUnits(rawUnits);

  const isConsolidated = unit === "consolidated";
  const keys = {
    manifest: buildDatasetObjectKey(
      asignatura,
      unit,
      isConsolidated ? "manifest_subject.json" : "manifest.json"
    ),
    chatml: buildDatasetObjectKey(
      asignatura,
      unit,
      isConsolidated ? "sft_chatml_full.jsonl" : "sft_chatml.jsonl"
    ),
    rag: buildDatasetObjectKey(
      asignatura,
      unit,
      isConsolidated ? "rag_embeddings_full.jsonl" : "rag_embeddings.jsonl"
    ),
    es: isConsolidated
      ? null
      : buildDatasetObjectKey(asignatura, unit, "normalized_es.jsonl"),
    raw: isConsolidated
      ? null
      : buildDatasetObjectKey(asignatura, unit, "raw_extracted.jsonl"),
  };

  const [manifestObj, chatmlObj, ragObj, esObj, rawObj] = await Promise.all([
    readS3ObjectIfExists(s3, bucket, keys.manifest),
    readS3ObjectIfExists(s3, bucket, keys.chatml),
    readS3ObjectIfExists(s3, bucket, keys.rag),
    keys.es
      ? readS3ObjectIfExists(s3, bucket, keys.es)
      : Promise.resolve(EMPTY_S3_OBJECT),
    keys.raw
      ? readS3ObjectIfExists(s3, bucket, keys.raw)
      : Promise.resolve(EMPTY_S3_OBJECT),
  ]);

  const anyExists =
    manifestObj.exists ||
    chatmlObj.exists ||
    ragObj.exists ||
    esObj.exists ||
    rawObj.exists;

  if (!anyExists) {
    return { notFound: true as const, availableUnits };
  }

  const presignedUrls: Record<string, string> = {};
  const registerPresigned = (name: string, obj: { presignedUrl?: string }) => {
    if (obj.presignedUrl) presignedUrls[name] = obj.presignedUrl;
  };
  registerPresigned("manifest", manifestObj);
  registerPresigned("chatml", chatmlObj);
  registerPresigned("rag", ragObj);
  registerPresigned("es", esObj);
  registerPresigned("raw", rawObj);

  const manifest = manifestObj.text ? JSON.parse(manifestObj.text) : null;
  const chatmlPairs = chatmlObj.text ? parseJsonl(chatmlObj.text) : [];
  const ragChunks = ragObj.text ? parseJsonl(ragObj.text) : [];
  const esRecords = esObj.text ? parseJsonl(esObj.text) : [];
  const rawRecords = rawObj.text ? parseJsonl(rawObj.text) : [];

  const truncated = Object.keys(presignedUrls).length > 0;

  return {
    notFound: false as const,
    payload: {
      success: true,
      source: "s3" as const,
      unit,
      availableUnits,
      manifest,
      counts: {
        chatml: chatmlPairs.length,
        rag: ragChunks.length,
        pages: esRecords.length,
      },
      ...(truncated
        ? {
            truncated: true,
            warning:
              "Uno o más archivos superan el límite inline seguro para serverless (~3.5 MB). Usa presignedUrls para descargarlos.",
            presignedUrls,
          }
        : {}),
      data: {
        chatmlPairs,
        ragChunks,
        esRecords,
        rawRecords,
      },
    },
  };
}

function loadDatasetsFromLocal(asignatura: string, unit: string) {
  const datasetsBaseDir = path.resolve(process.cwd(), "data", "datasets");
  const subjectDir = path.resolve(datasetsBaseDir, asignatura);
  const baseDir = path.resolve(subjectDir, unit);

  if (
    !subjectDir.startsWith(datasetsBaseDir + path.sep) ||
    !baseDir.startsWith(subjectDir + path.sep)
  ) {
    return { invalidPath: true as const };
  }

  let availableUnits: string[] = [];
  if (fs.existsSync(subjectDir)) {
    availableUnits = sortUnits(
      fs
        .readdirSync(subjectDir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name)
    );
  }

  if (!fs.existsSync(baseDir)) {
    return { notFound: true as const, availableUnits };
  }

  const manifestPath = path.join(
    baseDir,
    unit === "consolidated" ? "manifest_subject.json" : "manifest.json"
  );
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    : null;

  const chatmlPath = path.join(
    baseDir,
    unit === "consolidated" ? "sft_chatml_full.jsonl" : "sft_chatml.jsonl"
  );
  const chatmlPairs = fs.existsSync(chatmlPath)
    ? parseJsonl(fs.readFileSync(chatmlPath, "utf-8"))
    : [];

  const ragPath = path.join(
    baseDir,
    unit === "consolidated" ? "rag_embeddings_full.jsonl" : "rag_embeddings.jsonl"
  );
  const ragChunks = fs.existsSync(ragPath)
    ? parseJsonl(fs.readFileSync(ragPath, "utf-8"))
    : [];

  const esPath = path.join(baseDir, "normalized_es.jsonl");
  const esRecords = fs.existsSync(esPath)
    ? parseJsonl(fs.readFileSync(esPath, "utf-8"))
    : [];

  const rawPath = path.join(baseDir, "raw_extracted.jsonl");
  const rawRecords = fs.existsSync(rawPath)
    ? parseJsonl(fs.readFileSync(rawPath, "utf-8"))
    : [];

  return {
    notFound: false as const,
    payload: {
      success: true,
      source: "local" as const,
      unit,
      availableUnits,
      manifest,
      counts: {
        chatml: chatmlPairs.length,
        rag: ragChunks.length,
        pages: esRecords.length,
      },
      data: {
        chatmlPairs,
        ragChunks,
        esRecords,
        rawRecords,
      },
    },
  };
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
    const session = token ? await verifyAdminToken(token) : null;
    if (!session) {
      return NextResponse.json({ error: "No autorizado" }, { status: 401 });
    }
    if (session.role === "demo_teacher") {
      return NextResponse.json(
        { error: "El modo Demo Profesor no permite acceder a datasets internos." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const rawAsignatura = searchParams.get("asignatura") || "alimentacion-equilibrada";
    const rawUnit = searchParams.get("unit") || "UD1";

    const parsedAsignatura = DatasetSegmentSchema.safeParse(rawAsignatura);
    const parsedUnit = DatasetSegmentSchema.safeParse(rawUnit);
    if (!parsedAsignatura.success || !parsedUnit.success) {
      return NextResponse.json(
        { error: "Parámetros asignatura o unit inválidos." },
        { status: 400 }
      );
    }

    const asignatura = parsedAsignatura.data;
    const unit = parsedUnit.data;

    const requestedSource = (process.env.DATASETS_SOURCE || "s3").trim().toLowerCase();
    const useLocalFallback =
      requestedSource === "local" && process.env.NODE_ENV !== "production";

    if (useLocalFallback) {
      const localResult = loadDatasetsFromLocal(asignatura, unit);
      if ("invalidPath" in localResult && localResult.invalidPath) {
        return NextResponse.json(
          { error: "Ruta de dataset fuera del directorio permitido." },
          { status: 400 }
        );
      }
      if (localResult.notFound) {
        return NextResponse.json(
          {
            error: `No se encontraron datasets para ${asignatura}/${unit}`,
            availableUnits: localResult.availableUnits,
          },
          { status: 404 }
        );
      }
      return NextResponse.json(localResult.payload);
    }

    const s3Result = await loadDatasetsFromS3(asignatura, unit);
    if (s3Result.notFound) {
      return NextResponse.json(
        {
          error: `No se encontraron datasets para ${asignatura}/${unit}`,
          availableUnits: s3Result.availableUnits,
        },
        { status: 404 }
      );
    }

    return NextResponse.json(s3Result.payload);
  } catch (error: unknown) {
    const logger = createRequestLogger("/api/admin/datasets");
    logger.error("Admin Datasets API Error", { error: getErrorMessage(error) });
    return NextResponse.json(
      {
        error: "No se pudieron cargar los datasets.",
        correlation_id: logger.correlationId,
      },
      { status: 500 }
    );
  }
}
