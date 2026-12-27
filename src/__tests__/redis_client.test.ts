import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getRedisConfig } from "@/lib/redis/client";

describe("getRedisConfig", () => {
  const saved = {
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    KV_REST_API_URL: process.env.KV_REST_API_URL,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  };

  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("prioriza UPSTASH_REDIS_REST_* sobre KV_REST_API_*", () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example.com/";
    process.env.UPSTASH_REDIS_REST_TOKEN = "upstash-token";
    process.env.KV_REST_API_URL = "https://kv.example.com/";
    process.env.KV_REST_API_TOKEN = "kv-token";

    expect(getRedisConfig()).toEqual({
      url: "https://upstash.example.com",
      token: "upstash-token",
    });
  });

  it("usa KV_REST_API_URL y KV_REST_API_TOKEN como fallback cuando faltan UPSTASH_REDIS_REST_*", () => {
    process.env.KV_REST_API_URL = "https://kv.example.com///";
    process.env.KV_REST_API_TOKEN = " kv-token ";

    expect(getRedisConfig()).toEqual({
      url: "https://kv.example.com",
      token: "kv-token",
    });
  });

  it("devuelve null si falta url o token", () => {
    process.env.KV_REST_API_URL = "https://kv.example.com";
    expect(getRedisConfig()).toBeNull();
  });
});
