# `ais_guard`

Paquete reutilizable y desacoplado de defensa activa en hot-path y análisis forense multi-app en cold-path para servicios FastAPI. No importa nada de `app/`, `defense/`, `simulator/` ni `worker/`.

## Integración en 5 líneas (FastAPI)

```python
from fastapi import FastAPI
from ais_guard import AISGuardMiddleware

app = FastAPI()
app.add_middleware(AISGuardMiddleware)
```

Configura el comportamiento mediante variables de entorno (por defecto arranca en modo `shadow` y con `fail-open` activo).

## Variables de entorno

| Variable | Default | Descripción |
| :--- | :--- | :--- |
| `AIS_APP_ID` | `"default_app"` | Identificador de la aplicación añadido a cada evento en `ais:events` (ej. `lmsalquimia`, `kinekids`). |
| `AIS_MODE` | `"shadow"` | `"off"` (desactivado), `"shadow"` (solo observa y registra `would_action`), `"enforce"` (aplica bloqueos). |
| `AIS_REDIS_URL` | `"redis://localhost:6379/0"` | URL de conexión a Redis para contadores, bulkheads y el stream `ais:events`. |
| `AIS_REDIS_TIMEOUT_MS` | `50` | Timeout máximo por operación Redis en milisegundos. |
| `AIS_FAIL_OPEN` | `true` | Si Redis falla o expira el timeout, registra warning localmente y deja pasar la petición sin lanzar `500`. |
| `AIS_EXCLUDED_PATHS` | `"/health,/docs,/openapi.json,/redoc"` | Lista separada por comas de rutas excluidas del middleware (ej. `"/health,/docs,/webhooks/stripe"`). |
| `AIS_BULKHEAD_ENABLED` | `true` | Aísla los límites de ráfaga y bloqueos TTL por `(app_id, route, session/ip)` en lugar de usar un kill switch global. |
| `AIS_LUA_ATOMIC_ENABLED` | `true` | Ejecuta kill switch, bucket IP, bulkhead, cuota diaria y *low-and-slow* en **1 round-trip** atómico (`EVALSHA` con fallback `EVAL` ante `NOSCRIPT`). |
| `AIS_KILLSWITCH_ENABLED` | `true` | Habilita la lectura de `ais:killswitch:{app_id}` (con TTL) para entrar en modo solo lectura (`503` + `Retry-After`). |
| `AIS_KILLSWITCH_METHODS` | `POST,PUT,PATCH,DELETE` | Métodos HTTP bloqueados cuando el kill switch está activo. `GET/HEAD/OPTIONS` siguen operativos. |
| `AIS_KILLSWITCH_EXEMPT_PATHS` | `""` | Rutas adicionales exentas del kill switch (separadas por comas). |
| `AIS_IP_RL_LIMIT` | `0` | Límite secundario por IP evaluado **antes** de crear claves por sujeto no autenticado (`0` = desactivado; recomendado `60` para dar margen a NAT escolar). |
| `AIS_IP_RL_WINDOW_S` | `60` | Ventana del bucket secundario por IP en segundos. |
| `AIS_IP_RL_BAN_TTL_S` | `30` | Duración del bloqueo temporal por IP (`ip_rate_limit_ttl`) en segundos. |
| `AIS_DAILY_REQ_LIMIT` | `0` | Cuota diaria de peticiones por sujeto con `INCR` + `EXPIRE` (`0` = desactivado). |
| `AIS_DAILY_WINDOW_S` | `86400` | TTL de la cuota diaria en segundos. |
| `AIS_SLOW_ENABLED` | `false` | Activa detección *low-and-slow* no bloqueante (`vector="low_and_slow_suspected"`). |
| `AIS_SLOW_WINDOW_S` | `600` | Ventana larga para detección *low-and-slow* en segundos. |
| `AIS_SLOW_THRESHOLD` | `100` | Umbral de peticiones en `AIS_SLOW_WINDOW_S` para emitir alerta. |
| `AIS_SLOW_COOLDOWN_S` | `300` | Cooldown de deduplicación (`SET ... EX ... NX`) para evitar tormenta de alertas. |
| `AIS_DEPLOY_SHA` | `""` | Identificador opcional de despliegue/commit incluido en `ais:events` (`deploy_sha`). |
| `AIS_EDGE_REQUEST_ID_HEADER` | `""` | Nombre opcional de cabecera de proxy/CDN (ej. `x-vercel-id`) sanitizada y registrada como `edge_request_id` en `ais:events`. |
| `AIS_HASH_IP_IN_EVENTS` | `false` | Si es `true`, almacena `ip:<sha256[:16]>` en `ais:events` manteniendo la IP real en memoria para rate limiting. |

## Worker asíncrono (`AIS_WORKER_*`)

El worker audita eventos de `ais:events` fuera de serverless usando Redis Streams (`XGROUP CREATE ... MKSTREAM` / `XREADGROUP` / `XACK`), con muestreo frugal (`1–3` muestras por `(app_id, vector, route)`), sanitización previa al prompt, contrato Pydantic fail-closed (`auto_apply: false`), persistencia en `ais:proposals:{app_id}` y cola de mensajes corruptos/poison en `ais:events:dlq:{app_id}`.

| Variable | Default | Descripción |
| :--- | :--- | :--- |
| `AIS_WORKER_PROVIDER` | `"deterministic"` | `"deterministic"` (0 tokens LLM) o `"openai_compat"` (Ollama / vLLM / compatible OpenAI). |
| `AIS_WORKER_LLM_BASE_URL` | `""` | URL base `http://` o `https://` (ej. `http://localhost:11434/v1` para Ollama local). |
| `AIS_WORKER_LLM_MODEL` | `""` | Nombre del modelo para `openai_compat`. |
| `AIS_WORKER_LLM_API_KEY` | `""` | Clave opcional (nunca se registra en logs). |
| `AIS_WORKER_LLM_TIMEOUT_S` | `15.0` | Timeout HTTP del proveedor LLM (`1..120`). |
| `AIS_WORKER_LLM_MAX_TOKENS` | `384` | Tope de tokens de salida (`32..1024`). |
| `AIS_WORKER_SAMPLE_SIZE` | `2` | Muestras por grupo (`1..3`). |
| `AIS_WORKER_BATCH_MAX` | `50` | Máximo de eventos por ciclo (`10..200`). |
| `AIS_WORKER_MIN_EVIDENCE_FOR_ACTION` | `5` | Mínimo de eventos antes de sugerir acciones activas. |
| `AIS_WORKER_MIN_SUBJECTS_FOR_GLOBAL_ACTION` | `5` | Mínimo de sujetos distintos antes de sugerir acciones en rutas protegidas. |
| `AIS_WORKER_MAX_DELIVERIES` | `3` | Reintentos PEL antes de desviar a DLQ. |
| `AIS_WORKER_CLAIM_IDLE_MS` | `60000` | Tiempo inactivo (ms) antes de reclamar con `XAUTOCLAIM` mensajes huérfanos de consumidores caídos. |
| `AIS_WORKER_CONSUMER_GROUP` | `ais_worker:{app_id}` | Grupo de consumidores aislado por aplicación. |
| `AIS_WORKER_PROPOSALS_STREAM` | `ais:proposals:{app_id}` | Stream de propuestas auditables (`auto_apply: "false"`). |
| `AIS_WORKER_PROPOSALS_MAXLEN` | `1000` | `MAXLEN` aproximado del stream de propuestas. |
| `AIS_WORKER_PROPOSALS_JSONL` | `""` | Ruta opcional para anexar propuestas en JSONL. |
| `AIS_WORKER_DLQ_STREAM` | `ais:events:dlq:{app_id}` | Stream DLQ para entradas corruptas o que exceden reintentos. |
| `AIS_WORKER_DLQ_MAXLEN` | `1000` | `MAXLEN` aproximado del stream DLQ. |
| `AIS_WORKER_PROTECTED_ROUTES` | `"/api/chat,/api/chat/stream"` | CSV de rutas protegidas frente a recomendaciones globales con pocos sujetos. |

### Uso local (0 tokens) o con Ollama local

```python
from ais_guard import AISGuardConfig, AISGuardWorker

worker = AISGuardWorker(AISGuardConfig.from_env())
report, acked = worker.run_once(report_path="reports/ais_report.json")
```

```powershell
# Ejecución directa con Ollama local (sin tocar Producción)
$env:AIS_APP_ID = "demo_local"
$env:AIS_REDIS_URL = "redis://127.0.0.1:6379/0"
$env:AIS_WORKER_PROVIDER = "openai_compat"
$env:AIS_WORKER_LLM_BASE_URL = "http://localhost:11434/v1"
$env:AIS_WORKER_LLM_MODEL = "llama3.2:3b"
python -m ais_guard.worker
```
