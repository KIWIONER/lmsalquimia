"""
Script de Ingesta, Transformación y Generación de Datasets Reales por Unidad Didáctica.
LMS Alquimia - Preparación de Datos para ML & RAG.
"""

import os
import sys
import json
import httpx
from pathlib import Path
from dotenv import load_dotenv

load_dotenv(".env.local")

from services.pdf_extractor import extract_pdf_to_clean_records
from services.translator import normalize_records_to_spanish
from services.chunker import create_hierarchical_chunks
from services.qa_generator import generate_instruction_pairs
from services.hash_manager import compute_content_hash, compute_embed_hash
from services.s3_catalog import validate_s3_key

# Catálogo completo oficial de las 11 Unidades Didácticas de Alimentación Equilibrada
SUBJECT_CATALOG = {
    "UD1": {
        "nombre": "UD1.Conceptos basicos",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD1.Conceptos%20basicos",
        "archivo": "UD1.Conceptos basicos.pdf",
        "orden": 0
    },
    "UD2": {
        "nombre": "UD2.MACRONUTRIENTES E METABOLISMO ENERXETICO",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD2.MACRONUTRIENTES%20E%20METABOLISMO%20ENERXETICO.pdf",
        "archivo": "UD2.MACRONUTRIENTES E METABOLISMO ENERXETICO.pdf",
        "orden": 1
    },
    "UD3": {
        "nombre": "UD3. Micronutrientes e auga",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD3.%20Micronutrientes%20e%20auga_.pdf",
        "archivo": "UD3. Micronutrientes e auga.pdf",
        "orden": 2
    },
    "UD4": {
        "nombre": "UD4. OS ALIMENTOS",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD4.%20OS%20ALIMENTOS.PDF.pdf",
        "archivo": "UD4. OS ALIMENTOS.pdf",
        "orden": 3
    },
    "UD5": {
        "nombre": "UD5. ENERXIA E REQUISITOS ENERXETICOS",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD5.%20ENERXIA%20E%20REQUISITOS%20ENERXETICOS.pdf",
        "archivo": "UD5. ENERXIA E REQUISITOS ENERXETICOS.pdf",
        "orden": 4
    },
    "UD6": {
        "nombre": "UD6. HIST.CLINICA, ANAMNESE E AVAL.CLINICA",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD6.%20HISTORIA%20CLINICA,%20ANAMNESE%20E%20AVALIACION%20CLINICA.pdf",
        "archivo": "UD6. HIST.CLINICA, ANAMNESE E AVAL.CLINICA.pdf",
        "orden": 5
    },
    "UD7": {
        "nombre": "UD7.VALORACION BIOQUIMICA",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD7.VALORACION%20BIOQUIMICA.pdf",
        "archivo": "UD7.VALORACION BIOQUIMICA.pdf",
        "orden": 6
    },
    "UD8": {
        "nombre": "UD8. Valoracion nutricional",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD8.%20Valoracion%20nutricional.pdf",
        "archivo": "UD8. Valoracion nutricional.pdf",
        "orden": 7
    },
    "UD9": {
        "nombre": "UD9.VALORACION DA INXESTION DIETETICA",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD9.VALORACION%20DA%20INXESTION%20DIETETICA.pdf",
        "archivo": "UD9.VALORACION DA INXESTION DIETETICA.pdf",
        "orden": 8
    },
    "UD10": {
        "nombre": "UD10.Aliment. equilibrada para persoas sas",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD10.Alimentacion%20equilibrada%20para%20persoas%20sas",
        "archivo": "UD10.Aliment. equilibrada para persoas sas.pdf",
        "orden": 9
    },
    "UD11": {
        "nombre": "UD11.ALIMENTACION NAS DIFERENTES ETAPAS DA VIDA",
        "url": "https://ybqzcxabblyzqhezanaf.supabase.co/storage/v1/object/public/cerebro-nutricionista/dietetica-nutricion/alimentacion-equilibrada/UD11.ALIMENTACION%20E%20NUTRICION%20NAS%20DIFERENTES%20ETAPAS%20DA%20VIDA.pdf",
        "archivo": "UD11.ALIMENTACION NAS DIFERENTES ETAPAS DA VIDA.pdf",
        "orden": 10
    }
}


def ingest_unit(
    unit_key: str = "UD1",
    asignatura: str = "alimentacion-equilibrada",
    write_local_backup: bool = False,
) -> dict:
    unit_info = SUBJECT_CATALOG.get(unit_key)
    if not unit_info:
        print(f"❌ Error: Unidad '{unit_key}' no encontrada en el catálogo.")
        return {}

    print(f"\n=======================================================")
    print(f"🚀 INGESTANDO DATOS REALES: {unit_key} - {unit_info['nombre']}")
    print(f"=======================================================")

    # 1. Descargar PDF real desde Supabase Storage
    print(f"📥 1. Descargando PDF desde Supabase Storage...")
    resp = httpx.get(unit_info["url"], timeout=60.0)
    resp.raise_for_status()
    pdf_bytes = resp.content
    print(f"   ✓ Descargado con éxito: {len(pdf_bytes):,} bytes")

    # 2. Extracción BBox y De-hyphenation
    print(f"✂️  2. Extrayendo texto limpio (BBox Crop 8% y filtro de preliminares)...")
    raw_records = extract_pdf_to_clean_records(
        pdf_source=pdf_bytes,
        asignatura=asignatura,
        doc_name=unit_info["archivo"]
    )
    print(f"   ✓ Páginas pedagógicas extraídas: {len(raw_records)}")

    # 3. Normalización Lingüística (Gallego -> Castellano)
    print(f"🌐 3. Normalizando glosario clínico (Gallego ➔ Castellano con motor neural)...")
    es_records = normalize_records_to_spanish(raw_records)
    print(f"   ✓ Registros traducidos y re-hasheados: {len(es_records)}")

    # 4. Chunking Jerárquico (Padre / Hijo)
    print(f"🧩 4. Generando troceado semántico jerárquico Padre/Hijo...")
    parents, children = create_hierarchical_chunks(es_records)
    print(f"   ✓ Macro-chunks Padres: {len(parents)}")
    print(f"   ✓ Micro-chunks Hijos (con linaje de contexto inyectado): {len(children)}")

    # 5. Generación de Pares QA ChatML Supervisados
    print(f"💎 5. Sintetizando pares de instrucción ChatML con Profesor Alquimia...")
    chatml_pairs = generate_instruction_pairs(children)
    print(f"   ✓ Pares formativos ChatML validados por guardrails: {len(chatml_pairs)}")

    # 6. Guardar Datasets Inmutables en AWS S3 (y backup local opcional)
    def _upload_dataset_bytes(key: str, content: str, content_type: str) -> None:
        import boto3

        bucket = os.environ.get("AWS_S3_BUCKET")
        if not bucket:
            raise RuntimeError("AWS_S3_BUCKET no está configurado en el entorno.")
        region = os.environ.get("AWS_REGION", "eu-west-1")
        s3 = boto3.client("s3", region_name=region)
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=content.encode("utf-8"),
            ContentType=content_type,
        )

    s3_prefix = f"datasets/{asignatura}/{unit_key}"
    validate_s3_key(f"{s3_prefix}/manifest.json")
    raw_jsonl = "".join(r.model_dump_json() + "\n" for r in raw_records)
    es_jsonl = "".join(r.model_dump_json() + "\n" for r in es_records)

    rag_rows = []
    for c in children:
        c_hash = compute_content_hash(c.contenido_markdown)
        e_hash = compute_embed_hash(c_hash)
        rag_rows.append(
            json.dumps(
                {
                    "id": c.id,
                    "parent_id": c.parent_id,
                    "asignatura": c.asignatura,
                    "seccion": c.seccion,
                    "pagina_inicio": c.pagina_inicio,
                    "pagina_fin": c.pagina_fin,
                    "content_hash": c_hash,
                    "embed_hash": e_hash,
                    "text_for_embedding": c.contenido_markdown,
                    "metadata": c.metadata.model_dump(),
                },
                ensure_ascii=False,
            )
        )
    rag_jsonl = "\n".join(rag_rows) + ("\n" if rag_rows else "")
    sft_jsonl = "".join(
        json.dumps(item, ensure_ascii=False) + "\n" for item in chatml_pairs
    )

    total_words = sum(c.metadata.num_palabras for c in children)
    manifest_keys = [
        f"{s3_prefix}/raw_extracted.jsonl",
        f"{s3_prefix}/normalized_es.jsonl",
        f"{s3_prefix}/rag_embeddings.jsonl",
        f"{s3_prefix}/sft_chatml.jsonl",
    ]
    manifest = {
        "unit": unit_key,
        "asignatura": asignatura,
        "nombre_oficial": unit_info["nombre"],
        "paginas_pedagogicas": len(raw_records),
        "macro_chunks_padres": len(parents),
        "micro_chunks_hijos": len(children),
        "chatml_ejemplos_sft": len(chatml_pairs),
        "total_palabras_hijos": total_words,
        "archivos_generados": manifest_keys,
    }
    manifest_json = json.dumps(manifest, indent=2, ensure_ascii=False)

    _upload_dataset_bytes(
        f"{s3_prefix}/raw_extracted.jsonl", raw_jsonl, "application/x-ndjson; charset=utf-8"
    )
    _upload_dataset_bytes(
        f"{s3_prefix}/normalized_es.jsonl", es_jsonl, "application/x-ndjson; charset=utf-8"
    )
    _upload_dataset_bytes(
        f"{s3_prefix}/rag_embeddings.jsonl", rag_jsonl, "application/x-ndjson; charset=utf-8"
    )
    _upload_dataset_bytes(
        f"{s3_prefix}/sft_chatml.jsonl", sft_jsonl, "application/x-ndjson; charset=utf-8"
    )
    _upload_dataset_bytes(
        f"{s3_prefix}/manifest.json", manifest_json, "application/json; charset=utf-8"
    )

    if write_local_backup:
        output_dir = Path("data/datasets") / asignatura / unit_key
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "raw_extracted.jsonl").write_text(raw_jsonl, encoding="utf-8")
        (output_dir / "normalized_es.jsonl").write_text(es_jsonl, encoding="utf-8")
        (output_dir / "rag_embeddings.jsonl").write_text(rag_jsonl, encoding="utf-8")
        (output_dir / "sft_chatml.jsonl").write_text(sft_jsonl, encoding="utf-8")
        (output_dir / "manifest.json").write_text(manifest_json, encoding="utf-8")

    print(f"\n📁 Artefactos subidos a S3: {s3_prefix}")
    print(f"   • raw_extracted.jsonl: {len(raw_records)} registros")
    print(f"   • normalized_es.jsonl: {len(es_records)} registros")
    print(f"   • rag_embeddings.jsonl: {len(children)} micro-tarjetas RAG")
    print(f"   • sft_chatml.jsonl: {len(chatml_pairs)} pares ChatML para Fine-Tuning")
    print("=======================================================\n")

    return {
        "unit": unit_key,
        "children": children,
        "chatml_pairs": chatml_pairs,
        "raw_records": raw_records,
        "es_records": es_records,
        "manifest": manifest,
    }


def consolidate_subject(
    asignatura: str = "alimentacion-equilibrada",
    write_local_backup: bool = False,
):
    """
    Consolida todos los datasets de las unidades procesadas en un único corpus unificado en S3.
    """
    import boto3

    bucket = os.environ.get("AWS_S3_BUCKET")
    if not bucket:
        raise RuntimeError("AWS_S3_BUCKET no está configurado en el entorno.")
    region = os.environ.get("AWS_REGION", "eu-west-1")
    s3 = boto3.client("s3", region_name=region)

    prefix = f"datasets/{asignatura}/"
    list_res = s3.list_objects_v2(Bucket=bucket, Prefix=prefix, Delimiter="/")
    unit_names = sorted(
        [
            cp["Prefix"][len(prefix) :].rstrip("/")
            for cp in list_res.get("CommonPrefixes", [])
        ]
    )

    all_chatml = []
    all_rag = []
    total_words = 0
    total_pages = 0
    units_included = []

    def _get_s3_text(key: str) -> str | None:
        try:
            obj = s3.get_object(Bucket=bucket, Key=key)
            return obj["Body"].read().decode("utf-8")
        except Exception:
            return None

    for unit_name in unit_names:
        if not unit_name or unit_name == "consolidated":
            continue

        chatml_text = _get_s3_text(f"{prefix}{unit_name}/sft_chatml.jsonl")
        rag_text = _get_s3_text(f"{prefix}{unit_name}/rag_embeddings.jsonl")
        manifest_text = _get_s3_text(f"{prefix}{unit_name}/manifest.json")

        if chatml_text is not None and rag_text is not None:
            units_included.append(unit_name)
            all_chatml.extend([ln.strip() for ln in chatml_text.splitlines() if ln.strip()])
            all_rag.extend([ln.strip() for ln in rag_text.splitlines() if ln.strip()])

        if manifest_text:
            m = json.loads(manifest_text)
            total_words += m.get("total_palabras_hijos", 0)
            total_pages += m.get("paginas_pedagogicas", 0)

    sft_full = "\n".join(all_chatml) + ("\n" if all_chatml else "")
    rag_full = "\n".join(all_rag) + ("\n" if all_rag else "")

    subject_manifest = {
        "asignatura": asignatura,
        "unidades_procesadas": units_included,
        "total_unidades": len(units_included),
        "total_paginas_pedagogicas": total_pages,
        "total_micro_chunks_rag": len(all_rag),
        "total_pares_chatml_sft": len(all_chatml),
        "total_palabras_corpus": total_words,
    }
    manifest_full = json.dumps(subject_manifest, indent=2, ensure_ascii=False)

    s3.put_object(
        Bucket=bucket,
        Key=f"{prefix}consolidated/sft_chatml_full.jsonl",
        Body=sft_full.encode("utf-8"),
        ContentType="application/x-ndjson; charset=utf-8",
    )
    s3.put_object(
        Bucket=bucket,
        Key=f"{prefix}consolidated/rag_embeddings_full.jsonl",
        Body=rag_full.encode("utf-8"),
        ContentType="application/x-ndjson; charset=utf-8",
    )
    s3.put_object(
        Bucket=bucket,
        Key=f"{prefix}consolidated/manifest_subject.json",
        Body=manifest_full.encode("utf-8"),
        ContentType="application/json; charset=utf-8",
    )

    if write_local_backup:
        consolidated_dir = Path("data/datasets") / asignatura / "consolidated"
        consolidated_dir.mkdir(parents=True, exist_ok=True)
        (consolidated_dir / "sft_chatml_full.jsonl").write_text(sft_full, encoding="utf-8")
        (consolidated_dir / "rag_embeddings_full.jsonl").write_text(rag_full, encoding="utf-8")
        (consolidated_dir / "manifest_subject.json").write_text(manifest_full, encoding="utf-8")

    print("\n🏆 CORPUS CONSOLIDADO SUBIDO A S3 CON ÉXITO:")
    print(f"   • Unidades unificadas: {', '.join(units_included)}")
    print(f"   • Total micro-chunks RAG: {len(all_rag)}")
    print(f"   • Total pares ChatML SFT: {len(all_chatml)}")
    print(f"   • Total palabras: {total_words:,}")
    print(f"   • Ubicación: s3://{bucket}/{prefix}consolidated/\n")


def ingest_all(
    asignatura: str = "alimentacion-equilibrada",
    write_local_backup: bool = False,
):
    """Procesa en lote las 11 unidades didácticas y las consolida."""
    print(f"📦 INICIANDO INGESTA COMPLETA DE TODA LA ASIGNATURA: {asignatura.upper()}")
    for key in SUBJECT_CATALOG.keys():
        try:
            ingest_unit(key, asignatura=asignatura, write_local_backup=write_local_backup)
        except Exception as e:
            print(f"⚠️ Error procesando {key}: {e}. Continuando con la siguiente...")

    consolidate_subject(asignatura=asignatura, write_local_backup=write_local_backup)


if __name__ == "__main__":
    raw_args = sys.argv[1:]
    write_backup = "--write-local-backup" in raw_args
    args = [a for a in raw_args if a != "--write-local-backup"]
    if not args or args[0] in ["--all", "-a", "all"]:
        ingest_all(write_local_backup=write_backup)
    elif args[0] in ["--consolidate", "-c"]:
        consolidate_subject(write_local_backup=write_backup)
    else:
        for u in args:
            try:
                ingest_unit(u, write_local_backup=write_backup)
            except Exception as e:
                print(f"⚠️ Error procesando {u}: {e}")
        consolidate_subject(write_local_backup=write_backup)
