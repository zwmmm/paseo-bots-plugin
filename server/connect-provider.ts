import { z } from "zod";
import type { ConnectDefinition, ConnectLocale, feishuScopePolicyMessage } from "../shared/connect.ts";
import { obsidianKey } from "../shared/obsidian.ts";

const oauthCredential = z.object({
  kind: z.literal("oauth"), account: z.string(), clientId: z.string(),
  tokenEndpoint: z.url().optional(), accessToken: z.string(), refreshToken: z.string().optional(),
  identity: z.object({ workspace: z.string(), user: z.string() }).optional(),
  expiresAt: z.number().optional(),
});
const larkCredential = z.object({ kind: z.literal("lark"), account: z.string(), userId: z.string().min(1).optional(),
  identity: z.enum(["user", "bot"]).default("user") });
const appleCredential = z.object({ kind: z.literal("apple-apps"), account: z.string() });
const obsidianCredential = z.object({ kind: z.literal("obsidian"), account: z.string(), key: obsidianKey });
export const connectCredential = z.discriminatedUnion("kind", [oauthCredential, larkCredential, appleCredential, obsidianCredential]);
export type ConnectCredential = z.infer<typeof connectCredential>;

export const discoveredTool = z.object({
  name: z.string(), description: z.string().optional(), inputSchema: z.record(z.string(), z.unknown()),
});
export type DiscoveredTool = z.infer<typeof discoveredTool>;
export type ConnectArgs = Record<string, unknown>;
export type ProviderContext = { signal: AbortSignal; root: string };
export type AuthorizationContext = ProviderContext & {
  locale: ConnectLocale;
  onUrl(url: string): void;
  commit(credential: ConnectCredential): Promise<void>;
};
export type ConnectProvider = {
  inspect(app: ConnectDefinition, context: ProviderContext): Promise<"ready" | "install_required" | "platform_unsupported">;
  tools(app: ConnectDefinition, credential: ConnectCredential, context: ProviderContext): Promise<DiscoveredTool[]>;
  read(app: ConnectDefinition, credential: ConnectCredential, name: string, args: ConnectArgs, context: ProviderContext): Promise<unknown>;
  refresh?(app: ConnectDefinition, credential: ConnectCredential, context: ProviderContext): Promise<ConnectCredential>;
  dispose?(credential: ConnectCredential, context: ProviderContext): Promise<void>;
} & ({
  authorize(app: ConnectDefinition, context: AuthorizationContext): Promise<void>;
  readSession?: never;
  connectKey?: never;
} | {
  authorize?: never;
  connectKey?: never;
  readSession(context: ProviderContext): Promise<z.infer<typeof larkCredential> | "install_required">;
} | {
  authorize?: never;
  readSession?: never;
  connectKey(key: string, signal: AbortSignal): Promise<z.infer<typeof obsidianCredential>>;
});

export class ConnectError extends Error {
  readonly state: "cancelled" | "failed" | "permission" | "proxy_failed" | "reauthorize";
  readonly providerMessage?: typeof feishuScopePolicyMessage;
  constructor(state: "cancelled" | "failed" | "permission" | "proxy_failed" | "reauthorize",
    providerMessage?: typeof feishuScopePolicyMessage) {
    super(state);
    this.state = state;
    this.providerMessage = providerMessage;
  }
}
