# Informe Técnico — Paso 0: Implementación y Pruebas de `ais_guard`

> **Investigación AIS · Piloto en Producción (`lmsalquimia`)**
>
> **Entorno:** `lms.agencialquimia.com` (FastAPI serverless + Redis remoto `rediss://`)
>
> **Deployment:** `dpl_9Wc8zViGaniefbEXDzQxa2GyZ9ft` (rama `main`)

Este informe documenta el estado alcanzado en el **Paso 0** de la adaptación del prototipo de Sistema Inmune Artificial (AIS) para **lmsalquimia**. El objetivo de esta fase fue desplegar y validar en producción la primera capa de defensa determinista en el camino crítico (*hot path*) bajo una restricción arquitectónica estricta: **cero modelos de lenguaje (LLM) en el camino crítico**.

---

## 1. Qué se implementó en `ais_guard`

`ais_guard` se diseñó como un paquete Python reutilizable y desacoplado de la aplicación (no importa módulos de `app/`, `defense/`, `simulator/` ni `worker/`). Su integración en FastAPI se realiza mediante `AISGuardMiddleware` y se configura exclusivamente a través de variables de entorno `AIS_*`.

* **Ventana deslizante y *bulkhead* por ruta:** identifica al sujeto siguiendo la prioridad `Authorization` → cookie de sesión → IP real tras proxy. Cuando supera `15 req/min` en una ruta, bloquea únicamente esa ruta durante `30 s` devolviendo `HTTP 429 Too Many Requests` con la cabecera `X-AIS-Action: bulkhead_throttle`.
* **WAF-lite en entrada:** detecta y bloquea intentos de *path traversal* con `HTTP 403` antes de ejecutar la lógica de negocio.
* **Telemetría no bloqueante (`ais:events`):** etiqueta enumeración repetida (`404`) y patrones sospechosos de *prompt injection* en el stream de Redis para auditoría posterior, evitando falsos bloqueos sobre usuarios legítimos.
* **Resiliencia en entorno *serverless*:** opera con `AIS_MODE=enforce`, `AIS_FAIL_OPEN=true`, conexión segura `rediss://` y timeout acotado de `500 ms` para absorber arranques en frío sin provocar errores `503`.
* **Módulo *Cold Worker* empaquetado (no conectado aún en producción):** el paquete incluye `AISGuardWorker`, capaz de agrupar eventos por `(app_id, vector)` con muestreo frugal de `1–3` muestras por grupo, sanitización anti *prompt injection* y `auto_apply: false`.

### 1.1. Variables de entorno del paquete

| Variable | Default | Función operativa |
| :--- | :--- | :--- |
| `AIS_APP_ID` | `"default_app"` | Identificador añadido a cada evento en `ais:events` (ej. `lmsalquimia`, `kinekids`). |
| `AIS_MODE` | `"shadow"` | `off` (desactivado), `shadow` (solo observa `would_action`), `enforce` (bloquea). En producción: `enforce`. |
| `AIS_REDIS_URL` | `redis://localhost:6379/0` | URL de Redis para contadores, *bulkheads* y stream `ais:events`. En producción: `rediss://`. |
| `AIS_REDIS_TIMEOUT_MS` | `50` | Timeout máximo por operación Redis en ms. En producción se ajustó a `500 ms`. |
| `AIS_FAIL_OPEN` | `true` | Ante fallo o timeout de Redis, registra warning y deja pasar la petición sin lanzar `500/503`. |
| `AIS_EXCLUDED_PATHS` | `/health,/docs,/openapi.json,/redoc` | Lista separada por comas de rutas excluidas de la inspección del middleware. |
| `AIS_BULKHEAD_ENABLED` | `true` | Aísla límites de ráfaga y bloqueos TTL por `(app_id, route, session/ip)`. |

### 1.2. Incidencia previa resuelta

En el despliegue inicial se detectó un error de esquema en la URL de Redis (`Redis URL must specify...`) combinado con una política `fail_closed`, lo que provocó respuestas `503` en el chat. La corrección consistió en migrar la cadena de conexión a `rediss://`, ampliar el timeout a `500 ms` y habilitar `AIS_FAIL_OPEN=true`.

---

## 2. Prueba de Carga: 5.000 Peticiones POST Multi-Endpoint

Se ejecutó una prueba de estrés en producción sobre el deployment `dpl_9Wc8zViGaniefbEXDzQxa2GyZ9ft` (`AIS_MODE=enforce`, `AIS_FAIL_OPEN=true`) utilizando `ThreadPoolExecutor` con **40 hilos simultáneos** en modo *round-robin* sobre 5 rutas protegidas y **sin cabecera `X-API-Key`** para evitar consumo de tokens LLM. La prueba completó las 5.000 peticiones en **64.75 s** (`77.22 req/s`).

### 2.1. Resultado global

| Código HTTP | Header `X-AIS-Action` | Cantidad | Porcentaje |
| :--- | :--- | :---: | :---: |
| **429 Too Many Requests** | `bulkhead_throttle` | 4.904 | 98.08% |
| **401 Unauthorized** | (ninguno — superó `ais_guard`) | 96 | 1.92% |
| **500 / 503 / errores de red** | — | 0 | 0% |

**Latencias globales (ms):**
* **Todas las peticiones (5.000):** min `366.1` | p50 `384.8` | p95 `455.2` | p99 `2123.3` | max `15615.7`
* **Bloqueadas 429 (4.904):** min `366.1` | p50 `384.4` | p95 `428.7` | max `15615.7`

### 2.2. Desglose por endpoint (*bulkhead* independiente por ruta)

| Endpoint | Total | 401 (permitidas) | 429 (`bulkhead_throttle`) | % bloqueado | p50 | p95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `/_cerebro/api/chat` | 1.000 | 21 | 979 | 97.9% | 385.1 ms | 447.1 ms |
| `/_cerebro/api/chat/stream` | 1.000 | 19 | 981 | 98.1% | 383.1 ms | 466.7 ms |
| `/_cerebro/api/quiz/generate` | 1.000 | 18 | 982 | 98.2% | 385.5 ms | 453.4 ms |
| `/_cerebro/api/pdf/structure` | 1.000 | 17 | 983 | 98.3% | 384.9 ms | 465.3 ms |
| `/_cerebro/api/vector/set-estado` | 1.000 | 21 | 979 | 97.9% | 384.9 ms | 464.9 ms |

Las 5 rutas activaron su *bulkhead* de forma simétrica e independiente: durante el arranque concurrente solo pasaron entre `17` y `21` peticiones por ruta (`97.9%–98.3%` bloqueadas en cada endpoint), sin efecto dominó entre rutas.

### 2.3. Comportamiento en logs de Vercel

* **Cero errores de inicialización de Redis:** el error previo `Redis URL must specify...` desapareció por completo.
* **18 warnings puntuales de timeout TLS en arranque en frío:** registrados como `ais_guard Redis failure (op=bulkhead_check_ban fail_open=True)` únicamente durante el primer segundo (`16:19:55.041Z – 16:19:55.424Z`) al levantar múltiples instancias bajo 40 hilos simultáneos.
* **Disponibilidad preservada:** gracias a `AIS_FAIL_OPEN=true`, ninguna de esas 18 incidencias generó errores `503`. Superado el primer segundo, el sistema bloqueó el resto de la ráfaga sin errores.

---

## 3. Comparativa Acumulada (100 → 5.000 Peticiones)

| Prueba | Endpoints | Concurrencia | Throughput | Bloqueadas (429) | Errores 5xx/red | p50 (429) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **100 POST** | 1 | 10 hilos | 15.22 req/s | 82.0% | 0 | 392.9 ms |
| **500 POST** | 1 | 20 hilos | 43.03 req/s | 96.6% | 0 | 391.2 ms |
| **1.000 POST** | 1 | 25 hilos | 56.34 req/s | 97.7% | 0 | 386.2 ms |
| **5.000 POST** | 5 | 40 hilos | 77.22 req/s | 98.08% | 0 | 384.4 ms |

---

## 4. Conclusiones Técnicas y Alcance Real del Paso 0

> **Conclusión principal:** El Paso 0 valida el plano determinista básico del *hot path* frente a ráfagas volumétricas desde un único origen: escalado plano en latencia mediana (`384–393 ms` al multiplicar el volumen 50×), aislamiento simétrico por ruta y resiliencia real ante *cold-starts* TLS con `0` errores `5xx`.

* **Lo que sí protege hoy:** presupuesto de inferencia LLM frente a bucles y ráfagas agresivas (`~98%` bloqueado en `429`), aislamiento entre rutas mediante *bulkhead*, bloqueo básico de *path traversal* (`403`) y registro no bloqueante en `ais:events`.
* **Ventana de carrera documentada:** bajo 40 hilos simultáneos pasaron entre `17` y `21` peticiones frente al límite nominal de `15 req/min` mientras se propagaba el *ban* en Redis. Es asumible para frenar ráfagas; la Fase 2 la eliminará mediante un script Lua atómico.
* **Cola `p99` y coste de borde:** el `p99` global (`2123.3 ms`) y el `max` (`15615.7 ms`) reflejan el arranque en frío *serverless* y el *handshake* TLS hacia Redis. Cada `429` sigue invocando la función Python (`~385 ms` base), por lo que la Fase 1 añadirá un filtro previo en el *edge*.
* **Brechas pendientes (no demostradas por este paso):** ataques *low-and-slow* (por debajo de `15 req/min`), rotación de IPs, fallos lógicos sin *crash* (BOLA/IDOR y *race conditions*), conexión del `AISGuardWorker` en frío sobre `ais:events` y medición formal de `MTTD`, `MTTR`, `FPR` y CPU/RAM.