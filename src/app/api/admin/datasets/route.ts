import { NextResponse, type NextRequest } from "next/server";
import fs from "fs";
import path from "path";
import { z } from "zod";
import { verifyAdminToken, ADMIN_COOKIE_NAME } from "@/lib/auth/adminAuth";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

const DatasetSegmentSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/, "Parámetro de dataset inválido");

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

    const datasetsBaseDir = path.resolve(process.cwd(), "data", "datasets");
    const subjectDir = path.resolve(datasetsBaseDir, asignatura);
    const baseDir = path.resolve(subjectDir, unit);

    if (
      !subjectDir.startsWith(datasetsBaseDir + path.sep) ||
      !baseDir.startsWith(subjectDir + path.sep)
    ) {
      return NextResponse.json(
        { error: "Ruta de dataset fuera del directorio permitido." },
        { status: 400 }
      );
    }
    
    // Obtener lista de unidades disponibles en disco
    let availableUnits: string[] = [];
    if (fs.existsSync(subjectDir)) {
      availableUnits = fs
        .readdirSync(subjectDir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name)
        .sort((a, b) => {
          if (a === "consolidated") return 1;
          if (b === "consolidated") return -1;
          return a.localeCompare(b, undefined, { numeric: true });
        });
    }

    if (!fs.existsSync(baseDir)) {
      return NextResponse.json(
        {
          error: `No se encontraron datasets para ${asignatura}/${unit}`,
          availableUnits,
        },
        { status: 404 }
      );
    }

    // 1. Leer Manifest
    const manifestPath = path.join(
      baseDir,
      unit === "consolidated" ? "manifest_subject.json" : "manifest.json"
    );
    const manifest = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
      : null;

    // 2. Leer Pares ChatML
    const chatmlPath = path.join(
      baseDir,
      unit === "consolidated" ? "sft_chatml_full.jsonl" : "sft_chatml.jsonl"
    );
    const chatmlPairs = fs.existsSync(chatmlPath)
      ? fs
          .readFileSync(chatmlPath, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

    // 3. Leer Micro-chunks RAG
    const ragPath = path.join(
      baseDir,
      unit === "consolidated" ? "rag_embeddings_full.jsonl" : "rag_embeddings.jsonl"
    );
    const ragChunks = fs.existsSync(ragPath)
      ? fs
          .readFileSync(ragPath, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

    // 4. Leer Traducción Castellano (solo para unidades individuales)
    const esPath = path.join(baseDir, "normalized_es.jsonl");
    const esRecords = fs.existsSync(esPath)
      ? fs
          .readFileSync(esPath, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

    // 5. Leer Original Gallego (solo para unidades individuales)
    const rawPath = path.join(baseDir, "raw_extracted.jsonl");
    const rawRecords = fs.existsSync(rawPath)
      ? fs
          .readFileSync(rawPath, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];

    return NextResponse.json({
      success: true,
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
    });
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
