import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ConnectError, type ConnectProvider } from "./connect-provider.ts";
import { proxyEnvName, proxyUrlForHttp } from "./http-proxy.ts";

const execute = promisify(execFile);
const larkTool = "read_feishu_document";
const larkSearch = "search_feishu_documents";
const scope = "docx:document:readonly wiki:node:read search:docs:read";
const larkReadTool = {
  name: larkTool, description: "Read a Feishu cloud document or wiki page from its HTTPS link.",
  inputSchema: { type: "object", properties: { url: { type: "string", format: "uri" } }, required: ["url"], additionalProperties: false },
};
const larkSearchTool = {
  name: larkSearch, description: "Search Feishu Docs and Wiki by keyword with the current user’s permissions.",
  inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 500 } },
    required: ["query"], additionalProperties: false },
};


function larkEnvironment(directory: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    proxyEnvName.test(name) || ["PATH", "LANG", "LC_ALL", "TMPDIR", "USER", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"].includes(name)));
  // Go's HTTP client reads HTTP(S)_PROXY and NO_PROXY. Normalize the same
  // precedence as the plugin's HTTP clients, including ALL_PROXY fallback.
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY;
  return { ...env, HTTPS_PROXY: proxy, https_proxy: proxy,
    HTTP_PROXY: env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY,
    NO_PROXY: env.no_proxy || env.NO_PROXY,
    HOME: join(directory, "home"), USERPROFILE: join(directory, "home"),
    APPDATA: join(directory, "home"), LOCALAPPDATA: join(directory, "home"),
    LARKSUITE_CLI_CONFIG_DIR: directory, LARKSUITE_CLI_DATA_DIR: join(directory, "data"),
  };
}

function classifyCli(diagnostic: string) {
  if (/proxyconnect|proxy authentication|proxy connection/i.test(diagnostic)) return new ConnectError("proxy_failed");
  if (/access_denied|authorization declined|user denied|cancelled by user/i.test(diagnostic)) return new ConnectError("cancelled");
  if (/permission|forbidden|missing.scope|scope.*not granted|230002|99991672/i.test(diagnostic)) return new ConnectError("permission");
  if (/invalid_grant|invalid.*token|token.*expired|user.*not logged in|no.*user credential/i.test(diagnostic)) return new ConnectError("reauthorize");
  if (proxyUrlForHttp("https://open.feishu.cn") && /dial tcp|connection refused|network is unreachable/i.test(diagnostic)) {
    return new ConnectError("proxy_failed");
  }
  return new ConnectError("failed");
}

async function executable(root: string, signal: AbortSignal) {
  const override = process.env.PASEO_CONNECT_LARK_CLI;
  const name = process.platform === "win32" ? "lark-cli.exe" : "lark-cli";
  const paths = override ? [override] : (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map((path) => join(path, name));
  for (const path of paths) {
    if (!isAbsolute(path)) continue;
    try {
      const { stdout } = await execute(path, ["--version"], { env: larkEnvironment(join(root, "lark")), signal, timeout: 4_000, maxBuffer: 1024 });
      const version = /^lark-cli version v?1\.(\d+)\.(\d+)/m.exec(stdout);
      if (version && (Number(version[1]) > 0 || Number(version[2]) >= 101)) return path;
    } catch {
      signal.throwIfAborted();
    }
  }
}

function officialUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !["accounts.feishu.cn", "open.feishu.cn", "passport.feishu.cn", "www.feishu.cn", "applink.feishu.cn"].includes(url.hostname)) {
    throw new ConnectError("failed");
  }
  return url.href;
}

function configure(path: string, env: NodeJS.ProcessEnv, signal: AbortSignal, onUrl: (url: string) => void) {
  return new Promise<void>((resolve, reject) => {
    const process = spawn(path, ["config", "init", "--new", "--brand", "feishu"], {
      env, signal, stdio: ["ignore", "pipe", "pipe"], killSignal: "SIGKILL", windowsHide: true,
    });
    let lastUrl: string | undefined;
    let diagnostic = "";
    for (const output of [process.stdout, process.stderr]) {
      let buffer = "";
      output.setEncoding("utf8");
      output.on("data", (chunk: string) => {
        diagnostic = (diagnostic + chunk).slice(-12_000);
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = (lines.pop() ?? "").slice(-8_000);
        for (const line of lines) {
          for (const match of line.matchAll(/https:\/\/[^\s<>"']+/g)) {
            try {
              const url = officialUrl(match[0]);
              if (url !== lastUrl) { lastUrl = url; onUrl(url); }
            } catch { /* Only official Feishu browser links can be opened. */ }
          }
        }
      });
    }
    process.once("error", reject);
    process.once("close", (code) => code === 0 ? resolve() : reject(classifyCli(diagnostic)));
  });
}

async function run(path: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, timeout: number) {
  try {
    const result = await execute(path, args, { env, signal, timeout, maxBuffer: 2_000_000, killSignal: "SIGKILL", windowsHide: true });
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    signal.throwIfAborted();
    const detail = z.object({ stderr: z.string().optional(), stdout: z.string().optional() }).safeParse(error);
    throw classifyCli(detail.success ? (detail.data.stderr ?? "") + "\n" + (detail.data.stdout ?? "") : "");
  }
}

export function feishuDocumentLink(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !url.hostname.endsWith(".feishu.cn") || !/^\/(docx|wiki)\/[A-Za-z0-9_-]{1,180}\/?$/.test(url.pathname)) {
    throw new Error("CONNECT_INVALID_ARGUMENTS");
  }
  return url.origin + url.pathname;
}

async function removeCredentials(directory: string, path?: string) {
  if (path && process.platform === "win32") {
    // v1.0.101 uses DPAPI for secrets on Windows. The CLI removes only
    // entries found in this connector's private configuration.
    await execute(path, ["config", "remove"], { env: larkEnvironment(directory), timeout: 10_000,
      maxBuffer: 16_384, windowsHide: true }).catch(() => undefined);
  }
  await rm(directory, { recursive: true, force: true });
}

export const larkCliProvider: ConnectProvider = {
  async inspect(_app, { root, signal }) {
    return await executable(root, signal) ? "ready" : "install_required";
  },
  async authorize(_app, { root, signal, onUrl, commit }) {
    const path = await executable(root, signal);
    if (!path) throw new ConnectError("failed");
    const directory = randomUUID();
    const config = join(root, "lark", directory);
    await mkdir(join(config, "home"), { recursive: true, mode: 0o700 });
    const env = larkEnvironment(config);
    let committed = false;
    try {
      await configure(path, env, signal, onUrl);
      const device = z.object({ verification_url: z.url(), device_code: z.string().min(1).max(4096), expires_in: z.number().positive() })
        .parse(await run(path, ["auth", "login", "--scope", scope, "--no-wait", "--json"], env, signal, 30_000));
      onUrl(officialUrl(device.verification_url));
      const login = z.object({ user_name: z.string().optional(), user_open_id: z.string().min(1) }).parse(await run(path,
        ["auth", "login", "--device-code", device.device_code, "--json"], env, signal, Math.min(600, device.expires_in) * 1000));
      z.object({ identity: z.literal("user") }).parse(await run(path, ["auth", "status", "--json"], env, signal, 10_000));
      await commit({ kind: "lark", account: login.user_name || login.user_open_id, directory });
      committed = true;
    } finally {
      if (!committed) await removeCredentials(config, path);
    }
  },
  async tools() { return [larkSearchTool, larkReadTool]; },
  async read(_app, credential, name, args, { root, signal }) {
    if (credential.kind !== "lark") throw new ConnectError("reauthorize");
    const path = await executable(root, signal);
    if (!path) throw new ConnectError("failed");
    const env = larkEnvironment(join(root, "lark", credential.directory));
    if (name === larkSearch) {
      const { query } = z.strictObject({ query: z.string().trim().min(1).max(500) }).parse(args);
      return run(path, ["docs", "+search", "--as", "user", "--query=" + query, "--page-size", "15", "--json"], env, signal, 30_000);
    }
    if (name !== larkTool) throw new Error("CONNECT_TOOL_DENIED");
    const { url } = z.strictObject({ url: z.url() }).parse(args);
    const source = feishuDocumentLink(url);
    const data = await run(path, ["docs", "+fetch", "--as", "user", "--doc", source, "--doc-format", "markdown"], env, signal, 30_000);
    return { source, data };
  },
  async dispose(credential, { root, signal }) {
    if (credential.kind !== "lark") return;
    const path = process.platform === "win32" ? await executable(root, signal) : undefined;
    await removeCredentials(join(root, "lark", credential.directory), path);
  },
};
