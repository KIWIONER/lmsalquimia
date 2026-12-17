import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

function getAllowedPdfHosts(): string[] {
  const hosts = new Set<string>();

  for (const envUrl of [process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL]) {
    if (envUrl) {
      try {
        hosts.add(new URL(envUrl).hostname.toLowerCase());
      } catch {
        // ignorar URL inválida en env
      }
    }
  }

  const awsBucket = (process.env.AWS_S3_BUCKET || "").trim().toLowerCase();
  const awsRegion = (process.env.AWS_REGION || "eu-west-1").trim().toLowerCase();
  if (awsBucket) {
    hosts.add(`${awsBucket}.s3.${awsRegion}.amazonaws.com`);
    hosts.add(`${awsBucket}.s3.amazonaws.com`);
    hosts.add(`s3.${awsRegion}.amazonaws.com`);
    hosts.add("s3.amazonaws.com");
  }

  const extra = (process.env.ALLOWED_PDF_DOMAINS || "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  for (const d of extra) hosts.add(d);

  return Array.from(hosts);
}

function isDisallowedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe80")) return true;
    return false;
  }
  return true;
}

export async function fetchSafePdfBuffer(rawUrl: string): Promise<Buffer> {
  const parsed = new URL((rawUrl || "").trim());
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("pdf_url debe usar esquema https:// y un host válido.");
  }

  const allowedHosts = getAllowedPdfHosts();
  const matchedHost = allowedHosts.find((h) => h === parsed.hostname.toLowerCase());
  if (!matchedHost) {
    throw new Error("Dominio de pdf_url no está en la lista blanca permitida.");
  }

  const addresses = await lookup(matchedHost, { all: true });
  if (!addresses.length || addresses.some((a) => isDisallowedIp(a.address))) {
    throw new Error("pdf_url resuelve a una dirección IP privada o reservada no permitida.");
  }

  const safeUrl = `https://${matchedHost}${parsed.pathname}${parsed.search}`;
  const res = await fetch(safeUrl, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    throw new Error("No se pudo descargar el PDF de Storage");
  }
  return Buffer.from(await res.arrayBuffer());
}
