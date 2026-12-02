import { vi } from "vitest";

export type Reply = { status: number; body?: unknown } | (() => never);

type Handler = Reply | ((init: RequestInit | undefined) => Reply | Promise<Reply>);

/**
 * Stub global fetch with a route table keyed by "METHOD /path".
 * A handler may be a reply, a function returning one, or a function that throws
 * (simulating a network failure). Unmatched requests fail the test loudly.
 */
export function mockFetch(routes: Record<string, Handler>) {
  const calls: { key: string; init?: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url}`;
    calls.push({ key, init });
    const handler = routes[key];
    if (handler === undefined) throw new Error(`unexpected fetch: ${key}`);
    const reply = typeof handler === "function" ? await (handler as (i?: RequestInit) => Reply)(init) : handler;
    const { status, body } = reply as { status: number; body?: unknown };
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

export const HEALTH_OK = {
  status: "ok",
  pools_reachable: true,
  readonly_cannot_write: true,
  audit_triggers_present: true,
  chain_intact: true,
  postgraphile_reachable: true,
};
