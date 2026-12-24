import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { botAgentConfig, teamPreview, type Bot } from "./bots.ts";

export const TEAM = "personal-assistants.team";
export const MIN_TEAM_MEMBERS = 2;
export const TEAM_ROW = "team-row";
export const profileSchema = teamPreview.pick({ name: true, members: true }).extend({
  instructions: z.string().max(16000),
  agentConfig: botAgentConfig.nullable().optional(),
});
export type TeamProfile = z.infer<typeof profileSchema>;
export type Face = Pick<Bot, "id" | "name" | "color" | "portrait">;
export type Team = TeamProfile & {
  id: string;
  version: number;
  archivedAt?: string;
  memoryEnabled?: boolean;
  agentId?: string;
  firstTask?: string;
  workspace?: string;
};
export type Draft = TeamProfile & {
  id: string;
  version: number;
  agentId: string;
  botId: string;
  firstTask?: string;
  status: "pending" | "later" | "discarded" | "created";
  teamId?: string;
  missing: string[];
  changes: string[];
  published?: boolean;
};
export type Post = {
  id: string;
  seq: number;
  turn: string;
  agentId: string;
  author: Face;
  at: number;
  action: string;
  taskId: string;
  role: string;
  text: string;
  target?: Face;
  reference?: string;
  sent?: boolean;
};
export type Task = {
  id: string;
  batch: number;
  task: string;
  role?: string;
  owner: string;
  state: "working" | "complete" | "stopped" | "failed" | "limit" | "decision" | "lost" | "uncertain";
  reason?: string;
  requests: number[];
  pair?: string;
  count: number;
  revision: number;
};
export type Progress = {
  main: string;
  team: string;
  tasks: Task[];
  children: Record<string, string>;
  bubbles?: { id: string; taskId: string; member: string; at: number; postId?: string; inactive: boolean }[];
  approvals: Record<string, Record<string, string>>;
  latest?: string;
  unread?: string;
  running: boolean;
  uncertain?: boolean;
};
export type TeamResult = {
  teams?: Team[];
  sessions?: Progress[];
  draft?: Draft;
  team?: Team;
  main?: string;
  post?: Post;
  quote?: Post;
  error?: string;
};
export function validateTeam(profile: TeamProfile, bots: Pick<Bot, "id" | "archivedAt">[]) {
  const { members } = profile;
  const name = profile.name.trim(),
    instructions = profile.instructions.trim();
  if (!name) throw Error("teamNameRequired");
  if (members.length < MIN_TEAM_MEMBERS || new Set(members).size !== members.length) throw Error("teamMembersRequired");
  if (members.some((id) => !bots.some((b) => b.id === id && !b.archivedAt))) throw Error("teamInvalid");
  if (!instructions) throw Error("teamInstructionsRequired");
  return { name, members, instructions, ...(profile.agentConfig !== undefined && { agentConfig: profile.agentConfig }) };
}
export const teamRow = z.object({ kind: z.enum(["intro", "post", "draft", "member", "progress"]), id: z.string() });
export const teamInput = z.object({
  hostId: z.string().min(1).optional(),
  op: z.enum([
    "list",
    "save",
    "open",
    "archive",
    "restore",
    "draft",
    "update",
    "confirm",
    "later",
    "discard",
    "read",
    "row",
    "child",
    "stop",
    "retry",
    "rebuild",
    "prefill",
    "recheck",
  ]),
  id: z.string().optional(),
  main: z.string().optional(),
  version: z.number().optional(),
  profile: profileSchema.optional(),
  target: z.string().optional(),
  confirmed: z.boolean().optional(),
});
export function isTeamSidebarRequest({ op, id }: z.infer<typeof teamInput>) {
  return op === "list" || (!!id && ["open", "save", "archive", "restore"].includes(op));
}
export const teamRpc = defineRpc({
  name: "teams",
  input: teamInput,
  output: z.custom<TeamResult>((x) => !!x && typeof x === "object"),
});
