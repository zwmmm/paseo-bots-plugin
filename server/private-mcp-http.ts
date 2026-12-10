import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { fetch } from "undici";
import type { McpConfig, StoredMcpEntry } from "../shared/private-mcp.ts";
import { proxyHttpDispatcher, proxyUrlForHttp } from "./http-proxy.ts";

const routePattern = /^\/mcp\/(primary|[0-9a-f-]{36})\/([0-9a-f-]{36})\/([1-9][0-9]*)$/;
const requestHeaders = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
const responseHeaders = ["content-type", "mcp-session-id", "mcp-protocol-version"];

function requireDirectLoopback(url: string) {
  if (["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname) && proxyUrlForHttp(url)) {
    throw new Error("MCP_LOOPBACK_PROXY");
  }
}

export async function startPrivateMcpHttp(readMcp: (botId: string) => Promise<McpConfig>, signal: AbortSignal) {
  const key = randomBytes(32);
  const verify = (route: string) => "Bearer " + createHmac("sha256", key).update(route).digest("base64url");
  let address: string;

  async function forward(request: IncomingMessage, response: ServerResponse) {
    const status = (code: number) => response.writeHead(code).end();
    const route = request.url ?? "";
    const parts = routePattern.exec(route);
    if (!parts || request.headers.host !== address || request.headers.origin) return status(404);
    const received = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from(verify(route));
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return status(404);
    const method = request.method;
    if (method !== "POST" && method !== "GET" && method !== "DELETE") return status(405);

    const [, botId, id, version] = parts;
    const config = await readMcp(botId).catch(() => undefined);
    const entry = config?.servers.find((item) => item.id === id && String(item.version) === version && item.enabled);
    if (!entry || entry.connection.type !== "http" || entry.access?.type !== "http") return status(404);

    const headers = Object.fromEntries(entry.access.headers.map(({ name, value }) => [name, value]));
    for (const name of requestHeaders) {
      const value = request.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const abort = new AbortController();
    response.once("close", () => abort.abort());
    requireDirectLoopback(entry.connection.url);
    const upstream = await fetch(entry.connection.url, {
      method, headers, redirect: "manual", signal: AbortSignal.any([signal, abort.signal]),
      dispatcher: proxyHttpDispatcher(entry.connection.url),
      ...(method === "POST" ? { body: request, duplex: "half" } : {}),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      return status(upstream.status < 400 ? 502 : upstream.status);
    }
    for (const name of responseHeaders) {
      const value = upstream.headers.get(name);
      if (value !== null) response.setHeader(name, value);
    }
    response.writeHead(upstream.status);
    if (upstream.body) await pipeline(upstream.body, response);
    else response.end();
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (request, response) => {
    void forward(request, response).catch(() => {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  server.unref();
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("MCP_OPEN_FAILED");
  address = `127.0.0.1:${bound.port}`;
  const close = () => { server.close(); server.closeAllConnections(); };
  if (signal.aborted) close();
  else signal.addEventListener("abort", close, { once: true });
  return {
    connection(botId: string, entry: StoredMcpEntry) {
      if (entry.connection.type !== "http") throw new Error("MCP_INVALID_ACCESS");
      const route = `/mcp/${botId}/${entry.id}/${entry.version}`;
      const url = `http://${address}${route}`;
      requireDirectLoopback(url);
      requireDirectLoopback(entry.connection.url);
      return { type: "http" as const, url, headers: { Authorization: verify(route) } };
    },
  };
}
