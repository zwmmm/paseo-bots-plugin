import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { localDaemon } from "../server/schedules.ts";

test("local daemon credentials reach the daemon directly with a proxy set and no NO_PROXY", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-proxy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const credential = "test-local-credential";
  await writeFile(join(home, "local-credential"), credential);
  const shim = join(home, process.platform === "win32" ? "paseo.cmd" : "paseo");
  const runAsNodeKey = process.platform === "win32" ? "electron_run_as_node" : "ELECTRON_RUN_AS_NODE";
  delete process.env.ELECTRON_RUN_AS_NODE;
  process.env[runAsNodeKey] = "1";
  process.env.PATH = home + delimiter + process.env.PATH;
  // Node's test runner isolates this file in its own process.
  for (const key of Object.keys(process.env)) {
    if (/^(https?|all|no|wss?)_proxy$/i.test(key)) delete process.env[key];
  }

  let proxyConnections = 0;
  const proxy = createServer();
  proxy.on("connection", (socket) => {
    proxyConnections++;
    socket.destroy();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const proxyUrl = "http://127.0.0.1:" + proxy.address().port;
  process.env.HTTP_PROXY = proxyUrl;
  process.env.https_proxy = proxyUrl;
  process.env.ALL_PROXY = proxyUrl;

  const lan = Object.values(networkInterfaces()).flat().find(
    (entry) => entry?.family === "IPv4" && !entry.internal,
  )?.address;
  const cases = [
    { name: "local interface", host: lan, skip: !lan },
    { name: "loopback", host: "127.0.0.1" },
    { name: "localhost", host: "127.0.0.1", reportedHost: "localhost" },
    { name: "wildcard", host: "127.0.0.1", reportedHost: "0.0.0.0" },
    { name: "Unix socket", path: join(home, "daemon.sock"), skip: process.platform === "win32" },
    {
      name: "owner IPC",
      path: process.platform === "win32" ? `\\\\.\\pipe\\paseo-bots-test-${process.pid}` : join(home, "owner with spaces.sock"),
      ownerIpc: true,
    },
  ];
  for (const { name, host, reportedHost = host, path, ownerIpc, skip } of cases) {
    await t.test(name, { skip }, async (t) => {
      const server = createServer();
      const daemon = new WebSocketServer({ server, path: "/ws" });
      t.after(async () => {
        for (const socket of daemon.clients) socket.terminate();
        await new Promise((resolve) => daemon.close(resolve));
        await new Promise((resolve) => server.close(resolve));
      });
      const hellos = [];
      daemon.on("connection", (ws) => ws.once("message", (frame) => {
        hellos.push(JSON.parse(frame));
        ws.send(JSON.stringify({
          type: "session", message: { type: "status", payload: { status: "server_info", serverId: "test" } },
        }));
      }));
      if (path) server.listen(path);
      else server.listen(0, host);
      await once(server, "listening");

      // Exercise CLI discovery without reading the user's daemon status or credentials.
      const listen = path ? "unix://" + path : reportedHost + ":" + server.address().port;
      const status = JSON.stringify(ownerIpc ? { ownerEndpoint: path, listen: "127.0.0.1:1" } : { listen });
      await writeFile(shim, process.platform === "win32"
        ? "@if defined ELECTRON_RUN_AS_NODE exit /b 1\r\n@echo " + status + "\r\n"
        : "#!/bin/sh\n[ -z \"$ELECTRON_RUN_AS_NODE\" ] || exit 1\nprintf '%s\\n' '" + status + "'\n", { mode: 0o700 });

      const before = proxyConnections;
      try {
        await localDaemon(home)(async (client) => assert.ok(client.isConnected));
      } finally {
        assert.equal(proxyConnections, before);
      }
      assert.equal(process.env[runAsNodeKey], "1");
      assert.equal(hellos.length, 1);
      assert.equal(hellos[0].type, "hello");
      assert.deepEqual(hellos[0].auth, ownerIpc ? undefined : { kind: "localCredential", token: credential });
    });
  }
});
