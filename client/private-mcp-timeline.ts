import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import { z } from "zod";

export const privateMcpAuthKind = "private-mcp-authentication";
export const privateMcpAuth = z.object({ botId: z.string().regex(/^(?:primary|[0-9a-f-]{36})$/), serverIds: z.array(z.uuid()).nonempty() });

const heading = "MCP servers need attention:";
const footer = "Run /mcp to fix.";
const authFailure = /^personal-assistants-(primary|[0-9a-f-]{36})-([0-9a-f-]{36}): failed: MCP server requires authentication$/;

export const privateMcpTimeline: PluginTimelineTransformerContribution<"notification"> = {
  id: privateMcpAuthKind,
  query: { itemType: "notification" },
  transform({ item, phase }) {
    if (phase !== "complete" || item.level !== "warning") return;
    const [title, ...lines] = item.message.split("\n");
    if (title !== heading || lines.pop() !== footer || !lines.length) return;
    const failures = lines.map((line) => authFailure.exec(line.trim()));
    const botId = failures[0]?.[1];
    if (!botId || failures.some((failure) => failure?.[1] !== botId)) return;
    const serverIds = [...new Set(failures.flatMap((failure) => failure ? [failure[2]] : []))];
    const parsed = privateMcpAuth.safeParse({ botId, serverIds });
    if (parsed.success) return { items: [{ type: "plugin", kind: privateMcpAuthKind, version: 1, data: parsed.data }] };
  },
};
