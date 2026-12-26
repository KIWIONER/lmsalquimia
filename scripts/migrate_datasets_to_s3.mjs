#!/usr/bin/env node
/**
 * Migración idempotente de data/datasets/* hacia AWS S3 (prefijo datasets/).
 *
 * Modos:
 *   node scripts/migrate_datasets_to_s3.mjs            # --dry-run (por defecto)
 *   node scripts/migrate_datasets_to_s3.mjs --probe    # Prueba PutObject + ListBucket + GetObject sobre 1 archivo
 *   node scripts/migrate_datasets_to_s3.mjs --apply    # Sube todos los archivos con verificación SHA-256
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const ROOT_DIR = process.cwd();
const DATASETS_DIR = path.resolve(ROOT_DIR, "data", "datasets");
const ENV_LOCAL_PATH = path.resolve(ROOT_DIR, ".env.local");

function loadEnvLocal() {
  if (!fs.existsSync(ENV_LOCAL_PATH)) return;
  const lines = fs.readFileSync(ENV_LOCAL_PATH, "utf-8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function getContentType(filePath) {
  if (filePath.endsWith(".jsonl")) return "application/x-ndjson; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

async function streamToBuffer(body) {
  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildS3Client() {
  const region = process.env.AWS_REGION || "eu-west-1";
  const bucket = process.env.AWS_S3_BUCKET;
  if (!bucket) {
    throw new Error("AWS_S3_BUCKET no está definido en el entorno/.env.local.");
  }
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  const s3 = new S3Client({
    region,
    credentials:
      accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
  });
  return { s3, bucket, region };
}

async function verifyRemoteSha256(s3, bucket, key, expectedSha256) {
  const getRes = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const remoteBuffer = await streamToBuffer(getRes.Body);
  const remoteSha256 = sha256Hex(remoteBuffer);
  if (remoteSha256 !== expectedSha256) {
    throw new Error(
      `SHA-256 mismatch en ${key}: local=${expectedSha256} remote=${remoteSha256}`
    );
  }
  return remoteBuffer.length;
}

async function run() {
  loadEnvLocal();

  const args = new Set(process.argv.slice(2));
  const isApply = args.has("--apply");
  const isProbe = args.has("--probe");
  const mode = isApply ? "apply" : isProbe ? "probe" : "dry-run";

  const files = walkFiles(DATASETS_DIR);
  if (files.length === 0) {
    console.error(`No se encontraron archivos en ${DATASETS_DIR}`);
    process.exit(1);
  }

  const manifest = files.map((filePath) => {
    const rel = path.relative(DATASETS_DIR, filePath).split(path.sep).join("/");
    const buf = fs.readFileSync(filePath);
    return {
      filePath,
      key: `datasets/${rel}`,
      size: buf.length,
      sha256: sha256Hex(buf),
      contentType: getContentType(filePath),
      buffer: buf,
    };
  });

  const totalBytes = manifest.reduce((acc, item) => acc + item.size, 0);
  console.log(
    `[migrate_datasets_to_s3] mode=${mode} files=${manifest.length} total_kb=${(totalBytes / 1024).toFixed(2)}`
  );

  if (mode === "dry-run") {
    for (const item of manifest) {
      console.log(
        `DRY-RUN  ${item.key}  size=${item.size}  sha256=${item.sha256.slice(0, 12)}...`
      );
    }
    console.log("Ejecuta con --probe para verificar permisos S3 o --apply para subir todos.");
    return;
  }

  const { s3, bucket, region } = buildS3Client();
  console.log(`[migrate_datasets_to_s3] bucket=${bucket} region=${region}`);

  if (mode === "probe") {
    const target =
      manifest.find((m) => m.key.endsWith("manifest_subject.json")) || manifest[0];

    console.log(`PROBE 1/3 s3:PutObject -> s3://${bucket}/${target.key}`);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: target.key,
        Body: target.buffer,
        ContentType: target.contentType,
        Metadata: { sha256: target.sha256 },
      })
    );
    console.log("  OK s3:PutObject");

    console.log(`PROBE 2/3 s3:ListBucket -> prefix=datasets/`);
    const listRes = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "datasets/",
        MaxKeys: 5,
      })
    );
    const found = (listRes.Contents || []).some((obj) => obj.Key === target.key);
    if (!found) {
      throw new Error(`ListObjectsV2 no devolvió ${target.key}`);
    }
    console.log(`  OK s3:ListBucket (encontrado ${target.key})`);

    console.log(`PROBE 3/3 s3:GetObject + SHA-256 -> s3://${bucket}/${target.key}`);
    const verifiedSize = await verifyRemoteSha256(s3, bucket, target.key, target.sha256);
    console.log(
      `  OK s3:GetObject size=${verifiedSize} sha256=${target.sha256}`
    );
    return;
  }

  let uploaded = 0;
  let skipped = 0;

  for (const item of manifest) {
    let needsUpload = true;
    try {
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: item.key }));
      if (
        head.ContentLength === item.size &&
        head.Metadata?.sha256 === item.sha256
      ) {
        needsUpload = false;
      }
    } catch {
      needsUpload = true;
    }

    if (!needsUpload) {
      skipped += 1;
      console.log(`SKIP     ${item.key} (ya existe con mismo tamaño y SHA-256)`);
      continue;
    }

    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: item.key,
        Body: item.buffer,
        ContentType: item.contentType,
        Metadata: { sha256: item.sha256 },
      })
    );
    await verifyRemoteSha256(s3, bucket, item.key, item.sha256);
    uploaded += 1;
    console.log(
      `UPLOADED ${item.key}  size=${item.size}  sha256=${item.sha256.slice(0, 12)}... (verificado)`
    );
  }

  console.log(
    `[migrate_datasets_to_s3] COMPLETADO uploaded=${uploaded} skipped=${skipped} total=${manifest.length}`
  );
}

run().catch((err) => {
  console.error("[migrate_datasets_to_s3] ERROR:", err?.name, err?.message || err);
  process.exit(1);
});
