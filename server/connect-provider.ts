import { z } from "zod";
import type { ConnectDefinition, ConnectLocale } from "../shared/connect.ts";

const oauthCredential = z.object({
  kind: z.literal("oauth"), account: z.string(), clientId: z.string(),
  tokenEndpoint: z.url().optional(), accessToken: z.string(), refreshToken: z.string().optional(),
  identity: z.object({ workspace: z.string(), user: z.string() }).optional(),
  expiresAt: z.number().optional(), files: z.array(z.string()).optional(),
});
const larkCredential = z.object({ kind: z.literal("lark"), account: z.string(), directory: z.uuid() });
export const connectCredential = z.discriminatedUnion("kind", [oauthCredential, larkCredential]);
export type ConnectCredential = z.infer<typeof connectCredential>;

export const discoveredTool = z.object({
  name: z.string(), description: z.string().optional(), inputSchema: z.record(z.string(), z.unknown()),
});
export type DiscoveredTool = z.infer<typeof discoveredTool>;
export type ConnectArgs = Record<string, unknown>;
export type ProviderContext = { signal: AbortSignal; root: string };
export type AuthorizationContext = ProviderContext & {
  locale: ConnectLocale; pick: boolean;
  onUrl(url: string): void;
  commit(credential: ConnectCredential): Promise<void>;
};
export interface ConnectProvider {
  inspect(app: ConnectDefinition, context: ProviderContext): Promise<"ready" | "install_required" | "setup_required">;
  authorize(app: ConnectDefinition, context: AuthorizationContext): Promise<void>;
  tools(app: ConnectDefinition, credential: ConnectCredential, context: ProviderContext): Promise<DiscoveredTool[]>;
  read(app: ConnectDefinition, credential: ConnectCredential, name: string, args: ConnectArgs, context: ProviderContext): Promise<unknown>;
  refresh?(app: ConnectDefinition, credential: ConnectCredential, context: ProviderContext): Promise<ConnectCredential>;
  dispose?(credential: ConnectCredential, context: ProviderContext): Promise<void>;
}

export class ConnectError extends Error {
  readonly state: "cancelled" | "failed" | "permission" | "proxy_failed" | "reauthorize";
  constructor(state: "cancelled" | "failed" | "permission" | "proxy_failed" | "reauthorize") {
    super(state);
    this.state = state;
  }
}
