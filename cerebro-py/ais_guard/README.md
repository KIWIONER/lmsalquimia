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

## Worker multi-app

Un único proceso de worker puede auditar eventos de múltiples aplicaciones agrupándolos por `(app_id, vector)`, con muestreo frugal (`1–3` muestras por grupo), sanitización anti prompt-injection y `auto_apply: false`:

```python
from ais_guard import AISGuardConfig, AISGuardWorker

worker = AISGuardWorker(AISGuardConfig.from_env())
report, acked = worker.run_once(report_path="reports/ais_report.json")
```
