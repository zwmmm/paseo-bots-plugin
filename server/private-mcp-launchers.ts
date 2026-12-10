import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { McpLaunchers } from "../shared/private-mcp.ts";

async function executable(path: string) {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile() ? await realpath(path) : undefined;
  } catch {
    return undefined;
  }
}

export async function mcpLaunchers(hostPath = process.env.PATH ?? "", platform = process.platform): Promise<McpLaunchers> {
  const paths = hostPath.split(delimiter).filter(isAbsolute);
  async function find(name: string) {
    for (const directory of paths) {
      const path = await executable(join(directory, name));
      if (path) return path;
    }
  }
  if (platform !== "win32") {
    const [node, npx, npm] = await Promise.all([find("node"), find("npx"), find("npm")]);
    return {
      ...(node && { node: { command: node, prefix: [] } }),
      ...(npx && { npx: { command: npx, prefix: [] } }),
      ...(npm && { npm: { command: npm, prefix: [] } }),
    };
  }
  const node = await find("node.exe");
  if (!node) return {};
  const cli = join(dirname(node), "node_modules", "npm", "bin");
  const [npx, npm] = await Promise.all([executable(join(cli, "npx-cli.js")), executable(join(cli, "npm-cli.js"))]);
  return {
    node: { command: node, prefix: [] },
    ...(npx && { npx: { command: node, prefix: [npx] } }),
    ...(npm && { npm: { command: node, prefix: [npm] } }),
  };
}
