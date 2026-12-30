import { join } from "node:path";
import type { PaseoAgentHandle, PaseoAgentTimelineHandle } from "@getpaseo/client";
import type { z } from "zod";
import { SCHEDULE_RESULT_KIND, type scheduledResult } from "../shared/bots.ts";
import { missingTimelineItems } from "./timeline.ts";
import { readJson, writeJson } from "./json-file.ts";

type ReportTimeline = Pick<PaseoAgentTimelineHandle, "append" | "refetch">;

export type ScheduleReport = {
  id: string;
  agentId: string;
  at: string;
  data: z.infer<typeof scheduledResult>;
  eventTargetUnavailable?: true;
  undelivered?: true;
};

export function createScheduleReportStore(root: string) {
  const file = (botId: string) => join(root, "bots", botId, "schedule-reports.json");
  return {
    read: (botId: string) => readJson<ScheduleReport[]>(file(botId), []),
    write: (botId: string, reports: ScheduleReport[]) => writeJson(file(botId), reports),
  };
}

export async function appendScheduleReport(agent: PaseoAgentHandle, report: ScheduleReport) {
  const append = () => agent.timeline.append({
    type: "plugin", kind: SCHEDULE_RESULT_KIND, version: 1, id: report.id, data: report.data,
  });
  try {
    await append();
  } catch (error) {
    if (!(error instanceof Error) || !report.id.startsWith("schedule:") || report.agentId !== agent.id) throw error;
    const message = error.message.replace(/^Request failed: /, "");
    const unknown = "Unknown agent '" + agent.id + "'";
    if (message !== unknown && !message.startsWith(unknown + " requestType=agent.timeline.append.request")) throw error;
    const target = (await agent.refresh())?.agent;
    if (!target || target.archivedAt || typeof agent.commands !== "function") throw error;
    // On Paseo 0.21.1 listing commands loads a stored agent without interrupting a live turn.
    await agent.commands();
    const [missing] = await missingTimelineItems(agent.timeline, SCHEDULE_RESULT_KIND, [report]);
    if (missing) await append();
  }
}

export async function restoreScheduleTimeline(agent: PaseoAgentHandle, reports: ScheduleReport[]) {
  const missing = await missingTimelineItems(agent.timeline, SCHEDULE_RESULT_KIND, reports);
  for (const report of missing.sort((a, b) => a.at.localeCompare(b.at))) {
    await appendScheduleReport(agent, report);
  }
}

export async function readScheduleReportText(
  timeline: Pick<ReportTimeline, "refetch">,
  turnId?: string | null,
  { startedAt, endedAt, requireTurn }: { startedAt?: string; endedAt?: string; requireTurn?: boolean } = {},
) {
  if (!turnId && !startedAt) return "";
  const options = { limit: 1, wholeTurns: true, projection: "projected" } as const;
  let page = await timeline.refetch({ ...options, direction: "tail" });
  for (;;) {
    if (page.error) throw new Error(page.error);
    const entries = page.entries.filter((entry) =>
      (!turnId || entry.turnId === turnId) &&
      (!startedAt || entry.timestamp >= startedAt) &&
      (!endedAt || entry.timestamp <= endedAt));
    if (entries.length) {
      // The projected timeline merges message chunks, but has no assistant phase.
      // Tool updates are folded into the start row, so compare where each item ends.
      for (const { item } of entries.sort((a, b) => b.seqEnd - a.seqEnd)) {
        if (item.type === "assistant_message" && item.text.trim()) return item.text;
        if (item.type === "tool_call" || item.type === "reasoning" ||
            item.type === "todo" || item.type === "user_message") break;
      }
      return "";
    }
    if ((!turnId && !endedAt) || !page.hasOlder || !page.startCursor ||
        (startedAt && page.entries.every(({ timestamp }) => timestamp < startedAt))) {
      if (requireTurn) throw new Error("The event run turn is not visible in its projected timeline");
      return "";
    }
    page = await timeline.refetch({ ...options, direction: "before", cursor: page.startCursor });
    if (page.reset && !page.error) throw new Error("The run timeline changed while reading its result");
  }
}
