import { isDeepStrictEqual } from "node:util";
import { win32, posix } from "node:path";
import { validateHeaderName, validateHeaderValue } from "node:http";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { proxyEnvName } from "./http-proxy.ts";
import { mcpServer, type McpAccess, type McpAccessInput, type McpConfig, type McpEntry, type McpServer,
  type McpResolvedChange, type McpSettingsEntry, type StoredMcpEntry } from "../shared/private-mcp.ts";

function credentialArgument(arg: string) {
  const key = arg.trim().split(/[=:\s]/u, 1)[0].replace(/([a-z])([A-Z])/g, "$1-$2");
  return /^-[uHEe]$/u.test(key) || /(?:^|[-_])(?:authorization|auth|bearer|credentials?|password|passwd|secret|token|api[-_]?key|headers?|oauth|env|user(?:name)?)(?:$|[-_])/i.test(key);
}
const control = /[\u0000-\u001f\u007f]/;

function validate(input: unknown) {
  const parsed = mcpServer.safeParse(input);
  if (!parsed.success) throw new Error("MCP_INVALID");
  const server = parsed.data;
  if (control.test(server.name)) throw new Error("MCP_INVALID");
  const { connection } = server;
  if (connection.type === "http") {
    const url = URL.parse(connection.url);
    if (!url || control.test(connection.url) || !/^https?:\/\//i.test(connection.url) || connection.url.includes("\\") ||
        url.username || url.password || url.search || url.hash ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
      throw new Error("MCP_INVALID_URL");
    }
  } else {
    const windows = /^[A-Za-z]:[\\/]/.test(connection.command) && win32.isAbsolute(connection.command);
    const unix = posix.isAbsolute(connection.command);
    const local = process.platform === "win32" ? windows : unix;
    const absolute = server.enabled ? local : windows || unix;
    if (!absolute || control.test(connection.command)) throw new Error("MCP_INVALID_COMMAND");
    const executable = (windows ? win32 : posix).basename(connection.command);
    const python = /^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(executable);
    if (connection.args.some((arg) => {
      const url = URL.parse(arg);
      return control.test(arg) || (!(python && arg === "-u") && credentialArgument(arg)) || /(?:^|\s)[A-Z_][A-Z0-9_]*=/u.test(arg) ||
        Boolean(url && (url.username || url.password || [...url.searchParams.keys()].some((key) => credentialArgument(key))));
    })) throw new Error("MCP_INVALID_ARGS");
  }
  return server;
}

const transportHeaders = new Set(["accept", "connection", "content-length", "content-type", "transfer-encoding", "host", "origin",
  "cookie", "upgrade", "expect", "te", "trailer", "mcp-session-id", "mcp-protocol-version", "last-event-id"]);
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;

function invalidAccess(): never { throw new Error("MCP_INVALID_ACCESS"); }

function prepareAccess(connection: McpServer["connection"], input: McpAccessInput | undefined, before?: StoredMcpEntry): McpAccess | undefined {
  const previous = before?.access;
  const unchanged = isDeepStrictEqual(connection, before?.connection);
  if (!input) {
    if (!unchanged && (previous?.type === "http" || previous?.env.some(({ source }) => source !== "value"))) invalidAccess();
    return previous?.type === connection.type ? previous : undefined;
  }
  if (input.type !== connection.type) invalidAccess();
  const seen = new Set<string>();
  function unique(name: string) {
    if (seen.has(name)) invalidAccess();
    seen.add(name);
  }
  if (input.type === "http") {
    const headers = input.headers.map(({ name, value }) => {
      const key = name.toLowerCase();
      unique(key);
      if (transportHeaders.has(key) || /^(?:proxy-|sec-)/.test(key)) invalidAccess();
      const resolved = value ?? (unchanged && previous?.type === "http"
        ? previous.headers.find((item) => item.name.toLowerCase() === key)?.value : undefined);
      if (!resolved?.trim() || control.test(resolved)) invalidAccess();
      try { validateHeaderName(name); validateHeaderValue(name, resolved); } catch { invalidAccess(); }
      return { name, value: resolved };
    });
    return headers.length ? { type: "http", headers } : undefined;
  }
  const env = input.env.map((row) => {
    const { name } = row;
    unique(process.platform === "win32" ? name.toUpperCase() : name);
    if (!variableName.test(name) || name === "__proto__" || name === "constructor" || proxyEnvName.test(name)) invalidAccess();
    if (row.source === "host") {
      if (!variableName.test(row.variable)) invalidAccess();
      return row;
    }
    const retained = unchanged && previous?.type === "stdio"
      ? previous.env.find((item) => item.name === name && item.source === "secret") : undefined;
    const value = row.value ?? (retained && "value" in retained ? retained.value : undefined);
    if (value === undefined || value.includes("\0") || (row.source === "secret" && !value.length)) invalidAccess();
    return { name, source: row.source, value };
  });
  return { type: "stdio", env };
}

export function prepareMcpChange(config: McpConfig, change: McpResolvedChange, createId?: string) {
  const before = change.action === "create" ? undefined : config.servers.find(({ id }) => id === change.id);
  if (change.action !== "create") {
    if (!before) throw new Error("MCP_NOT_FOUND");
    if (before.version !== change.version) throw new Error("MCP_CONFLICT");
  }
  let after: StoredMcpEntry | undefined;
  if (change.action === "create") {
    if (!createId || config.servers.some(({ id }) => id === createId)) throw new Error("MCP_CONFLICT");
    const server = validate(change.server);
    const access = prepareAccess(server.connection, change.access);
    after = { ...server, id: createId, version: 1, ...(access ? { access } : {}) };
  } else if (change.action === "edit") {
    const { id, version, access: previous, ...values } = before!;
    const updated = validate({ ...values, ...change.patch });
    const access = prepareAccess(updated.connection, change.access, before);
    if (isDeepStrictEqual(values, updated) && isDeepStrictEqual(previous, access)) throw new Error("REVIEW_NO_CHANGES");
    after = { ...updated, id, version: version + 1, ...(access ? { access } : {}) };
  }
  const servers = before
    ? config.servers.flatMap((entry) => entry.id === before.id ? (after ? [after] : []) : [entry])
    : [...config.servers, after!];
  return { config: { revision: config.revision + 1, servers }, before, after };
}

export function mcpReviewEntry({ access: _access, ...entry }: StoredMcpEntry): McpEntry { return entry; }

export function mcpSettingsEntry({ access, ...entry }: StoredMcpEntry): McpSettingsEntry {
  if (!access) return entry;
  return { ...entry, access: access.type === "http" ? { type: "http", headers: access.headers.map(({ name }) => name) }
    : { type: "stdio", env: access.env.map((row) => row.source === "secret" ? { name: row.name, source: row.source } : row) } };
}

export function mcpSummary({ id, name, enabled, version, connection }: McpEntry) {
  return { id, name, enabled, version, type: connection.type };
}

export function mcpLaunchServers(botId: string, config: McpConfig): PluginSessionOpenRequest["mcpServers"] {
  return Object.fromEntries(config.servers.filter(({ enabled, access }) => enabled && !access)
    .map(({ id, connection }) => [`personal-assistants-${botId}-${id}`, connection]));
}

export function matchesMcpScheduleRun(
  run: { status: string; workspaceId?: string | null; agentId?: string | null } | undefined,
  agentId: string,
  workspaceId: string,
) {
  return run?.status === "running" && run.workspaceId === workspaceId && run.agentId === agentId;
}


export function isMcpUnsupported(text: string) {
  // Paseo reports capability failures as text and names the contributing plugins.
  const owners = /does not support MCP servers \(plugin ([^)]+)\)/.exec(text)?.[1];
  return text.includes("MCP_PROVIDER_UNSUPPORTED") || (owners?.split(", ").includes("personal-assistants") ?? false);
}

export function mcpLaunchError(error: unknown) {
  if (!(error instanceof Error)) return;
  if (isMcpUnsupported(error.message)) return "MCP_PROVIDER_UNSUPPORTED";
  return ["MCP_HOST_ENV_MISSING", "MCP_LOOPBACK_PROXY"].find((code) => error.message.includes(code));
}

export function sanitizeMcpDiagnostic(text: string, config: McpConfig) {
  if (isMcpUnsupported(text)) return "MCP_PROVIDER_UNSUPPORTED";
  if (config.servers.some(({ connection, access }) => {
    if (access) return true;
    const values = connection.type === "http" ? [connection.url, URL.parse(connection.url)?.href]
      : [connection.command, ...connection.args];
    return values.some((value) => value && value.length >= 4 && text.includes(value));
  })) return "MCP_RUN_FAILED";
  return text;
}
