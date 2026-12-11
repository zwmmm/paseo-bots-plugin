# Contribute a Connect app

Connect apps are part of the Paseo Bots source repository. Submit a source pull request with a stable app ID and one repeatable read-only example.

## Register the app

Add an entry to [the app registry](../shared/connect.ts). A standard OAuth MCP app can reuse the existing provider. This example uses placeholder origins for a controlled test service.

```ts
"example-docs": {
  name: "Example Docs",
  icon: "example-docs",
  description: "connectExampleDocsDescription",
  provider: "remote-mcp",
  endpoint: "https://mcp.example.com/mcp",
  oauth: {
    kind: "discovery",
    origins: ["https://mcp.example.com", "https://accounts.example.com"],
    scopes: ["documents.read"],
  },
  readTools: ["search_documents", "read_document"],
},
```

Set the official MCP endpoint, permitted OAuth origins, and the minimum authorization scopes. Use the exact upstream tool names. Add the product icon to [the icon catalog](../shared/connect-icons.ts) and the English and Simplified Chinese descriptions to [the translations](../client/strings.ts). The registry supplies the app to settings, chat cards, and the server dispatcher.

The [remote MCP provider](../server/connect-mcp.ts) uses Streamable HTTP and discovers the upstream input schemas. The [connection service](../server/connect.ts) filters discovery and dispatch through the declared read allowlist. The remote provider validates read arguments against the current schema. Add only tools with documented read behavior and preserve source links in results.

## Implement a provider when the protocol differs

Use the [provider contract](../server/connect-provider.ts). The [Feishu CLI adapter](../server/connect-lark.ts) illustrates an alternative authorization and transport.

- `inspect` reports host prerequisites. Keep it safe to call while rendering status.
- `authorize` supplies a verified OAuth URL through `onUrl` and passes the resulting server-side credential to `commit`. Honor the abort signal and clean up abandoned OAuth state. For an existing CLI login, `readSession` checks the host's signed-in user and returns the account metadata for the connection.
- `tools` returns read tool metadata. `read` validates its arguments and performs the bounded read. Use a fixed CLI executable and argument array and verify that the CLI is still signed in as the connected user.
- Add `refresh` or `dispose` if the provider needs them. Emit only safe connection states. Keep tokens, device codes, secrets, and raw upstream errors server-side. Reuse [the HTTP proxy dispatcher](../server/http-proxy.ts) and honor the launching environment's proxy exclusions.

The host store isolates credentials by app. Disconnect invalidates the authorization revision and aborts active reads. The chat tool is scoped to verified foreground Bot sessions. The app contract currently exposes discovery and read actions.

## Host setup

| App | Requirement | Authorization |
| --- | --- | --- |
| Notion | Desktop browser on the Paseo host | Official MCP OAuth discovery, Dynamic Client Registration, and PKCE. The Bot can search and read within the authorized workspaces. |
| Google Drive | Set `PASEO_CONNECT_GOOGLE_CLIENT_ID` and `PASEO_CONNECT_GOOGLE_CLIENT_SECRET` in the host launch environment. Use a registered desktop OAuth client with the AI-powered agent option, Drive API, Drive MCP API, and Google Picker enabled. | OAuth with PKCE and the `drive.file` scope. Select files in Google's desktop Picker. Paseo reads only IDs selected in the current connection. |
| Feishu Docs | Install official `lark-cli` 1.0.101 or a compatible 1.x release on the host PATH. An absolute `PASEO_CONNECT_LARK_CLI` may point to the installed binary. | Sign in through the CLI on the Paseo daemon host. The plugin checks `lark-cli auth status --json` and reads as the connected user. |
| Email | Use the existing account and provider requirements. | The **Email** row opens existing mailbox management. Sending and mail modifications keep their existing authorization and review behavior. |

Run browser OAuth from the desktop on the same machine as the Paseo daemon. The OAuth listener binds only to IPv4 loopback on an available port. Run only read examples when checking documents.

### Connect Feishu Docs from a terminal

1. Use the same OS account that runs the Paseo daemon. If you use a non-default CLI configuration directory, set the same `LARKSUITE_CLI_CONFIG_DIR` and, if applicable, `LARKSUITE_CLI_DATA_DIR` in the daemon's launch environment.
2. If the CLI has no app configuration, run `lark-cli config init --new --brand feishu` and complete the CLI prompts.
3. Sign in with document read and search permissions, then check the CLI reports the user identity. Organization policy still controls access.

   ```sh
   lark-cli auth login --scope "docx:document:readonly wiki:node:read search:docs:read"
   lark-cli auth status
   ```

4. In **Connect apps**, select **Connect** or **Check again** for **Feishu Docs**. A connected account appears after Paseo can read the CLI login. The CLI manages its own credentials. **Disconnect** removes the connection from Paseo and leaves the terminal login available.

## Verify and submit the PR

Run type checks and the connector tests.

```sh
npm run typecheck
npm test
node --experimental-strip-types --test tests/connect.test.mjs tests/connect-providers.test.mjs tests/agent-scope.test.mjs
```

In an isolated Paseo Web instance, open **Settings → Plugins → Paseo Bots → Connect apps**. Check the app's initial, pending, successful, cancelled, and disconnected states. In a foreground Bot chat, try “Summarize the project plan in Example Docs and include the source link.” Complete authorization only through the card and use **Continue query**. Verify that a second Bot can use the same host connection and that an ordinary workspace chat has no `bot_connect` tool. Check an old chat after disconnect. A controlled OAuth/MCP service can verify the protocol when provider accounts are unavailable.

Include the registry, localized assets, provider code if needed, and the read-only test and example prompt. Document permissions and any account or host versions that still need real-world verification. See [Google Drive MCP setup](https://developers.google.com/workspace/drive/api/guides/configure-mcp-server), [Google's desktop Picker](https://developers.google.com/workspace/drive/picker/guides/desktop-mobile-picker), [Notion MCP](https://developers.notion.com/guides/mcp/overview), and the [official Feishu CLI](https://github.com/larksuite/cli).
