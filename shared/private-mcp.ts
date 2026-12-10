import { z } from "zod";

const text = z.string().trim().min(1).max(2048);
const connection = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("http"), url: text }),
  z.strictObject({ type: z.literal("stdio"), command: text, args: z.array(z.string().max(2048)).max(64) }),
]);
export const mcpServer = z.strictObject({
  name: z.string().trim().min(1).max(80), enabled: z.boolean(), connection,
});
export const mcpEntry = mcpServer.extend({ id: z.string(), version: z.number().int().positive() });
const key = { id: z.uuid(), version: z.number().int().positive() };
export const mcpChange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), server: mcpServer }),
  z.strictObject({ action: z.literal("edit"), ...key, patch: mcpServer.partial() }),
  z.strictObject({ action: z.literal("delete"), ...key }),
]);
const hostValue = z.string().max(8192);
const entryName = z.string().min(1).max(128);
const envInput = z.discriminatedUnion("source", [
  z.strictObject({ name: entryName, source: z.literal("value"), value: hostValue }),
  z.strictObject({ name: entryName, source: z.literal("secret"), value: hostValue.optional() }),
  z.strictObject({ name: entryName, source: z.literal("host"), variable: entryName }),
]);
const mcpAccessInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("http"), headers: z.array(z.strictObject({ name: entryName, value: hostValue.optional() })).max(32) }),
  z.strictObject({ type: z.literal("stdio"), env: z.array(envInput).max(32) }),
]);
const settingsServer = mcpServer.extend({ connection: z.union([connection, z.strictObject({
  type: z.literal("stdio"), commandLine: z.string().max(270_000).refine((value) => value.trim().length > 0),
})]) });
export const mcpSettingsChange = z.discriminatedUnion("action", [
  mcpChange.options[0].extend({ server: settingsServer, access: mcpAccessInput.optional() }),
  mcpChange.options[1].extend({ patch: settingsServer.partial(), access: mcpAccessInput.optional() }),
  mcpChange.options[2],
]);
export const mcpSettingsEntry = mcpEntry.extend({ access: z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("http"), headers: z.array(entryName) }),
  z.strictObject({ type: z.literal("stdio"), env: z.array(z.discriminatedUnion("source", [
    envInput.options[0], envInput.options[1].omit({ value: true }), envInput.options[2],
  ])) }),
]).optional() });
export const mcpToolInput = z.strictObject({
  change: z.union([z.strictObject({ action: z.literal("list") }), mcpChange]),
  replace: z.uuid().optional(),
});
export const mcpReview = z.object({
  kind: z.literal("mcp.change"), action: z.enum(["create", "edit", "delete"]), botName: z.string(),
  before: mcpEntry.optional(), after: mcpEntry.optional(),
});
export const mcpStatus = z.enum(["pending", "applied", "unsupported", "failed"]);

export type McpServer = z.infer<typeof mcpServer>;
export type McpEntry = z.infer<typeof mcpEntry>;
export type McpChange = z.infer<typeof mcpChange>;
export type McpSettingsChange = z.infer<typeof mcpSettingsChange>;
export type McpSettingsServer = z.infer<typeof settingsServer>;
export type McpResolvedChange = McpChange & { access?: McpAccessInput };
export type McpSettingsEntry = z.infer<typeof mcpSettingsEntry>;
export type McpAccessInput = z.infer<typeof mcpAccessInput>;
export type McpReview = z.infer<typeof mcpReview>;
export type McpStatus = z.infer<typeof mcpStatus>;
export type McpAccess =
  | { type: "http"; headers: { name: string; value: string }[] }
  | { type: "stdio";
      env: (Exclude<z.infer<typeof envInput>, { source: "secret" }> | { name: string; source: "secret"; value: string })[] };
export type StoredMcpEntry = McpEntry & { access?: McpAccess };
export type McpConfig = { revision: number; servers: StoredMcpEntry[] };

export function formatMcpCommand({ command, args }: Extract<McpServer["connection"], { type: "stdio" }>) {
  return [command, ...args].map((word) => /^[^\s"'\\]+$/u.test(word) ? word : `"${word.replace(/["\\]/g, "\\$&")}"`).join(" ");
}
