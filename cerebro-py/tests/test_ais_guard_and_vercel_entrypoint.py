"""Tests for ais_guard Redis prod fail-closed/no-localhost and Vercel api/cerebro entrypoint."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ais_guard import AISGuardConfig, AISGuardMiddleware


def test_ais_guard_prod_without_redis_url_has_no_localhost_fallback(monkeypatch):
    monkeypatch.delenv("AIS_REDIS_URL", raising=False)
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("ENVIRONMENT", "production")

    cfg = AISGuardConfig.from_env()
    assert cfg.redis_url == ""

    # También con VERCEL=1 sin ENVIRONMENT explícito
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.setenv("VERCEL", "1")
    cfg_vercel = AISGuardConfig.from_env()
    assert cfg_vercel.redis_url == ""


def test_ais_guard_shadow_without_redis_url_skips_redis_connection():
    app = FastAPI()
    cfg = AISGuardConfig(app_id="test", mode="shadow", redis_url="", fail_open=True)
    mw = AISGuardMiddleware(app, config=cfg)

    called = False

    def _boom():
        nonlocal called
        called = True
        raise AssertionError("No debe intentar inicializar conexión Redis sin AIS_REDIS_URL")

    mw._get_redis = _boom  # type: ignore[method-assign]
    app.add_middleware(AISGuardMiddleware, config=cfg)

    # Usamos un client directo sobre el middleware para comprobar que _get_redis no se invoca
    test_app = FastAPI()

    @test_app.get("/api/ping")
    async def ping():
        return {"ok": True}

    direct_mw = AISGuardMiddleware(test_app, config=cfg)
    direct_mw._get_redis = _boom  # type: ignore[method-assign]
    client = TestClient(direct_mw)
    res = client.get("/api/ping")
    assert res.status_code == 200
    assert res.json() == {"ok": True}
    assert called is False


def test_ais_guard_enforce_fail_closed_without_redis_url():
    test_app = FastAPI()

    @test_app.get("/api/ping")
    async def ping():
        return {"ok": True}

    cfg = AISGuardConfig(app_id="test", mode="enforce", redis_url="", fail_open=False)
    mw = AISGuardMiddleware(test_app, config=cfg)
    client = TestClient(mw)
    res = client.get("/api/ping")
    assert res.status_code == 503
    assert res.headers.get("X-AIS-Action") == "fail_closed"


def test_vercel_api_cerebro_entrypoint_prefix_and_no_heavy_imports(monkeypatch):
    import subprocess

    root_dir = Path(__file__).resolve().parents[2]
    entrypoint = root_dir / "api" / "cerebro_py.py"
    assert entrypoint.exists()

    # Verificar en un proceso limpio que importar api/cerebro_py.py NO carga pymupdf/uvicorn
    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import importlib.util, sys; "
                f"spec = importlib.util.spec_from_file_location('vercel_api_cerebro', r'{entrypoint}'); "
                "mod = importlib.util.module_from_spec(spec); "
                "spec.loader.exec_module(mod); "
                "loaded = [m for m in ('pymupdf', 'pymupdf4llm', 'uvicorn') if m in sys.modules]; "
                "assert not loaded, f'Unexpected heavy imports: {loaded}'"
            ),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert probe.returncode == 0, f"stderr={probe.stderr}\nstdout={probe.stdout}"

    spec = importlib.util.spec_from_file_location("vercel_api_cerebro", entrypoint)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    client = TestClient(module.app)

    res_direct = client.get("/health")
    assert res_direct.status_code == 200
    assert res_direct.json()["service"] == "cerebro-py"

    res_prefixed = client.get("/_cerebro/health")
    assert res_prefixed.status_code == 200
    assert res_prefixed.json()["service"] == "cerebro-py"

    # Validar que /_cerebro/api/chat y /_cerebro/api/vector/index-document se enrutan a FastAPI
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "secret-test-key")
    res_chat = client.post("/_cerebro/api/chat", json={"query": ""})
    assert res_chat.status_code == 401  # llegó al endpoint protegido, no 404

    res_idx = client.post("/_cerebro/api/vector/index-document", json={})
    assert res_idx.status_code == 401  # llegó al endpoint protegido, no 404
