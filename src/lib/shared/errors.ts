/**
 * Extracts a safe string message from an unknown thrown value.
 * IMPORTANT: Use ONLY for internal server logs (or dev-only UI),
 * NEVER return this raw string directly in a client-facing API JSON response.
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return "Unknown error";
}
