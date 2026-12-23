import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const STARTER_ROW = "bot-starter";
export const starterRow = z.object({ owner: z.string(), draftId: z.string().optional() });
export const starterFields = z.object({ name: z.string().trim().default(""), content: z.string().trim() });
const command = starterFields.extend({ id: z.string().uuid().optional() });
export type Command = z.infer<typeof command>;
export type StarterConfig = { revision: number; items: Command[] };
export type StarterDraft = {
  id: string; owner: string; agentId: string; version: number; before?: Command; after: Command;
  status: "pending" | "applied" | "discarded";
};
export const starterTitle = (item: Command) => item.name || item.content;
export function problem(items: Command[]) {
  if (items.length > 3) return "starterFull";
  if (items.some(x => !x.content.trim())) return "starterRequired";
  if (new Set(items.map(x => x.content.trim())).size !== items.length) return "starterDuplicate";
  if (new Set(items.map(x => x.name.trim() || x.content.trim())).size !== items.length) return "starterNameTaken";
}
export function replaceStarter(items: Command[], item: Command, id?: string) {
  if (!id) return [...items, item];
  if (!items.some(x => x.id === id)) throw Error("starterStale");
  return items.map(x => x.id === id ? { ...item, id } : x);
}
export const staleDraft = (config: StarterConfig, draft: StarterDraft) => {
  const before = draft.before;
  if (!before) return false;
  const latest = config.items.find(x => x.id === before.id);
  return !latest || latest.content !== before.content || latest.name !== before.name;
};
export function retryStarter(config: StarterConfig, attempt: { revision: number; id: string }) {
  return attempt.revision === config.revision ? config.items.find(x => x.id === attempt.id) : undefined;
}
export type StarterEdit = { version: number; revision: number; item: Command };
export function reviewEditProblem(config: StarterConfig, draft: StarterDraft, edit: StarterEdit) {
  const id = draft.before?.id;
  if (id && !config.items.some(x => x.id === id)) return "starterDeleted";
  if (draft.status !== "pending" || draft.version !== edit.version || config.revision !== edit.revision) return "starterStale";
  return problem(replaceStarter(config.items, edit.item, id));
}
const scope = z.object({ owner: z.string().regex(/^(team|bot):[^:]+$/), hostId: z.string().optional() });
const chat = scope.extend({ agentId: z.string().min(1) });
const revision = z.number().int().nonnegative();
const review = chat.extend({ draftId: z.string().uuid() });
export type StarterResult = { owner?: string; content?: string; config?: StarterConfig; draft?: StarterDraft; started?: boolean; agentId?: string; error?: string };
export const starterRpc = defineRpc({
  name: "starters",
  input: z.discriminatedUnion("op", [
    z.object({ op: z.literal("workspace"), workspaceId: z.string().min(1), hostId: z.string().optional() }),
    scope.extend({ op: z.literal("prepare"), revision, id: z.string().uuid(),
      target: z.union([z.strictObject({ workspaceId: z.string().min(1) }), z.strictObject({ agentId: z.string().min(1) })]) }),
    scope.extend({ op: z.literal("get") }),
    scope.extend({ op: z.literal("save"), revision, items: z.array(command) }),
    chat.extend({ op: z.literal("intro") }),
    chat.extend({ op: z.literal("send"), revision, id: z.string().uuid() }),
    review.extend({ op: z.literal("open"), requestId: z.string().min(1).max(80) }),
    review.extend({ op: z.literal("review") }),
    review.extend({ op: z.literal("discard"), version: revision }),
    review.extend({ op: z.literal("confirm"), version: revision, revision }),
    review.extend({ op: z.literal("revise"), version: revision, revision, item: starterFields }),
  ]),
  output: z.custom<StarterResult>(x => !!x && typeof x === "object"),
});
