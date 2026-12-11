import { Agent, MockAgent } from "undici";

export function mockObsidianNetwork(t) {
  const mock = new MockAgent();
  mock.disableNetConnect();
  const origin = "http://127.0.0.1:27123";
  const server = mock.get(origin);
  const dispatch = t.mock.method(Agent.prototype, "dispatch", (options, handler) => {
    if (String(options.origin) !== origin) throw new Error("Unexpected Obsidian request origin");
    if (!options.body?.[Symbol.asyncIterator]) return server.dispatch(options, handler);
    void (async () => {
      const body = [];
      for await (const chunk of options.body) body.push(Buffer.from(chunk));
      server.dispatch({ ...options, body: Buffer.concat(body) }, handler);
    })().catch((error) => handler.onError(error));
    return true;
  });
  t.after(async () => { dispatch.mock.restore(); await mock.close(); });

  return {
    server,
    verify: () => mock.assertNoPendingInterceptors(),
    tool(key, name, args, result) {
      const headers = { authorization: "Bearer " + key };
      const request = (method) => ({
        method: "POST", path: "/mcp/", headers, body: (body) => JSON.parse(body).method === method,
      });
      const reply = (message, payload) => ({
        statusCode: 200, responseOptions: { headers: { "content-type": "application/json" } },
        data: JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(message.body).id, result: payload }),
      });
      server.intercept(request("initialize")).reply((message) => reply(message, {
        protocolVersion: JSON.parse(message.body).params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "Obsidian", version: "5.6.0" },
      }));
      server.intercept(request("notifications/initialized")).reply(202);
      const call = server.intercept({ ...request("tools/call"), body: (body) => {
        const message = JSON.parse(body);
        if (message.method !== "tools/call" || message.params.name !== name) return false;
        return Object.keys(args).length === Object.keys(message.params.arguments).length &&
          Object.entries(args).every(([field, value]) => message.params.arguments[field] === value);
      } });
      if (result instanceof Error) call.replyWithError(result);
      else call.reply((message) => reply(message, { ...result, content: [
        { type: "text", text: typeof result.body === "string" ? result.body : JSON.stringify(result.body) },
      ] }));
    },
  };
}
