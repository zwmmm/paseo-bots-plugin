import { createRequire } from "node:module";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { callDiscoveredTool, discover } from "./connect-mcp.ts";
import { ConnectError, type ConnectProvider } from "./connect-provider.ts";
import { proxyEnvName } from "./http-proxy.ts";

async function appleSession<T>(pluginDirectory: () => Promise<string>, signal: AbortSignal, run: (client: Client) => Promise<T>) {
  if (process.platform !== "darwin") throw new ConnectError("failed");
  signal.throwIfAborted();
  const resolveModule = createRequire(join(await pluginDirectory(), "package.json")).resolve;
  const proxy = Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) =>
    proxyEnvName.test(name) && value !== undefined ? [[name, value]] : []));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolveModule("mcp-icloud")],
    env: { ...proxy, USE_LOCAL_MODE: "true", ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    stderr: "ignore",
  });
  const client = new Client({ name: "Paseo Bots", version: "1.0.0" });
  try {
    await client.connect(transport, { signal, timeout: 15_000 });
    return await run(client);
  } finally {
    await client.close();
  }
}

export function createAppleAppsProvider(pluginDirectory: () => Promise<string>): ConnectProvider {
  return {
    async inspect() {
      return process.platform === "darwin" ? "ready" : "platform_unsupported";
    },
    async authorize(_app, { signal, commit }) {
      await appleSession(pluginDirectory, signal, (client) => discover(client, signal));
      await commit({ kind: "apple-apps", account: "macOS" });
    },
    tools(_app, _credential, { signal }) {
      return appleSession(pluginDirectory, signal, (client) => discover(client, signal));
    },
    read(_app, _credential, name, args, { signal }) {
      return appleSession(pluginDirectory, signal, async (client) => {
        const result = await callDiscoveredTool(client, name, args, signal);
        if (result.isError) {
          if (/-1743|not authorized to send apple events/i.test(JSON.stringify(result))) throw new ConnectError("permission");
          throw new ConnectError("failed");
        }
        return { content: result.content, structuredContent: result.structuredContent };
      });
    },
  };
}
