import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, extname, isAbsolute, join } from "node:path";
import type { McpResolvedChange, McpServer, McpSettingsChange, McpSettingsServer } from "../shared/private-mcp.ts";

function words(line: string) {
  const args: string[] = [];
  let quote: "'" | '"' | undefined;
  let word = "";
  let started = false;
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(line)) throw new Error("MCP_INVALID_ARGS");
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line[index + 1];
    if (char === "\\" && next && ((quote === '"' && /["\\]/u.test(next)) || (!quote && /[\s"'\\]/u.test(next)))) {
      word += next;
      started = true;
      index++;
    } else if (char === quote) {
      quote = undefined;
    } else if (!quote && (char === "'" || char === '"')) {
      quote = char;
      started = true;
    } else if (!quote && /\s/u.test(char)) {
      if (started) args.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error("MCP_INVALID_ARGS");
  if (started) args.push(word);
  return args;
}

async function resolveCommand(command: string, hostPath: string) {
  if (isAbsolute(command)) return command;
  if (!command || /[\\/:]/u.test(command) || command === "." || command === "..") throw new Error("MCP_INVALID_COMMAND");
  const names = process.platform === "win32" && !extname(command) ? [command + ".exe", command + ".com"] : [command];
  for (const directory of hostPath.split(delimiter).filter(isAbsolute)) {
    for (const name of names) {
      const path = join(directory, name);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch { /* Continue with the next executable on the host PATH. */ }
    }
  }
  throw new Error("MCP_INVALID_COMMAND");
}

async function resolveConnection(connection: McpSettingsServer["connection"], hostPath: string): Promise<McpServer["connection"]> {
  if (!("commandLine" in connection)) return connection;
  const [command, ...args] = words(connection.commandLine);
  return { type: "stdio", command: await resolveCommand(command ?? "", hostPath), args };
}

export async function resolveMcpSettingsChange(change: McpSettingsChange, hostPath = process.env.PATH ?? ""): Promise<McpResolvedChange> {
  if (change.action === "create") {
    const { connection } = change.server;
    return { ...change, server: { ...change.server, connection: await resolveConnection(connection, hostPath) } };
  }
  if (change.action === "edit") {
    const { connection, ...patch } = change.patch;
    return { ...change, patch: connection ? { ...patch, connection: await resolveConnection(connection, hostPath) } : patch };
  }
  return change;
}
