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

The [remote MCP provider](../server/connect-mcp.ts) uses Streamable HTTP and discovers the upstream input schemas. When a registry entry declares `readTools`, the [connection service](../server/connect.ts) filters discovery and dispatch through that list. Notion uses all tools advertised by its MCP server. The remote provider validates arguments against the current tool schema and preserves source links in results.

## Implement a provider when the protocol differs

Use the [provider contract](../server/connect-provider.ts). The [Feishu CLI adapter](../server/connect-lark.ts) illustrates an alternative authorization and transport.

- `inspect` reports host prerequisites. Keep it safe to call while rendering status.
- `authorize` supplies a verified OAuth URL through `onUrl` and passes the resulting server-side credential to `commit`. Honor the abort signal and clean up abandoned OAuth state. For an existing CLI login, `readSession` checks the host's active CLI identity and returns the account metadata for the connection.
- `tools` returns read tool metadata. `read` validates its arguments and performs the bounded read. Use a fixed CLI executable and argument array and verify that the CLI is still using the connected identity.
- Add `refresh` or `dispose` if the provider needs them. Emit only safe connection states and explicitly approved provider messages. Keep tokens, device codes, secrets, and unfiltered diagnostics server-side. Reuse [the HTTP proxy dispatcher](../server/http-proxy.ts) and honor the launching environment's proxy exclusions.

The host store isolates connection records by app. Disconnect invalidates the authorization revision and aborts active calls. The chat tool is scoped to verified foreground Bot sessions. The app contract exposes tool discovery and invocation.

## Host setup

| App | Requirement | Authorization |
| --- | --- | --- |
| Obsidian | Desktop Obsidian 1.15.1+ and Local REST API 5.6.0+ on the Paseo daemon host. Enable HTTP on the default loopback address and port. | Enter the API key in the connection card or settings. Confirm each note write in the original Bot chat. |
| Notion | Desktop browser on the Paseo host | Official MCP OAuth discovery, Dynamic Client Registration, and PKCE. Notion supplies the available tools and enforces workspace permissions. |
| Feishu Docs | Install official `lark-cli` 1.0.101 or a compatible 1.x release on the host PATH. An absolute `PASEO_CONNECT_LARK_CLI` may point to the installed binary. | Configure the CLI on the Paseo daemon host. The plugin checks `lark-cli auth status --json` and uses its active user or app identity. Feishu evaluates permissions for each command. |
| Apple apps | Paseo daemon on macOS with Node.js 20 or later. The plugin includes `mcp-icloud` 2.1.4. | Select **Connect** to check the local MCP server. macOS manages Automation access per app. |
| Email | Use the existing account and provider requirements. | The **Email** row opens existing mailbox management. Sending and mail modifications keep their existing authorization and review behavior. |

Run browser OAuth from the desktop on the same machine as the Paseo daemon. The OAuth listener binds only to IPv4 loopback on an available port. Use a demo vault to verify Obsidian writes.

### Connect Obsidian

1. Open the desired vault on the machine running the Paseo daemon. Install [Local REST API](https://community.obsidian.md/plugins/obsidian-local-rest-api), enable its HTTP server bound to loopback on port 27123, and copy the API key. Keep Obsidian open while using the connector.
2. Include `127.0.0.1` in the daemon's applicable proxy exclusion environment if it uses a proxy. The connector declines requests that would send the key through a proxy.
3. In a foreground Bot chat or in **Connect apps → Obsidian**, enter the key in the form. The key is saved on the host and can be changed or removed from settings.
4. In a demo vault, ask for a search and a read, then ask the Bot to create a Markdown note and confirm it from the card. Confirm an append and a replacement, and cancel a separate draft. Verify a stale version fails once the note has changed and a create fails if the path already exists. Disconnect or change the key and verify an older review cannot write. Do not rerun a write whose response was lost before checking the note.

The adapter uses the plugin's REST interface for status and search, and the built-in MCP tools for exact-path note reads and [conditional writes](https://github.com/coddingtonbear/obsidian-local-rest-api#conditional-writes). Preconditions protect API writes and edits detected before the check. The Obsidian editor and sync clients do not share the API's write lock.

### Connect Feishu Docs from a terminal

1. Use the same OS account that runs the Paseo daemon. If you use a non-default CLI configuration directory, set the same `LARKSUITE_CLI_CONFIG_DIR` and, if applicable, `LARKSUITE_CLI_DATA_DIR` in the daemon's launch environment.
2. If the CLI has no app configuration, run `lark-cli config init --new --brand feishu` and complete the CLI prompts.
3. Run `lark-cli auth status`. The CLI can use an app identity or a user identity. If you want to act as a user, sign in through the CLI with the scopes needed for your work. The following example requests document read and search scopes.

   ```sh
   lark-cli auth login --scope "docx:document:readonly wiki:node:read search:docs:read"
   lark-cli auth status
   ```

4. In **Connect apps**, select **Connect** or **Check again** for **Feishu Docs**. Select **Details** to see the active identity. Paseo displays the CLI name when available, or the identity type. The CLI manages its own credentials. **Disconnect** removes the connection from Paseo and leaves the terminal login available.

If Feishu reports that data security policy blocks the requested scope, ask your Feishu organization administrator to review the policy and the CLI app's document permissions. Give them the Feishu error from the terminal or **Connect apps**, depending on where the request failed. If the organization policy permits the app and Feishu still refuses the scope, contact Feishu support with the error and any request ID shown by the CLI.

### Connect Apple apps

Select **Connect** beside **Apple apps** on the Mac that runs the Paseo daemon. The [Apple apps provider](../server/connect-apple.ts) starts [mcp-icloud](https://github.com/MrGo2/icloud-mcp) in local mode over standard input and output. The connection record contains no Apple credentials. On the first read from an app, macOS can ask whether the Paseo host may control it. Manage that access under **System Settings → Privacy & Security → Automation**. Reading Messages additionally requires `imsg` on the host and macOS Full Disk Access.

The registry lists read tools for Calendar, Mail, Contacts, Reminders, Notes, Messages, and Safari. Tool results may go to the Bot's model provider. **Disconnect** removes the Paseo connection. System Settings manages the separate macOS grants.

## Verify and submit the PR

Run type checks and the connector tests.

```sh
npm run typecheck
npm test
node --experimental-strip-types --test tests/connect.test.mjs tests/connect-providers.test.mjs tests/agent-scope.test.mjs
```

In an isolated Paseo Web instance, open **Settings → Plugins → Paseo Bots → Connect apps**. Check the app's initial, pending, successful, cancelled, and disconnected states. In a foreground Bot chat, try “Summarize the project plan in Example Docs and include the source link.” Complete authorization only through the card and use **Continue query** or **Continue request**, as shown on the card. Verify that a second Bot can use the same host connection and that an ordinary workspace chat has no `bot_connect` tool. Check an old chat after disconnect. A controlled OAuth/MCP service can verify the protocol when provider accounts are unavailable.

Include the registry, localized assets, provider code if needed, and the read-only test and example prompt. Document permissions and any account or host versions that still need real-world verification. See [Notion MCP](https://developers.notion.com/guides/mcp/overview), and the [official Feishu CLI](https://github.com/larksuite/cli).
