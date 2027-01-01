"""Health check endpoints for cerebro-py."""

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from ais_guard import load_config
from routers.deps import verify_backend_api_key

router = APIRouter()


@router.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "service": "cerebro-py",
        "version": "1.0.0",
        "modules": ["quiz_generator", "pdf_structure", "chat_streaming"],
    }


@router.get("/health/ais", dependencies=[Depends(verify_backend_api_key)])
def health_ais():
    """Diagnóstico operativo de AIS (autenticado con X-API-Key, sin LLM)."""
    cfg = load_config()
    redis_ok = False
    stream_len: int | None = None
    dlq_len: int | None = None

    if cfg.redis_url:
        client = None
        try:
            import redis

            client = redis.from_url(
                cfg.redis_url,
                decode_responses=True,
                socket_connect_timeout=0.5,
                socket_timeout=0.5,
            )
            redis_ok = bool(client.ping())
            if redis_ok:
                stream_len = int(client.xlen(cfg.events_stream_key))
                dlq_len = int(client.xlen(cfg.worker_dlq_stream))
        except Exception:
            redis_ok = False
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    is_healthy = redis_ok and (dlq_len or 0) == 0
    return JSONResponse(
        status_code=200 if is_healthy else 503,
        headers={"Cache-Control": "no-store"},
        content={
            "status": "ok" if is_healthy else "degraded",
            "mode": cfg.mode,
            "app_id": cfg.app_id,
            "stream_key": cfg.events_stream_key,
            "strict_schema": cfg.worker_strict_schema,
            "fail_open": cfg.fail_open,
            "redis_configured": bool(cfg.redis_url),
            "redis_ping_ok": redis_ok,
            "stream_len": stream_len,
            "dlq_len": dlq_len,
            "deploy_sha": cfg.deploy_sha,
        },
    )
