/**
 * Construye las cabeceras M2M para invocar el microservicio cerebro-py.
 */
export function getCerebroHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const apiKey = process.env.ALQUIMIA_BACKEND_API_KEY?.trim();
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  return headers;
}
