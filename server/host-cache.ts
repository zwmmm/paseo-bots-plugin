import { join } from "node:path";
import { teamPreview, type Bot, type TeamPreview } from "../shared/bots.ts";
import { createSerialQueue } from "./serial-queue.ts";
import { readJson, writeJson } from "./json-file.ts";

export type HostCacheEntry = { bots: Bot[]; teamPreviews?: TeamPreview[]; at: number };

export function createHostCache(root: string) {
  const file = join(root, "host-bots-cache.json");
  const serialized = createSerialQueue();
  const read = () => readJson<Record<string, HostCacheEntry>>(file, {});
  return {
    put: (hostId: string, bots: Bot[], teams?: TeamPreview[]) => serialized(async () => {
      const entries = await read();
      const preview = bots.map((bot) => ({ ...bot, role: "", running: false, waiting: false }));
      const previous = entries[hostId];
      const teamPreviews = teamPreview.array().safeParse(teams).data ?? previous?.teamPreviews;
      if (JSON.stringify(previous?.bots) === JSON.stringify(preview) &&
        JSON.stringify(previous?.teamPreviews) === JSON.stringify(teamPreviews)) return;
      entries[hostId] = { bots: preview, teamPreviews, at: Date.now() };
      await writeJson(file, entries, { indent: 2 });
    }),
    get: (hostId: string) => serialized(async () => (await read())[hostId]),
  };
}
