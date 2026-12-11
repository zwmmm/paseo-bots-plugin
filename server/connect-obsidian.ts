import { z } from "zod";
import { Agent } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { obsidianNotePath, obsidianNoteVersion, type ObsidianConnectionIssue, type ObsidianWrite } from "../shared/obsidian.ts";
import { ConnectError, type ConnectCredential, type ConnectProvider } from "./connect-provider.ts";
import { proxyUrlForHttp } from "./http-proxy.ts";

const endpoint = "http://127.0.0.1:27123";
const directConnection = { dispatcher: new Agent() };
const receivedStatus = z.object({
  service: z.literal("Obsidian Local REST API"),
  authenticated: z.boolean(),
  versions: z.object({ self: z.string().regex(/^\d+\.\d+\.\d+$/) }),
});
const searchInput = z.strictObject({ query: z.string().trim().min(1).max(300) });
const readInput = z.strictObject({ path: obsidianNotePath });
const searchResult = z.array(z.object({
  filename: z.string(), score: z.number(), matches: z.array(z.object({ context: z.string() })),
})).max(20);

export type ObsidianCredential = Extract<ConnectCredential, { kind: "obsidian" }>;

export class ObsidianConnectionError extends Error {
  readonly issue: ObsidianConnectionIssue;
  constructor(issue: ObsidianConnectionIssue, code: string) {
    super(code);
    this.issue = issue;
  }
}

async function request(key: string, path: string, signal: AbortSignal, init: RequestInit = {}) {
  if (proxyUrlForHttp(endpoint)) throw new ObsidianConnectionError("proxy", "OBSIDIAN_PROXY");
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + key);
  return fetch(endpoint + path, { ...init, ...directConnection, headers, redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
}

async function text(response: Response, limit = 96_000) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let content = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return content + decoder.decode();
      size += chunk.value.byteLength;
      if (size > limit) throw new Error("OBSIDIAN_RESULT_TOO_LARGE");
      content += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function validatePath(path: string) {
  if (!obsidianNotePath.safeParse(path).success) throw new Error("OBSIDIAN_PATH");
}

async function assertSuccess(response: Response) {
  if (response.ok) return;
  await response.body?.cancel();
  if (response.status === 401 || response.status === 429) throw new ObsidianConnectionError("key", "OBSIDIAN_AUTH");
  throw new Error(response.status === 404 ? "OBSIDIAN_NOT_FOUND" : "OBSIDIAN_REQUEST_FAILED");
}

async function fetchLocal(key: string, path: string, signal: AbortSignal, init?: RequestInit) {
  try {
    return await request(key, path, signal, init);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ObsidianConnectionError) throw error;
    throw new ObsidianConnectionError("offline", "OBSIDIAN_OFFLINE");
  }
}

export async function connectObsidian(key: string, signal: AbortSignal): Promise<ObsidianCredential> {
  const response = await fetchLocal(key, "/", signal);
  await assertSuccess(response);
  let status: z.infer<typeof receivedStatus>;
  try {
    status = receivedStatus.parse(JSON.parse(await text(response)));
  } catch {
    throw new ObsidianConnectionError("failed", "OBSIDIAN_INVALID_SERVICE");
  }
  if (!status.authenticated) throw new ObsidianConnectionError("key", "OBSIDIAN_AUTH");
  const [major, minor] = status.versions.self.split(".").map(Number);
  if (major < 5 || (major === 5 && minor < 6)) throw new ObsidianConnectionError("version", "OBSIDIAN_VERSION");
  return { kind: "obsidian", account: "Obsidian", key };
}

async function withVault<T>(credential: ObsidianCredential, signal: AbortSignal, use: (client: Client) => Promise<T>) {
  await connectObsidian(credential.key, signal);
  const url = new URL(endpoint + "/mcp/");
  const transport = new StreamableHTTPClientTransport(url, {
    fetch(input, init) {
      if (new URL(String(input)).href !== url.href) throw new Error("OBSIDIAN_INVALID_SERVICE");
      return request(credential.key, url.pathname, init?.signal ? AbortSignal.any([signal, init.signal]) : signal, init);
    },
  });
  const client = new Client({ name: "Paseo Bots", version: "1.0.0" });
  try {
    await client.connect(transport, { signal, timeout: 8_000 });
    return await use(client);
  } finally {
    if (!signal.aborted) await transport.terminateSession().catch(() => undefined);
    await client.close();
  }
}

function toolText(result: Awaited<ReturnType<Client["callTool"]>>) {
  const block = Array.isArray(result.content) ? result.content[0] : undefined;
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
}

export async function readObsidian(credential: ObsidianCredential, path: string, signal: AbortSignal) {
  validatePath(path);
  return withVault(credential, signal, async (client) => {
    const result = await client.callTool({ name: "vault_read", arguments: { path } }, undefined, { signal, timeout: 8_000 });
    if (result.isError) throw new Error("OBSIDIAN_READ_FAILED");
    const body = toolText(result);
    if (body.length > 192_000) throw new Error("OBSIDIAN_RESULT_TOO_LARGE");
    const note = z.object({ path: z.literal(path), content: z.string().max(96_000), version: obsidianNoteVersion }).parse(JSON.parse(body));
    return { path: note.path, markdown: note.content, version: note.version };
  });
}

export async function writeObsidian(credential: ObsidianCredential, change: ObsidianWrite, signal: AbortSignal) {
  validatePath(change.path);
  return withVault(credential, signal, async (client) => {
    try {
      const result = await client.callTool({
        name: change.operation === "append" ? "vault_append" : "vault_write",
        arguments: { path: change.path, content: change.markdown,
          ...(change.operation === "create" ? { ifNoneMatch: "*" } : { ifMatch: change.version }) },
      }, undefined, { signal, timeout: 8_000 });
      const body = toolText(result);
      if (result.isError) return /\bIf-(?:None-)?Match\b/.test(body) ? "conflict" : "failed";
      return z.object({ message: z.literal("OK"), version: obsidianNoteVersion }).safeParse(JSON.parse(body)).success ? "done" : "unknown";
    } catch {
      return "unknown";
    }
  });
}

export const obsidianProvider: ConnectProvider = {
  async inspect() { return "ready"; },
  connectKey: connectObsidian,
  async tools() {
    return [
      { name: "search_obsidian_notes", description: "Search local Obsidian Markdown notes.",
        inputSchema: z.toJSONSchema(searchInput) },
      { name: "read_obsidian_note", description: "Read a vault-relative Markdown note and return its version.",
        inputSchema: z.toJSONSchema(readInput) },
    ];
  },
  async read(_app, credential, name, args, { signal }) {
    if (credential.kind !== "obsidian") throw new ConnectError("reauthorize");
    try {
      if (name === "read_obsidian_note") {
        const input = readInput.safeParse(args);
        if (!input.success) throw new Error("CONNECT_INVALID_ARGUMENTS");
        return await readObsidian(credential, input.data.path, signal);
      }
      const input = searchInput.safeParse(args);
      if (!input.success) throw new Error("CONNECT_INVALID_ARGUMENTS");
      const params = new URLSearchParams({ query: input.data.query, contextLength: "100", maxResults: "20", maxMatchesPerFile: "5" });
      const response = await fetchLocal(credential.key, "/search/simple/?" + params, signal, { method: "POST" });
      await assertSuccess(response);
      const matches = searchResult.parse(JSON.parse(await text(response)));
      return matches.filter(({ filename }) => obsidianNotePath.safeParse(filename).success);
    } catch (error) {
      if (error instanceof ObsidianConnectionError && error.issue === "key") throw new ConnectError("reauthorize");
      throw error;
    }
  },
};
