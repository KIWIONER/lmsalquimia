# Benchmarks AIS (`lmsalquimia`)

Reproducción del banco comparativo **Fase 5 (Modos A vs. B vs. C)** contra FastAPI local (mock LLM, 0 tokens) y Docker `redis:7-alpine`:

```powershell
docker run -d --name ais-fase5-redis -p 127.0.0.1:16379:6379 redis:7-alpine
$env:REAL_REDIS_URL = "redis://127.0.0.1:16379/0"
python benchmarks/bench_fase5.py
docker stop ais-fase5-redis; docker rm ais-fase5-redis
```

- **Resultados Fase 5:** `benchmarks/results/results_fase5_abc.json` y `results_fase5_abc.csv`.
- **Histórico Fases 1–3:** `bench_fase1.py`, `bench_fase2.py`, `bench_fase3.py` y los `8` JSON previos en `benchmarks/results/`.
- **Fase 4:** no existe `bench_fase4.py`; se validó con `pytest` en `cerebro-py/tests/test_ais_fase4_*.py`.
