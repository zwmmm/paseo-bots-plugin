import { z } from "zod";
import { eventAgent } from "./agent-selection.ts";
import { mailTrigger } from "./mail.ts";
import { githubChoices, normalizeChoices } from "./github-events.ts";

const repository = z.string().trim().max(200).regex(/^[\w.-]+\/[\w.-]+$/).transform((value) => value.toLowerCase());
export const githubTrigger = z.object({
  source: z.literal("github"), repository,
  events: z.array(z.enum(githubChoices)).nonempty().optional(),
  event: z.enum(["pull_request", "issues"]).optional(),
}).refine(({ event, events }) => !!event !== !!events).transform(({ source, repository, events, event }) => ({
  source, repository, events: normalizeChoices(events ?? [event === "issues" ? "issues.opened" : "pull_request.opened"]),
}));

export const eventTrigger = z.discriminatedUnion("source", [
  mailTrigger,
  z.object({ source: z.literal("webhook"), event: z.literal("request") }),
  githubTrigger,
  z.object({ source: z.literal("paseo"), event: z.literal("turn_finished") }),
]);
export const eventTaskConfig = z.object({
  trigger: eventTrigger, prompt: z.string().trim().min(1).max(32_000), agent: eventAgent,
});
export const eventTask = eventTaskConfig.extend({
  id: z.uuid(), revision: z.number().int().positive(), enabled: z.boolean(),
  receivedAt: z.string().optional(),
  mailStatus: z.enum(["listening", "reconnecting", "reauthorize", "reset", "gap"]).optional(), blocked: z.enum(["BOT_PROFILE_UNAVAILABLE", "BOT_PROVIDER_UNAVAILABLE", "BOT_MODEL_UNAVAILABLE",
    "BOT_MODE_UNAVAILABLE", "BOT_THINKING_UNAVAILABLE"]).optional(),
});
const target = { id: z.uuid(), revision: z.number().int().positive() };
export const eventTaskMutations = [
  z.object({ action: z.literal("create_event_task"), task: eventTaskConfig }),
  z.object({ action: z.literal("update_event_task"), ...target, task: eventTaskConfig }),
  z.object({ action: z.literal("pause_event_task"), ...target }),
  z.object({ action: z.literal("resume_event_task"), ...target }),
  z.object({ action: z.literal("remove_event_task"), ...target }),
] as const;
export const eventTaskMutation = z.discriminatedUnion("action", eventTaskMutations);
export const eventTaskReview = z.object({
  kind: z.literal("event-task.change"), taskId: z.uuid(),
  action: z.enum(["create", "edit", "pause", "resume", "delete"]),
  before: eventTaskConfig.optional(), after: eventTaskConfig.optional(),
});
export const eventConnection = z.object({ url: z.string(), secret: z.string(), localOrigin: z.string() });
export const eventSources = [
  { source: "email", events: ["message_received"], requiredFields: [], setup: "prepare_mail_event" },
  { source: "webhook", events: ["request"], requiredFields: [] },
  { source: "github", events: githubChoices, requiredFields: ["repository", "events"],
    selection: "Pass a nonempty events array. issues and pull_request include all actions. Use issues.opened and pull_request.opened for creation only." },
  { source: "paseo", events: ["turn_finished"], requiredFields: [], scope: "current_bot_chat" },
] as const;

export type EventTask = z.infer<typeof eventTask>;
export type EventTaskConfig = z.infer<typeof eventTaskConfig>;
export type EventTaskMutation = z.infer<typeof eventTaskMutation>;
export type EventTaskReview = z.infer<typeof eventTaskReview>;
export type EventConnection = z.infer<typeof eventConnection>;
