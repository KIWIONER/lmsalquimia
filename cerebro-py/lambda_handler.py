import asyncio
import json
import logging
import os
from typing import Any, Dict, List, Optional

from pydantic import ValidationError

from schemas.async_job import (
    AsyncJobMessage,
    GenerateQuizLongJobPayload,
    PdfStructureJobPayload,
    ProgressReportJobPayload,
    validate_s3_key_for_tenant,
)
from schemas.quiz import QuizGenerationRequest
from services.guardrails import validate_pdf_bytes_before_processing
from services.health_pdf_pipeline import process_pdf_with_4_layers
from services.job_repository import JobRepository, SupabaseJobRepository
from services.quiz_service import generate_adaptive_quiz

logger = logging.getLogger("alquimia_lambda_worker")
logger.setLevel(logging.INFO)


class TerminalPdfValidationError(ValueError):
    """Error determinista no transitorio: marcar failed en BD sin reintentar en SQS/DLQ."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message


def _get_s3_client():
    import boto3

    return boto3.client("s3")


def _process_pdf_job(
    msg: AsyncJobMessage,
    s3_client: Any,
    bucket: str,
) -> Dict[str, Any]:
    if not isinstance(msg.payload, PdfStructureJobPayload):
        raise TerminalPdfValidationError("INVALID_PAYLOAD", "Payload incompatible con pdf_structure.")

    try:
        s3_key = validate_s3_key_for_tenant(msg.payload.resolved_s3_key(), msg.tenant_id)
    except ValueError as exc:
        raise TerminalPdfValidationError("TENANT_S3_KEY_VIOLATION", str(exc)) from exc

    obj = s3_client.get_object(Bucket=bucket, Key=s3_key)
    pdf_bytes = obj["Body"].read()

    # Validación temprana determinista: cifrado / corrupto / exceso de páginas -> terminal sin retry.
    ok, err_code, err_msg = validate_pdf_bytes_before_processing(pdf_bytes)
    if not ok:
        raise TerminalPdfValidationError(err_code or "PDF_INVALID", err_msg or "PDF inválido.")

    pipeline_outcome = asyncio.run(process_pdf_with_4_layers(pdf_bytes, mode="prod_api"))
    cards = pipeline_outcome.get("cards", [])
    report = pipeline_outcome.get("report", {})

    result_key = f"tenants/{msg.tenant_id}/generated/reports/{msg.user_id}/{msg.job_id}.json"
    result_body = json.dumps(
        {
            "job_id": msg.job_id,
            "tenant_id": msg.tenant_id,
            "owner_id": msg.owner_id,
            "total_cards": len(cards),
            "cards": cards,
            "verification_report": report,
        },
        ensure_ascii=False,
    ).encode("utf-8")

    s3_client.put_object(
        Bucket=bucket,
        Key=result_key,
        Body=result_body,
        ContentType="application/json",
    )

    return {
        "result_url": result_key,
        "result_payload": {
            "total_cards": len(cards),
            "s3_result_key": result_key,
            "verification_report": report,
        },
    }


def _process_quiz_job(msg: AsyncJobMessage) -> Dict[str, Any]:
    if not isinstance(msg.payload, GenerateQuizLongJobPayload):
        raise TerminalPdfValidationError("INVALID_PAYLOAD", "Payload incompatible con generate_quiz_long.")

    req = QuizGenerationRequest(
        tenant_id=msg.tenant_id,
        topics=msg.payload.topics,
        difficulty=msg.payload.difficulty,
        numQuestions=min(25, msg.payload.numQuestions),
        mode=msg.payload.mode,
        sessionId=msg.job_id,
    )
    quiz_res = asyncio.run(generate_adaptive_quiz(req))
    return {
        "result_url": None,
        "result_payload": quiz_res.model_dump(),
    }


def _process_report_job(msg: AsyncJobMessage) -> Dict[str, Any]:
    if not isinstance(msg.payload, ProgressReportJobPayload):
        raise TerminalPdfValidationError("INVALID_PAYLOAD", "Payload incompatible con progress_report.")

    return {
        "result_url": None,
        "result_payload": {
            "user_id": msg.user_id,
            "tenant_id": msg.tenant_id,
            "period_days": msg.payload.periodDays,
            "status": "generated",
        },
    }


def process_record(
    record: Dict[str, Any],
    repo: JobRepository,
    s3_client: Any,
    bucket: str,
) -> None:
    try:
        msg = AsyncJobMessage.model_validate_json(record["body"])
    except ValidationError as exc:
        raise TerminalPdfValidationError("CONTRACT_VALIDATION_FAILED", str(exc)[:400]) from exc

    # Idempotencia por job_id: si ya fue completado, no duplicar trabajo
    existing = repo.get_job(msg.job_id)
    if existing and existing.get("status") == "completed":
        logger.info("Job %s ya completado previamente (no-op idempotente).", msg.job_id)
        return

    attempts = int((existing or {}).get("attempts", 0)) + 1
    repo.mark_processing(msg.job_id, attempts=attempts)

    if msg.job_type == "pdf_structure":
        outcome = _process_pdf_job(msg, s3_client=s3_client, bucket=bucket)
    elif msg.job_type == "generate_quiz_long":
        outcome = _process_quiz_job(msg)
    elif msg.job_type == "progress_report":
        outcome = _process_report_job(msg)
    else:
        raise TerminalPdfValidationError("UNSUPPORTED_JOB_TYPE", f"job_type no soportado: {msg.job_type}")

    repo.mark_completed(
        msg.job_id,
        result_url=outcome.get("result_url"),
        result_payload=outcome.get("result_payload"),
    )


def handler(
    event: Dict[str, Any],
    _context: Any,
    repo: Optional[JobRepository] = None,
    s3_client: Any = None,
) -> Dict[str, List[Dict[str, str]]]:
    """Handler AWS Lambda para eventos SQS con ReportBatchItemFailures (solo errores transitorios)."""
    active_repo = repo or SupabaseJobRepository()
    active_s3 = s3_client or _get_s3_client()
    bucket = os.getenv("S3_BUCKET", "")

    batch_item_failures: List[Dict[str, str]] = []

    for record in event.get("Records", []):
        message_id = record.get("messageId", "unknown")
        parsed_job_id: Optional[str] = None
        try:
            raw_body = json.loads(record.get("body", "{}"))
            if isinstance(raw_body, dict):
                parsed_job_id = raw_body.get("job_id")
        except Exception:
            pass

        try:
            process_record(record, repo=active_repo, s3_client=active_s3, bucket=bucket)
        except TerminalPdfValidationError as exc:
            # Error terminal determinista: registrar en BD con código y NO reintentar en bucle SQS.
            logger.warning("Rechazo terminal SQS %s (%s): %s", message_id, exc.code, exc.message)
            if parsed_job_id:
                try:
                    active_repo.mark_failed(parsed_job_id, str(exc))
                except Exception:
                    logger.warning("No se pudo marcar failed en BD para %s", parsed_job_id)
        except Exception as exc:
            logger.exception("Error transitorio procesando mensaje SQS %s: %s", message_id, exc)
            if parsed_job_id:
                try:
                    active_repo.mark_failed(parsed_job_id, str(exc))
                except Exception:
                    logger.warning("No se pudo marcar failed en BD para %s", parsed_job_id)
            batch_item_failures.append({"itemIdentifier": message_id})

    return {"batchItemFailures": batch_item_failures}
