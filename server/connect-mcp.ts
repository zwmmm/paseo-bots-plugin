import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { ConnectDefinition } from "../shared/connect.ts";
import { authorizeRemote, connectFetch, driveFileId, googleClient, refreshRemote } from "./connect-oauth.ts";
import { ConnectError, type ConnectCredential, type ConnectProvider, type ProviderContext } from "./connect-provider.ts";

function remote(app: ConnectDefinition) {
  if (app.provider !== "remote-mcp") throw new ConnectError("failed");
  return app;
}

function oauth(credential: ConnectCredential) {
  if (credential.kind !== "oauth") throw new ConnectError("reauthorize");
  return credential;
}

async function session<T>(app: ConnectDefinition, raw: ConnectCredential, { signal }: ProviderContext, use: (client: Client) => Promise<T>) {
  const credential = oauth(raw);
  const transport = new StreamableHTTPClientTransport(new URL(remote(app).endpoint), {
    fetch: (url, init) => connectFetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal }),
    requestInit: { redirect: "error", headers: { Authorization: "Bearer " + credential.accessToken } },
  });
  const client = new Client({ name: "Paseo Bots", version: "1.0.0" });
  try {
    await client.connect(transport, { signal, timeout: 25_000 });
    return await use(client);
  } catch (error) {
    if (error instanceof StreamableHTTPError && error.code === 401) throw new ConnectError("reauthorize");
    if (error instanceof StreamableHTTPError && error.code === 403) throw new ConnectError("permission");
    if (error instanceof StreamableHTTPError && error.code === 407) throw new ConnectError("proxy_failed");
    throw error;
  } finally {
    if (!signal.aborted) await transport.terminateSession().catch(() => undefined);
    await client.close();
  }
}

async function discover(client: Client, signal: AbortSignal) {
  const tools = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { signal, timeout: 25_000 });
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor && (cursors.has(cursor) || cursors.size >= 20)) throw new ConnectError("failed");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return tools;
}

export const remoteMcpProvider: ConnectProvider = {
  async inspect(app) {
    return remote(app).oauth.kind === "google" && !googleClient() ? "setup_required" : "ready";
  },
  authorize(app, context) {
    return authorizeRemote(remote(app), context, async (credential) => {
      if (!("identityTool" in app)) return;
      return session(app, credential, context, async (client) => {
        const tool = (await discover(client, context.signal)).find(({ name }) => name === app.identityTool);
        if (!tool) return;
        const result = await client.callTool({ name: tool.name, arguments: {} }, undefined, { signal: context.signal, timeout: 10_000 });
        if (result.isError) return;
        const first = Array.isArray(result.content) ? result.content[0] : undefined;
        const raw: unknown = result.structuredContent ?? (first?.type === "text" ? JSON.parse(first.text) : undefined);
        const info = z.object({ workspace: z.object({ name: z.string().max(300) }),
          user: z.object({ name: z.string().max(300), email: z.email().optional() }) }).safeParse(raw);
        if (!info.success) return;
        return info.data.user.email || info.data.user.name || info.data.workspace.name;
      }).catch(() => undefined);
    });
  },
  refresh: (app, credential, { signal }) => refreshRemote(remote(app), oauth(credential), signal),
  tools: (app, credential, context) => session(app, credential, context, (client) => discover(client, context.signal)),
  read(app, credential, name, args, context) {
    const google = remote(app).oauth.kind === "google";
    let source: string | undefined;
    if (google) {
      const id = driveFileId.safeParse(args.fileId);
      if (!id.success || !oauth(credential).files?.includes(id.data)) throw new Error("CONNECT_FILE_NOT_SELECTED");
      source = "https://drive.google.com/open?id=" + id.data;
    }
    return session(app, credential, context, async (client) => {
      const tool = (await discover(client, context.signal)).find(({ name: candidate }) => candidate === name);
      if (!tool) throw new Error("CONNECT_TOOL_DENIED");
      const validator = new AjvJsonSchemaValidator().getValidator(tool.inputSchema);
      if (!validator(args).valid) throw new Error("CONNECT_INVALID_ARGUMENTS");
      const result = await client.callTool({ name, arguments: args }, undefined, { signal: context.signal, timeout: 25_000 });
      if (result.isError) {
        const diagnostic = JSON.stringify(result);
        if (/unauthenticated|invalid_token|expired token/i.test(diagnostic)) throw new ConnectError("reauthorize");
        if (/permission.denied|insufficient.scope|access denied/i.test(diagnostic)) throw new ConnectError("permission");
        throw new ConnectError("failed");
      }
      return { ...(source && { source }), content: result.content, structuredContent: result.structuredContent };
    });
  },
};
