import { execFile } from "node:child_process";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { feishuScopePolicyMessage } from "../shared/connect.ts";
import { ConnectError, type ConnectCredential, type ConnectProvider } from "./connect-provider.ts";
import { proxyEnvName, proxyUrlForHttp } from "./http-proxy.ts";

const execute = promisify(execFile);
const larkTool = "read_feishu_document";
const larkSearch = "search_feishu_documents";
const larkReadTool = {
  name: larkTool, description: "Read a Feishu cloud document or wiki page from its HTTPS link.",
  inputSchema: { type: "object", properties: { url: { type: "string", format: "uri" } }, required: ["url"], additionalProperties: false },
};
const larkSearchTool = {
  name: larkSearch, description: "Search Feishu Docs and Wiki by keyword with the connected CLI identity.",
  inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 500 } },
    required: ["query"], additionalProperties: false },
};

function larkEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    proxyEnvName.test(name) || [
      "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
      "LANG", "LC_ALL", "TMPDIR", "USER", "SYSTEMROOT", "WINDIR", "TEMP", "TMP",
      "LARKSUITE_CLI_CONFIG_DIR", "LARKSUITE_CLI_DATA_DIR",
    ].includes(name)));
  // Go's HTTP client reads HTTP(S)_PROXY and NO_PROXY. Normalize the same
  // precedence as the plugin's HTTP clients, including ALL_PROXY fallback.
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY;
  return { ...env, HTTPS_PROXY: proxy, https_proxy: proxy,
    HTTP_PROXY: env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY,
    NO_PROXY: env.no_proxy || env.NO_PROXY,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
  };
}

function classifyCli(diagnostic: string) {
  if (diagnostic.includes(feishuScopePolicyMessage)) return new ConnectError("permission", feishuScopePolicyMessage);
  if (/proxyconnect|proxy authentication|proxy connection/i.test(diagnostic)) return new ConnectError("proxy_failed");
  if (/keychain|credential storage/i.test(diagnostic)) return new ConnectError("failed");
  if (/permission|forbidden|missing.scope|scope.*not granted|230002|99991672/i.test(diagnostic)) return new ConnectError("permission");
  if (/not_configured|config init|invalid_grant|invalid.*token|token.*expired|user.*not logged in|no.*user credential/i.test(diagnostic)) return new ConnectError("reauthorize");
  if (proxyUrlForHttp("https://open.feishu.cn") && /dial tcp|connection refused|network is unreachable/i.test(diagnostic)) {
    return new ConnectError("proxy_failed");
  }
  return new ConnectError("failed");
}

async function executable(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const override = process.env.PASEO_CONNECT_LARK_CLI;
  const name = process.platform === "win32" ? "lark-cli.exe" : "lark-cli";
  const paths = override ? [override] : (env.PATH ?? "").split(delimiter).filter(isAbsolute).map((path) => join(path, name));
  for (const path of paths) {
    if (!isAbsolute(path)) continue;
    try {
      const { stdout } = await execute(path, ["--version"], { env, signal, timeout: 4_000, maxBuffer: 1024 });
      const version = /^lark-cli version v?1\.(\d+)\.(\d+)/m.exec(stdout);
      if (version && (Number(version[1]) > 0 || Number(version[2]) >= 101)) return path;
    } catch {
      signal.throwIfAborted();
    }
  }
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

const authStatus = z.object({
  identity: z.string(),
  identities: z.object({ user: z.object({
    available: z.boolean(), openId: z.string().optional(), userName: z.string().optional(), message: z.string().optional(),
  }), bot: z.object({ available: z.boolean(), name: z.string().optional() }).optional() }),
});

async function cliSession(signal: AbortSignal) {
  const env = larkEnvironment();
  const path = await executable(env, signal);
  if (!path) return;
  const status = authStatus.parse(await run(path, ["auth", "status", "--json"], env, signal, 10_000));
  const { bot, user } = status.identities;
  if (status.identity === "bot" && bot?.available) {
    return { path, env, credential: { kind: "lark" as const, identity: "bot" as const, account: bot.name ?? "" } };
  }
  if (user.message === feishuScopePolicyMessage) throw new ConnectError("permission", user.message);
  if (status.identity !== "user" || !user.available || !user.openId) throw new ConnectError("reauthorize");
  return { path, env, credential: { kind: "lark" as const, identity: "user" as const, account: user.userName ?? "", userId: user.openId } };
}

async function connectedCli(credential: ConnectCredential, signal: AbortSignal) {
  const session = await cliSession(signal);
  if (!session || credential.kind !== "lark" ||
      credential.identity !== session.credential.identity || credential.userId !== session.credential.userId) {
    throw new ConnectError("reauthorize");
  }
  return session;
}

export const larkCliProvider: ConnectProvider = {
  async inspect(_app, { signal }) {
    return await executable(larkEnvironment(), signal) ? "ready" : "install_required";
  },
  async readSession({ signal }) {
    return (await cliSession(signal))?.credential ?? "install_required";
  },
  async tools(_app, credential, { signal }) {
    await connectedCli(credential, signal);
    return [larkSearchTool, larkReadTool];
  },
  async read(_app, credential, name, args, { signal }) {
    const { path, env, credential: { identity } } = await connectedCli(credential, signal);
    if (name === larkSearch) {
      const { query } = z.strictObject({ query: z.string().trim().min(1).max(500) }).parse(args);
      return run(path, [identity === "bot" ? "drive" : "docs", "+search", "--as", identity, "--query=" + query,
        "--page-size", "15", "--json"], env, signal, 30_000);
    }
    if (name !== larkTool) throw new Error("CONNECT_TOOL_DENIED");
    const { url } = z.strictObject({ url: z.url() }).parse(args);
    const source = feishuDocumentLink(url);
    const data = await run(path, ["docs", "+fetch", "--as", identity, "--doc", source, "--doc-format", "markdown"], env, signal, 30_000);
    return { source, data };
  },
};
