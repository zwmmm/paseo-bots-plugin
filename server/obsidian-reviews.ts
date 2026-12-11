import { join } from "node:path";
import { z } from "zod";
import { obsidianReviewState, obsidianWrite, type ObsidianReviewState, type ObsidianWrite } from "../shared/obsidian.ts";
import { readJson, writeJson } from "./json-file.ts";
import { createKeyedSerialQueue } from "./serial-queue.ts";

const savedReview = z.object({
  agentId: z.string(), revision: z.uuid(), change: obsidianWrite,
  state: z.union([obsidianReviewState, z.literal("applying")]),
});

export function createObsidianReviews(root: Promise<string>) {
  const queue = createKeyedSerialQueue<string>();
  const file = async (id: string) => join(await root, "connect", "obsidian-reviews", z.uuid().parse(id) + ".json");

  return {
    async stage(id: string, agentId: string, revision: string, change: ObsidianWrite) {
      await writeJson(await file(id), { agentId, revision, change, state: "pending" }, { flush: true });
    },
    resolve(id: string, agentId: string, action: "status" | "confirm" | "cancel",
      write: (revision: string, change: ObsidianWrite) => Promise<ObsidianReviewState>) {
      return queue(id)(async () => {
        const path = await file(id);
        const saved = savedReview.nullable().parse(await readJson(path, null));
        if (!saved || saved.agentId !== agentId) return undefined;
        if (saved.state !== "pending" || action === "status") return saved.state === "applying" ? "unknown" : saved.state;
        if (action === "cancel") {
          await writeJson(path, { ...saved, state: "cancelled" }, { flush: true });
          return "cancelled";
        }
        await writeJson(path, { ...saved, state: "applying" }, { flush: true });
        const state = await write(saved.revision, saved.change).catch(() => "unknown" as const);
        await writeJson(path, { ...saved, state }, { flush: true });
        return state;
      });
    },
  };
}
