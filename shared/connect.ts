import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const feishuReadScope = "docx:document:readonly wiki:node:read search:docs:read";

export const connectApps = {
  "google-drive": {
    provider: "remote-mcp", name: "Google Drive", icon: "google-drive", description: "connectDriveDescription",
    endpoint: "https://drivemcp.googleapis.com/mcp/v1self",
    oauth: { kind: "google" },
    readTools: ["read_file_content"],
  },
  notion: {
    provider: "remote-mcp", name: "Notion", icon: "notion", description: "connectNotionDescription",
    endpoint: "https://mcp.notion.com/mcp",
    oauth: { kind: "discovery", origins: ["https://mcp.notion.com"], scopes: ["default"] },
    identityTool: "notion-get-self",
    readTools: ["notion-search", "notion-fetch"],
  },
  "feishu-docs": {
    provider: "lark-cli", name: "Feishu Docs", icon: "feishu-docs", description: "connectFeishuDescription",
    installUrl: "https://github.com/larksuite/cli/blob/main/README.zh.md#安装与快速开始",
    readTools: ["search_feishu_documents", "read_feishu_document"],
  },
} as const satisfies Record<string, {
  name: string; icon: string; description: string; readTools: readonly string[];
} & ({ provider: "remote-mcp"; endpoint: string; identityTool?: string; oauth: { kind: "google" } | { kind: "discovery"; origins: readonly string[]; scopes: readonly string[] } } |
  { provider: "lark-cli"; installUrl: string })>;

export const connectAppIds = Object.keys(connectApps).filter((id): id is keyof typeof connectApps => Object.hasOwn(connectApps, id));
export const connectApp = z.enum(connectAppIds);
export type ConnectApp = z.infer<typeof connectApp>;
export type ConnectDefinition = (typeof connectApps)[ConnectApp];
export const connectLocale = z.enum(["en", "zh"]);
export type ConnectLocale = z.infer<typeof connectLocale>;

const waiting = z.object({ kind: z.literal("waiting"), url: z.url(), saved: z.boolean().optional() });
const errors = ["reauthorize", "cancelled", "failed", "permission", "proxy_failed"] as const;
const connectAttempt = z.discriminatedUnion("kind", [
  waiting, z.object({ kind: z.enum(["starting", ...errors]) }),
]);
export type ConnectAttempt = z.infer<typeof connectAttempt>;
export const connectState = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["connect", "install_required", "setup_required", "starting", ...errors]), saved: z.boolean().optional() }),
  waiting,
  z.object({ kind: z.literal("connected"), account: z.string(), revision: z.uuid(),
    files: z.array(z.string()).optional(), picker: connectAttempt.optional() }),
]);
export type ConnectState = z.infer<typeof connectState>;
export const connectCardKind = "bot-connect-app";
export const connectCard = z.object({ id: z.uuid(), app: connectApp, fileId: z.string().optional(), previousRevision: z.uuid().optional(), permission: z.literal(true).optional() });
export const connectReference = connectCard.pick({ id: true, app: true }).extend({ agentId: z.string().min(1) });

export const connectRpc = defineRpc({
  name: "connect-apps",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }),
    z.object({ action: z.enum(["status", "cancel", "disconnect", "recheck"]), app: connectApp }),
    z.object({ action: z.literal("begin"), app: connectApp, locale: connectLocale, pick: z.boolean().optional() }),
    z.object({ action: z.literal("continue"), card: connectReference, revision: z.uuid(), locale: connectLocale }),
  ]),
  output: z.object({
    states: z.partialRecord(connectApp, connectState).optional(), state: connectState.optional(),
    resumed: z.boolean().optional(), error: z.enum(["CONNECT_UNAVAILABLE", "CONNECT_BUSY"]).optional(),
  }),
});
