import { createHash } from "node:crypto";
import { getRedisConfig, redisCommand } from "@/lib/redis/client";
import { createRequestLogger } from "@/lib/shared/logger";
import { getErrorMessage } from "@/lib/shared/errors";

export type RateLimitFeature =
  | "chat"
  | "quiz"
  | "admin_login"
  | "storage_view"
  | "access_request";

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function getFeatureLimit(feature: RateLimitFeature): { max: number; windowSec: number } {
  switch (feature) {
    case "chat":
      return { max: 30, windowSec: 3600 };
    case "quiz":
      return { max: 10, windowSec: 3600 };
    case "admin_login":
      return { max: 10, windowSec: 900 };
    case "storage_view":
      return { max: 60, windowSec: 3600 };
    case "access_request":
      return { max: 5, windowSec: 3600 };
  }
}

let warnedMemoryFallbackInProd = false;
const memoryRateBuckets = new Map<string, { count: number; expiresAt: number }>();

function checkMemoryRateLimit(key: string, max: number, windowSec: number): RateLimitResult {
  if (process.env.NODE_ENV === "production" && !warnedMemoryFallbackInProd) {
    warnedMemoryFallbackInProd = true;
    createRequestLogger("redis/rateLimiter").warn(
      "Redis no configurado en producción; usando rate limit en memoria por instancia."
    );
  }
  const now = Date.now();
  if (memoryRateBuckets.size > 5000) {
    for (const [k, v] of memoryRateBuckets.entries()) {
      if (v.expiresAt <= now) memoryRateBuckets.delete(k);
    }
  }
  const existing = memoryRateBuckets.get(key);
  if (!existing || existing.expiresAt <= now) {
    memoryRateBuckets.set(key, { count: 1, expiresAt: now + windowSec * 1000 });
    return { allowed: true, remaining: max - 1, retryAfterSeconds: 0 };
  }
  existing.count += 1;
  if (existing.count > max) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
    };
  }
  return {
    allowed: true,
    remaining: Math.max(0, max - existing.count),
    retryAfterSeconds: 0,
  };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export async function checkRateLimit(
  userId: string,
  feature: RateLimitFeature
): Promise<RateLimitResult> {
  const { max, windowSec } = getFeatureLimit(feature);
  const bucket = Math.floor(Date.now() / (windowSec * 1000));
  const key = `rl:${feature}:${userId}:${bucket}`;

  if (!getRedisConfig()) {
    return checkMemoryRateLimit(key, max, windowSec);
  }

  try {
    const count = await redisCommand<number>(["INCR", key]);
    if (count === 1) {
      await redisCommand(["EXPIRE", key, windowSec]);
    }
    const current = typeof count === "number" ? count : 1;
    if (current > max) {
      const ttl = await redisCommand<number>(["TTL", key]);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: typeof ttl === "number" && ttl > 0 ? ttl : windowSec,
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, max - current),
      retryAfterSeconds: 0,
    };
  } catch (err) {
    createRequestLogger("redis/rateLimiter").warn("Redis rate limit fallback (in-memory)", {
      error: getErrorMessage(err),
    });
    return checkMemoryRateLimit(key, max, windowSec);
  }
}

export function buildKnowledgeCacheKey(params: {
  tenantId?: string | null;
  action: string;
  topics?: string[];
  difficulty?: number;
  numQuestions?: number;
  mode?: string;
  cardId?: string;
  query?: string;
  promptVersion?: string;
}): string | null {
  const normalizedTenantId = (params.tenantId ?? "").trim();
  if (!normalizedTenantId) {
    return null;
  }
  const normalizedTopics = [...(params.topics ?? [])].sort().join(",");
  const normalizedQuery = (params.query ?? "").trim().toLowerCase();
  const normalizedMode = (params.mode ?? "").trim().toLowerCase();
  const normalizedCardId = (params.cardId ?? "").trim();
  const raw = [
    normalizedTenantId,
    params.action,
    normalizedTopics,
    params.difficulty ?? "",
    params.numQuestions ?? "",
    normalizedMode,
    normalizedCardId,
    normalizedQuery,
    params.promptVersion ?? "v1",
  ].join("|");
  const digest = createHash("sha256").update(raw).digest("hex");
  return `cache:cerebro:${normalizedTenantId}:${digest}`;
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  if (!getRedisConfig()) return null;
  try {
    const raw = await redisCommand<string | null>(["GET", key]);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setCachedJson(
  key: string,
  value: unknown,
  ttlSeconds = 86400
): Promise<void> {
  if (!getRedisConfig()) return;
  try {
    await redisCommand(["SET", key, JSON.stringify(value), "EX", ttlSeconds]);
  } catch (err) {
    createRequestLogger("redis/rateLimiter").warn("Redis cache write skipped", {
      error: getErrorMessage(err),
    });
  }
}
