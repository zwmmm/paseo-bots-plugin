import { connect as tlsConnect } from "node:tls";
import { getProxyForUrl } from "proxy-from-env";
import { SocksClient } from "socks";
import { Agent, ProxyAgent, type Dispatcher } from "undici";

const agents = new Map<string, Dispatcher>();
export const proxyEnvName = /^(?:https?|all|no)_proxy$/i;

export function proxyUrlForHttp(url: string | URL) {
  const target = new URL(url);
  const useHttp = target.protocol === "https:" && !(process.env.https_proxy || process.env.HTTPS_PROXY) &&
    !!(process.env.http_proxy || process.env.HTTP_PROXY);
  return getProxyForUrl(useHttp ? "http://" + target.hostname + ":" + (target.port || "443") : target.href);
}

export function proxyHttpDispatcher(url: string | URL) {
  const proxy = proxyUrlForHttp(url);
  if (!proxy) return;
  const cached = agents.get(proxy);
  if (cached) return cached;
  const server = new URL(proxy);
  let agent: Dispatcher;
  if (server.protocol === "http:" || server.protocol === "https:") {
    agent = new ProxyAgent({ uri: server.origin, ...(server.username || server.password ? {
      token: "Basic " + Buffer.from(decodeURIComponent(server.username) + ":" + decodeURIComponent(server.password)).toString("base64"),
    } : {}) });
  } else if (["socks:", "socks5:", "socks5h:", "socks4:", "socks4a:"].includes(server.protocol)) {
    agent = new Agent({ connect(options, complete) {
      const type = server.protocol.startsWith("socks4") ? 4 : 5;
      void SocksClient.createConnection({
        command: "connect", timeout: 15_000,
        proxy: { host: server.hostname.replace(/^\[|\]$/g, ""), port: Number(server.port || 1080), type,
          userId: decodeURIComponent(server.username), password: decodeURIComponent(server.password) },
        destination: { host: options.hostname, port: Number(options.port || 443) },
      }).then(({ socket }) => {
        if (options.protocol === "http:") { complete(null, socket); return; }
        const encrypted = tlsConnect({ socket, servername: options.hostname, rejectUnauthorized: true });
        const failed = (error: Error) => complete(error, null);
        encrypted.once("error", failed);
        encrypted.once("secureConnect", () => {
          encrypted.off("error", failed);
          encrypted.setTimeout(0);
          complete(null, encrypted);
        });
        encrypted.setTimeout(15_000, () => encrypted.destroy(new Error("HTTP_PROXY_CONNECTION_FAILED")));
      }, (error: Error) => complete(error, null));
    } });
  } else throw new Error("HTTP_PROXY_CONNECTION_FAILED");
  agents.set(proxy, agent);
  return agent;
}
