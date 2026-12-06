import type { JsonValue, PluginContext } from "@tau/plugins";
import type { Fetch } from "../types";

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function createFakeContext(fetcher: Fetch) {
  const secrets = new Map<string, string>();
  const storage = new Map<string, JsonValue>();
  const ctx = {
    pluginId: "openlist",
    signal: new AbortController().signal,
    fetch: fetcher,
    secrets: {
      get: async (key: string) => secrets.get(key),
      set: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: JsonValue) => void storage.set(key, value),
      delete: async (key: string) => void storage.delete(key),
    },
  } as unknown as PluginContext;
  return { ctx, secrets, storage };
}

export const serverFetch: Fetch = async input => {
  const url = String(input);
  if (url.endsWith("/api/me")) {
    return jsonResponse({ code: 200, data: { username: "alice", role: 0, base_path: "/" } });
  }
  if (url.endsWith("/api/public/settings")) return jsonResponse({ code: 200, data: {} });
  if (url.endsWith("/api/fs/list"))
    return jsonResponse({ code: 200, data: { content: [], total: 0 } });
  return jsonResponse({ code: 404, message: "object not found" });
};

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
