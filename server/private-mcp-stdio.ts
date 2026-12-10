import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpConfig, StoredMcpEntry } from "../shared/private-mcp.ts";
import { proxyEnvName } from "./http-proxy.ts";

const tokenName = "PASEO_BOT_MCP_LAUNCH_TOKEN";

const run = String.raw`
const { spawn } = require("node:child_process");
const { createConnection } = require("node:net");
const token = process.env.PASEO_BOT_MCP_LAUNCH_TOKEN;
delete process.env.PASEO_BOT_MCP_LAUNCH_TOKEN;
if (!token) process.exit(1);
const socket = createConnection(process.argv[1]);
socket.setEncoding("utf8");
socket.setTimeout(5000, () => { process.exitCode = 1; socket.destroy(); });
socket.on("error", () => { process.exitCode = 1; });
socket.once("connect", () => socket.write(token));
let payload = "";
let received = false;
socket.once("end", () => { if (!received) process.exitCode = 1; });
socket.on("data", (chunk) => {
  payload += chunk;
  if (!payload.endsWith("\n")) return;
  received = true;
  socket.destroy();
  try {
    const { command, args, env } = JSON.parse(payload);
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ["inherit", "inherit", "ignore"],
      windowsHide: true,
    });
    child.on("error", () => { process.exitCode = 1; });
    child.on("exit", (code) => { process.exitCode = code ?? 1; });
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  } catch {
    process.exitCode = 1;
  }
});
`;

export function createPrivateMcpStdio(signal: AbortSignal, hostEnv = process.env) {
  const launches = new Map<string, string>();
  const payloads = new Map<string, string>();
  const identity = (botId: string, entry: StoredMcpEntry) => `${botId}/${entry.id}/${entry.version}`;
  let broker: Promise<string> | undefined;

  async function listen() {
    const directory = process.platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "pmcp-"));
    const path = directory ? join(directory, "env.sock") : String.raw`\\.\pipe\paseo-bot-mcp-${randomUUID()}`;
    const sockets = new Set<Socket>();
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => socket.destroy());
      socket.setEncoding("utf8");
      socket.setTimeout(5_000, () => socket.destroy());
      let token = "";
      socket.on("data", (chunk: string) => {
        token += chunk;
        if (token.length > 43) socket.destroy();
        if (token.length === 43) socket.end((payloads.get(token) ?? "") + "\n");
      });
    });
    const cleanup = () => {
      server.close();
      for (const socket of sockets) socket.destroy();
      if (directory) void rm(directory, { recursive: true, force: true }).catch(() => undefined);
    };
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(path, () => { server.off("error", reject); resolve(); });
      });
      server.unref();
      signal.throwIfAborted();
      signal.addEventListener("abort", cleanup, { once: true });
      return path;
    } catch {
      cleanup();
      throw new Error("MCP_OPEN_FAILED");
    }
  }

  signal.addEventListener("abort", () => { launches.clear(); payloads.clear(); }, { once: true });
  return {
    async connection(botId: string, entry: StoredMcpEntry) {
      const { connection, access } = entry;
      if (connection.type !== "stdio" || access?.type !== "stdio") throw new Error("MCP_INVALID_ACCESS");
      signal.throwIfAborted();
      const env = Object.fromEntries(Object.entries(hostEnv).filter(([name]) => proxyEnvName.test(name) || name === "PATH" || name === "Path"));
      for (const row of access.env) {
        const value = row.source === "host" ? hostEnv[row.variable] : row.value;
        if (value === undefined) throw new Error("MCP_HOST_ENV_MISSING");
        env[row.name] = value;
      }
      broker ??= listen().catch((error) => { broker = undefined; throw error; });
      const path = await broker;
      signal.throwIfAborted();
      const key = identity(botId, entry);
      const token = launches.get(key) ?? randomBytes(32).toString("base64url");
      const payload = JSON.stringify({ command: connection.command, args: connection.args, env });
      launches.set(key, token);
      payloads.set(token, payload);
      return { type: "stdio" as const, command: process.execPath, args: ["-e", run, "--", path],
        env: { [tokenName]: token, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } };
    },
    prune(botId: string, config: McpConfig) {
      const keep = new Set(config.servers.filter(({ enabled }) => enabled).map((entry) => identity(botId, entry)));
      for (const [key, token] of launches) {
        if (key.startsWith(botId + "/") && !keep.has(key)) {
          payloads.delete(token);
          launches.delete(key);
        }
      }
    },
  };
}
