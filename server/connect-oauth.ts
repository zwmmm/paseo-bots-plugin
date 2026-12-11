import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { z } from "zod";
import { proxyHttpDispatcher, proxyUrlForHttp } from "./http-proxy.ts";
import { ConnectError, type AuthorizationContext, type ConnectCredential } from "./connect-provider.ts";
import type { ConnectDefinition, ConnectLocale } from "../shared/connect.ts";
import { connectIcons } from "../shared/connect-icons.ts";

type RemoteApp = Extract<ConnectDefinition, { provider: "remote-mcp" }>;
type OAuthCredential = Extract<ConnectCredential, { kind: "oauth" }>;
type Client = { id: string; secret?: string };
type OAuthFlow = { authorization: string; token: string; resource?: string; scope?: string; client: Client };

export const driveFileId = z.string().regex(/^[A-Za-z0-9_-]{1,180}$/);
const googleScope = "https://www.googleapis.com/auth/drive.file";
const googleToken = "https://oauth2.googleapis.com/token";
const googleAbout = "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)";

export function googleClient() {
  const id = process.env.PASEO_CONNECT_GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.PASEO_CONNECT_GOOGLE_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : undefined;
}

export async function connectFetch(url: string | URL, init: RequestInit = {}) {
  const timeout = AbortSignal.timeout(25_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    const transport = { dispatcher: proxyHttpDispatcher(url) };
    return await fetch(url, { ...init, ...transport, signal, redirect: "error" });
  } catch {
    if (init.signal?.aborted) throw init.signal.reason;
    // Fetch rejects before receiving a provider response when CONNECT or the
    // configured proxy transport fails. Keep its raw diagnostic off the wire.
    if (proxyUrlForHttp(url)) throw new ConnectError("proxy_failed");
    throw new ConnectError("failed");
  }
}

async function json(url: string, init: RequestInit) {
  const response = await connectFetch(url, init);
  if (!response.ok) {
    await response.body?.cancel();
    throw new ConnectError(response.status === 407 ? "proxy_failed" : "failed");
  }
  return response.json() as Promise<unknown>;
}

function trustedUrl(value: string, origins: readonly string[]) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !origins.includes(url.origin) || url.username || url.password || url.hash) {
    throw new ConnectError("failed");
  }
  return url.href;
}

async function oauthFlow(app: RemoteApp, redirect: string, signal: AbortSignal): Promise<OAuthFlow> {
  if (app.oauth.kind === "google") {
    const client = googleClient();
    if (!client) throw new ConnectError("failed");
    return { client, authorization: "https://accounts.google.com/o/oauth2/v2/auth", token: googleToken, scope: googleScope };
  }
  const endpoint = new URL(app.endpoint);
  const resourceMetadata = new URL("/.well-known/oauth-protected-resource" + endpoint.pathname, endpoint);
  const metadata = z.object({
    resource: z.string(), authorization_servers: z.array(z.string()).min(1),
    scopes_supported: z.array(z.string()).optional(),
  }).parse(await json(resourceMetadata.href, { signal }));
  if (new URL(metadata.resource).href !== endpoint.href) throw new ConnectError("failed");
  const issuer = new URL(trustedUrl(metadata.authorization_servers[0], app.oauth.origins));
  const discovery = new URL("/.well-known/oauth-authorization-server" + (issuer.pathname === "/" ? "" : issuer.pathname), issuer.origin);
  const server = z.object({
    issuer: z.string(), authorization_endpoint: z.string(), token_endpoint: z.string(), registration_endpoint: z.string(),
    code_challenge_methods_supported: z.array(z.string()),
  }).parse(await json(discovery.href, { signal }));
  if (new URL(server.issuer).href !== issuer.href || !server.code_challenge_methods_supported.includes("S256")) {
    throw new ConnectError("failed");
  }
  const authorization = trustedUrl(server.authorization_endpoint, app.oauth.origins);
  const token = trustedUrl(server.token_endpoint, app.oauth.origins);
  const registration = trustedUrl(server.registration_endpoint, app.oauth.origins);
  if (metadata.scopes_supported && !app.oauth.scopes.every((scope: string) => metadata.scopes_supported?.includes(scope))) {
    throw new ConnectError("failed");
  }
  const client = z.object({ client_id: z.string().min(1), token_endpoint_auth_method: z.literal("none").optional() }).parse(await json(registration, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ client_name: "Paseo Bots", redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  }));
  return { client: { id: client.client_id }, authorization, token, resource: endpoint.href,
    scope: app.oauth.scopes.join(" ") };
}

const tokenResponse = z.object({
  access_token: z.string().min(1), token_type: z.string().toLowerCase().pipe(z.literal("bearer")),
  refresh_token: z.string().min(1).optional(), expires_in: z.number().positive().optional(),
  workspace_name: z.string().max(300).nullish(), workspace_id: z.string().max(300).optional(), user_id: z.string().max(300).optional(),
  owner: z.object({ user: z.object({ name: z.string().min(1).max(300) }).optional() }).optional(),
});

async function exchange(flow: Pick<OAuthFlow, "client" | "token" | "resource">, params: Record<string, string>, signal: AbortSignal) {
  const body = new URLSearchParams({ ...params, client_id: flow.client.id });
  if (flow.resource) body.set("resource", flow.resource);
  if (flow.client.secret) body.set("client_secret", flow.client.secret);
  const response = await connectFetch(flow.token, { method: "POST", body, signal });
  if (!response.ok) {
    const problem: unknown = await response.json().catch(() => null);
    const invalid = z.object({ error: z.enum(["invalid_grant", "invalid_client"]) }).safeParse(problem);
    if (response.status === 407) throw new ConnectError("proxy_failed");
    throw new ConnectError(params.grant_type === "refresh_token" && (invalid.success || response.status === 401) ? "reauthorize" : "failed");
  }
  const token = tokenResponse.parse(await response.json());
  return {
    accessToken: token.access_token, refreshToken: token.refresh_token,
    expiresAt: token.expires_in === undefined ? undefined : Date.now() + token.expires_in * 1000,
    account: token.workspace_name || token.owner?.user?.name,
    identity: token.user_id && token.workspace_id ? { user: token.user_id, workspace: token.workspace_id } : undefined,
  };
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function authorizationPage(response: ServerResponse, app: RemoteApp, locale: ConnectLocale, outcome: "connected" | "cancelled" | "failed", status = 200) {
  const suffix = locale === "zh"
    ? { connected: "已连接", cancelled: "授权已取消", failed: "授权失败" }
    : { connected: "connected", cancelled: "authorization cancelled", failed: "authorization failed" };
  const title = escapeHtml(app.name + " " + suffix[outcome]);
  const back = locale === "zh" ? "可以关闭此页，回到 Paseo。" : "You can close this page and return to Paseo.";
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  });
  response.end(`<!doctype html><html lang="${locale === "zh" ? "zh-Hans" : "en"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Paseo</title>
<style>
body{margin:0;color:#18211d;background:#fafbf9;font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
main{box-sizing:border-box;min-height:560px;padding:24px;display:grid;place-items:center;text-align:center}
h1,p{margin:0}h1{font-size:24px;line-height:1.4;font-weight:600}p{margin-top:8px;color:#46554d}
img{display:block;object-fit:contain;margin:0 auto 12px}
@media(max-width:480px){main{min-height:400px}}
@media(prefers-color-scheme:dark){body{color:#edf1ee;background:#191d1b}p{color:#b6c0ba}}
</style></head><body><main><div><img src="${connectIcons[app.icon]}" alt="" width="40" height="40"><h1>${title}</h1><p>${back}</p></div></main></body></html>`);
}

export async function authorizeRemote(app: RemoteApp, { signal, locale, pick, onUrl, commit }: AuthorizationContext,
  identify: (credential: OAuthCredential) => Promise<string | undefined>) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  let handleCallback: ((request: URL, response: ServerResponse) => void) | undefined;
  let origin: string;
  const server = createServer((request, response) => {
    if (!origin || request.method !== "GET" || request.headers.host !== new URL(origin).host || !request.url?.startsWith("/")) {
      response.writeHead(404).end();
      return;
    }
    let url: URL;
    try { url = new URL(request.url, origin); }
    catch { response.writeHead(400).end(); return; }
    if (url.origin !== origin || url.pathname !== "/oauth/callback" || url.searchParams.get("state") !== state || !handleCallback) {
      authorizationPage(response, app, locale, "failed", 400);
      return;
    }
    const handle = handleCallback;
    handleCallback = undefined;
    handle(url, response);
  });
  server.requestTimeout = 30_000;
  try {
    signal.throwIfAborted();
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string") throw new ConnectError("failed");
    origin = "http://127.0.0.1:" + address.port;
    const redirect = origin + "/oauth/callback";
    const flow = await oauthFlow(app, redirect, signal);
    const authorization = new URL(flow.authorization);
    authorization.search = new URLSearchParams({
      client_id: flow.client.id, redirect_uri: redirect, response_type: "code", state,
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      ...(flow.scope && { scope: flow.scope }), ...(flow.resource && { resource: flow.resource }),
      ...(app.oauth.kind === "google" && { access_type: "offline", prompt: "consent", ...(pick && { trigger_onepick: "true", allow_multiple: "true" }) }),
    }).toString();
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      handleCallback = (request, response) => {
        void (async () => {
          try {
            const { searchParams } = request;
            const code = searchParams.get("code");
            if (searchParams.get("error") === "access_denied") throw new ConnectError("cancelled");
            if (!code || searchParams.has("error")) throw new ConnectError("failed");
            const ids = pick ? z.array(driveFileId).min(1).max(100).safeParse(searchParams.get("picked_file_ids")?.split(",")) : undefined;
            if (ids && !ids.success) throw new ConnectError("cancelled");
            const { account, identity, ...token } = await exchange(flow, { grant_type: "authorization_code", code,
              redirect_uri: redirect, code_verifier: verifier }, signal);
            let label = account ?? "";
            if (app.oauth.kind === "google") {
              const { user } = z.object({ user: z.object({ emailAddress: z.email() }) }).parse(await json(googleAbout,
                { signal, headers: { Authorization: "Bearer " + token.accessToken } }));
              label = user.emailAddress;
            }
            const credential: OAuthCredential = { kind: "oauth", ...token, account: label, identity,
              clientId: flow.client.id, tokenEndpoint: flow.token, ...(ids?.success && { files: [...new Set(ids.data)] }) };
            if (!label) credential.account = await identify(credential) ?? "";
            await commit(credential);
            authorizationPage(response, app, locale, "connected");
            resolve();
          } catch (error) {
            authorizationPage(response, app, locale, error instanceof ConnectError && error.state === "cancelled" ? "cancelled" : "failed");
            reject(error);
          } finally {
            signal.removeEventListener("abort", abort);
          }
        })();
      };
      onUrl(authorization.href);
    });
  } finally {
    server.close();
    server.closeIdleConnections();
  }
}

export async function refreshRemote(app: RemoteApp, credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential> {
  if (!credential.refreshToken || !credential.tokenEndpoint) throw new ConnectError("reauthorize");
  const google = app.oauth.kind === "google";
  const client = google ? googleClient() : { id: credential.clientId };
  if (!client || client.id !== credential.clientId) throw new ConnectError("reauthorize");
  const token = google ? googleToken : trustedUrl(credential.tokenEndpoint, app.oauth.origins);
  const next = await exchange({ client, token, ...(!google && { resource: app.endpoint }) },
    { grant_type: "refresh_token", refresh_token: credential.refreshToken }, signal);
  return { ...credential, accessToken: next.accessToken, expiresAt: next.expiresAt,
    refreshToken: next.refreshToken ?? credential.refreshToken };
}
