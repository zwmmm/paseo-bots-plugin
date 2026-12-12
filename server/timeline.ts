import type { PaseoAgentTimelineHandle } from "@getpaseo/client";

export async function missingTimelineItems<T extends { id: string }>(
  timeline: Pick<PaseoAgentTimelineHandle, "refetch">, kind: string, rows: T[],
  matches?: (saved: T, data: unknown) => boolean,
) {
  const missing = new Map(rows.map((row) => [row.id, row]));
  if (!missing.size) return [];
  let page = await timeline.refetch({ direction: "tail", projection: "canonical" });
  for (;;) {
    if (page.error) throw new Error(page.error);
    for (const { item } of page.entries) {
      if (item.type !== "plugin" || item.kind !== kind) continue;
      const saved = missing.get(item.id);
      if (saved && (!matches || matches(saved, item.data))) missing.delete(item.id);
    }
    if (!missing.size || !page.hasOlder || !page.startCursor) break;
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, projection: "canonical" });
  }
  return [...missing.values()];
}
