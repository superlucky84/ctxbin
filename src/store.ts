import { fail } from "./errors";
import { STORE_REQUEST_TIMEOUT_MS } from "./constants";

export interface Store {
  get(hash: string, field: string): Promise<string | null>;
  set(hash: string, field: string, value: string): Promise<void>;
  setIfAbsent?(hash: string, field: string, value: string): Promise<boolean>;
  delete(hash: string, field: string): Promise<void>;
  list(hash: string): Promise<Array<{ field: string; value: string }>>;
  keys?(hash: string): Promise<string[]>;
}

interface UpstashResponse<T> {
  result?: T;
  error?: string;
}

export interface CreateStoreOptions {
  timeoutMs?: number;
}

export function createStore(url: string, token: string, options?: CreateStoreOptions): Store {
  const baseUrl = url.replace(/\/$/, "");
  const timeoutMs = options?.timeoutMs ?? STORE_REQUEST_TIMEOUT_MS;

  async function command<T>(cmd: string, ...args: string[]): Promise<T> {
    let res: Response;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      res = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([cmd, ...args]),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        return fail("NETWORK", `store request timed out after ${timeoutMs}ms`);
      }
      return fail("NETWORK", `store request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timeout);
    }

    if (!res.ok) {
      const text = await res.text();
      return fail("NETWORK", `store request failed (${res.status}): ${text}`);
    }

    let data: UpstashResponse<T>;
    try {
      data = (await res.json()) as UpstashResponse<T>;
    } catch {
      return fail("NETWORK", "store response was not valid JSON");
    }

    if (data?.error) {
      return fail("NETWORK", data.error);
    }
    if (!data || typeof data !== "object" || !Object.hasOwn(data, "result")) {
      return fail("NETWORK", "store response was missing result");
    }

    return data.result as T;
  }

  return {
    async get(hash, field) {
      const result = await command<string | null>("HGET", hash, field);
      return result ?? null;
    },
    async set(hash, field, value) {
      await command<number>("HSET", hash, field, value);
    },
    async setIfAbsent(hash, field, value) {
      const result = await command<number>("HSETNX", hash, field, value);
      return result === 1;
    },
    async delete(hash, field) {
      await command<number>("HDEL", hash, field);
    },
    async keys(hash) {
      const result = await command<unknown>("HKEYS", hash);
      if (!Array.isArray(result)) {
        return fail("NETWORK", "store response for HKEYS was not an array");
      }
      const fields: string[] = [];
      for (const field of result) {
        if (typeof field !== "string") {
          return fail("NETWORK", "store response for HKEYS contained invalid entries");
        }
        fields.push(field);
      }
      fields.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return fields;
    },
    async list(hash) {
      const result = await command<unknown>("HGETALL", hash);
      if (!Array.isArray(result)) {
        return fail("NETWORK", "store response for HGETALL was not an array");
      }
      const pairs: Array<{ field: string; value: string }> = [];
      for (let i = 0; i < result.length; i += 2) {
        const field = result[i];
        const value = result[i + 1];
        if (typeof field !== "string" || typeof value !== "string") {
          return fail("NETWORK", "store response for HGETALL contained invalid entries");
        }
        pairs.push({ field, value });
      }
      pairs.sort((a, b) => a.field.localeCompare(b.field));
      return pairs;
    },
  };
}
