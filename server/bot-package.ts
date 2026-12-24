import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { avatarFile, avatarTint, parseAvatar } from "../shared/avatar.ts";
import { memory, profile, skill, type Profile } from "../shared/bots.ts";
import { eventTaskConfig } from "../shared/event-tasks.ts";
import { mailConnection, type MailConnection } from "../shared/mail.ts";
import { mcpServer, mcpSettingsChange, type McpConfig } from "../shared/private-mcp.ts";
import { problem, starterFields } from "../shared/starters.ts";
import { importBudget, readArchive } from "./bot-import.ts";
import { pack, packagePath, readPackage, writePackage } from "./bot-package-file.ts";
import type { EventTasks } from "./event-tasks.ts";
import type { createMemoryStore } from "./memory.ts";
import { prepareMcpChange } from "./private-mcp.ts";
import { createSkills, readLocalSkill } from "./skills.ts";
import type { createStarters } from "./starters.ts";
import type { Assistant, createStore } from "./store.ts";

const sections = ["bot", "skills", "mcp", "events", "memory"] as const;
const filePath = z.string().min(1).max(4096);
export const exportBotInput = z.strictObject({
  path: filePath.optional(),
  include: z.array(z.enum(sections)).min(1).max(sections.length).refine(unique).optional(),
});
export const importBotInput = z.strictObject({ path: filePath, name: profile.shape.name.optional(), replace: z.uuid().optional() });
export const packageErrors = [
  "BOT_PACKAGE_PATH", "BOT_PACKAGE_EXISTS", "BOT_PACKAGE_LIMIT", "BOT_PACKAGE_CHANGED",
  "BOT_PACKAGE_PASSWORD_REQUIRED", "BOT_PACKAGE_DECRYPT_FAILED",
];

const settings = profile.required({ role: true, portrait: true, color: true, memoryEnabled: true });
const server = mcpSettingsChange.options[0].omit({ action: true }).extend({ server: mcpServer });
const mailbox = mailConnection.pick({ id: true, address: true, provider: true });
const manifest = z.strictObject({
  format: z.literal("paseo-bot"), version: z.literal(1),
  bot: z.strictObject({
    profile: settings.strict(), avatar: avatarFile.extend({ tint: avatarTint.optional() }).optional(),
    starters: z.array(starterFields.strict()).max(3).refine(items => !problem(items)),
  }).optional(),
  skills: z.array(skill.pick({ id: true, enabled: true, source: true, revision: true, url: true }).strict()).max(200).optional(),
  mcp: z.array(server).max(256).optional(),
  events: z.array(eventTaskConfig.extend({ enabled: z.boolean() }).strict()).max(1000).optional(),
  memory: z.array(memory.strict().refine(({ uri, category }) =>
    /^mem:\/\/[a-z]+\/[a-z0-9-]+$/.test(uri) && uri.startsWith("mem://" + category + "/"))).optional(),
  mailboxes: z.array(mailbox.strict()).optional(),
});
type Package = z.infer<typeof manifest>;
type Stores = {
  root: string; store: ReturnType<typeof createStore>; events: EventTasks;
  memories: ReturnType<typeof createMemoryStore>; starters: ReturnType<typeof createStarters>;
  mailboxes(): Promise<MailConnection[]>;
};
type Copy = (prefix: string, target: string) => Promise<void>;

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

function summary(data: Package) {
  return { include: sections.filter(key => data[key] !== undefined), skills: data.skills?.length,
    mcp: data.mcp?.length, events: data.events?.length, memory: data.memory?.length,
    sourceEnabledMcp: data.mcp?.filter(item => item.server.enabled).length,
    sourceEnabledEvents: data.events?.filter(item => item.enabled).length };
}

function mailboxIds(data: Package) {
  const ids = new Set<string>();
  const sender = data.bot?.profile.defaultMailboxId;
  if (sender) ids.add(sender);
  for (const { trigger } of data.events ?? []) {
    if (trigger.source !== "email") continue;
    ids.add(trigger.connectionId);
    if (trigger.forward) ids.add(trigger.forward.connectionId);
  }
  return ids;
}

async function remapMail(data: Package, stores: Stores) {
  const ids = mailboxIds(data);
  if (!ids.size) return 0;
  const local = await stores.mailboxes();
  const links = new Map<string, MailConnection>();
  for (const { id, address, provider } of data.mailboxes ?? []) {
    const matches = local.filter(item => item.address === address && item.provider === provider);
    if (matches.length === 1 && ids.has(id)) links.set(id, matches[0]);
  }
  const profile = data.bot?.profile;
  let missing = ids.size - links.size;
  if (profile?.defaultMailboxId) {
    const sender = links.get(profile.defaultMailboxId);
    if (sender && !sender.send) missing++;
    profile.defaultMailboxId = sender?.send ? sender.id : null;
  }
  const mapped = new Map([...ids].map(id => [id, links.get(id)?.id ?? randomUUID()]));
  for (const { trigger } of data.events ?? []) {
    if (trigger.source !== "email") continue;
    trigger.connectionId = mapped.get(trigger.connectionId)!;
    const forward = trigger.forward;
    if (forward) forward.connectionId = mapped.get(forward.connectionId)!;
  }
  return missing;
}

function privateConfig(data: Package, encrypted: boolean) {
  let config: McpConfig = { revision: 0, servers: [] };
  for (const { server, access } of data.mcp ?? []) {
    if (!encrypted && (access?.type === "http" && access.headers.length ||
        access?.type === "stdio" && access.env.some(item => item.source === "secret"))) {
      throw new Error("BOT_PACKAGE_PASSWORD_REQUIRED");
    }
    config = prepareMcpChange(config, { action: "create", server: { ...server, enabled: false }, access }, randomUUID()).config;
  }
  return config.servers.length ? config : undefined;
}

async function inspect<T>(zip: Buffer, encrypted: boolean, signal: AbortSignal,
  use: (data: Package, skills: { id: string; description: string; body: string }[], config: McpConfig | undefined, copy: Copy) => Promise<T>,
) {
  try {
    return await readArchive(zip, signal, importBudget(), async (paths, text, copy) => {
      const data = manifest.parse(JSON.parse(await text("manifest.json") ?? ""));
      const ids = new Set(data.skills?.map(s => s.id));
      if (!sections.some(key => data[key] !== undefined) || ids.size !== (data.skills?.length ?? 0) ||
          !unique(data.memory?.map(m => m.id) ?? []) || !unique(data.memory?.map(m => m.uri) ?? [])) throw new Error();
      if (data.bot?.avatar) parseAvatar(data.bot.avatar.json);
      for (const { path } of paths.values()) {
        if (path === "manifest.json" || path === "skills") continue;
        const [root, id, ...parts] = path.split("/");
        if (root !== "skills" || !ids.has(id) || parts.some(part => part.toLowerCase() === ".git")) throw new Error();
      }
      const skills = [];
      for (const { id } of data.skills ?? []) {
        const item = readLocalSkill(await text("skills/" + id + "/SKILL.md") ?? "", id);
        if (!item) throw new Error();
        skills.push({ id, description: item.description.slice(0, 1024) || id, body: item.body.slice(0, 32_000) || id });
      }
      const config = privateConfig(data, encrypted);
      return await use(data, skills, config, copy);
    });
  } catch (error) {
    if (error instanceof Error && [...packageErrors, "BOT_IMPORT_SAVE_FAILED", "AVATAR_INVALID"].includes(error.message)) throw error;
    throw new Error("BOT_IMPORT_INVALID_PACKAGE", { cause: error });
  }
}

export function createBotPackages(stores: Stores) {
  const { root, store, memories, events, starters } = stores;
  async function restore(path: string, digest: string, profile: Profile) {
    const signal = new AbortController().signal;
    const { zip, encrypted } = await readPackage(path, signal, digest);
    return inspect(zip, encrypted, signal, async (data, _, privateMcp, copy) => {
      await remapMail(data, stores);
      const avatar = data.bot?.avatar;
      let owner: string | undefined;
      try {
        return await store.create({ ...profile, defaultMailboxId: data.bot?.profile.defaultMailboxId }, {
          privateMcp, avatar: avatar && { expected: null, file: avatar, tint: avatar.tint },
          async prepare(workspace, id) {
            owner = id;
            const writer = createSkills(workspace);
            for (const item of data.skills ?? []) {
              await writer.installPackaged(item, target => copy("skills/" + item.id + "/", target));
            }
            if (data.memory?.length) await memories.importEntries(id, data.memory);
            if (data.bot?.starters.length) await starters.save("bot:" + id, 0, data.bot.starters);
            if (data.events?.length) await events.importPaused(id, data.events);
          },
        });
      } catch (error) {
        if (owner) await Promise.all([events.removeBot(owner), starters.remove("bot:" + owner)]);
        throw new Error("BOT_IMPORT_SAVE_FAILED", { cause: error });
      }
    });
  }

  return {
    async export(bot: Assistant, input: z.infer<typeof exportBotInput>, signal = new AbortController().signal) {
      const workspace = store.workspace(bot.id);
      const include = input.include ?? sections;
      const name = include.includes("bot") ? bot.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-") : "Bot";
      const path = await packagePath(root, workspace, input.path ?? name + "-" + randomUUID().slice(0, 8) + ".bot");
      const data: Package = { format: "paseo-bot", version: 1 };
      if (include.includes("bot")) {
        const { avatar } = bot;
        data.bot = { profile: settings.parse(bot),
          avatar: avatar && { name: avatar.name, json: await store.readAvatar(bot.id, avatar.revision, true), tint: avatar.tint },
          starters: (await starters.get("bot:" + bot.id)).items.map(({ name, content }) => ({ name, content })) };
      }
      const skills = include.includes("skills") ? await createSkills(workspace).packageSkills() : undefined;
      if (skills) data.skills = skills.map(({ info }) => info);
      if (include.includes("mcp")) data.mcp = (await store.readMcp(bot.id)).servers.map(({ name, enabled, connection, access }) =>
        ({ server: { name, enabled, connection }, access }));
      if (include.includes("events")) data.events = (await events.list(bot.id)).map(({ trigger, prompt, agent, enabled }) =>
        ({ trigger, prompt, agent, enabled }));
      if (include.includes("memory")) data.memory = await memories.listEntries(bot.id, { includeArchived: true });
      const ids = mailboxIds(data);
      if (ids.size) data.mailboxes = (await stores.mailboxes()).filter(item => ids.has(item.id)).map(item => mailbox.parse(item));
      const password = process.env.PASEO_BOT_TRANSFER_PASSWORD;
      const zip = await pack(data, skills ?? [], signal);
      await inspect(zip, !!password, signal, async () => {});
      return { ...await writePackage(path, zip, password, signal), ...summary(data) };
    },
    async prepare(bot: Assistant, input: z.infer<typeof importBotInput>, signal = new AbortController().signal) {
      const path = await packagePath(root, store.workspace(bot.id), input.path);
      const { zip, digest, encrypted } = await readPackage(path, signal);
      return inspect(zip, encrypted, signal, async (data, skills) => {
        const missingMailboxes = await remapMail(data, stores);
        const name = input.name ?? data.bot?.profile.name ?? basename(path).slice(0, -4).trim().slice(0, 80);
        const creation = { kind: "bot.create" as const, profile: { ...data.bot?.profile, name: name || "Imported Bot" },
          replace: input.replace, skills, restore: (profile: Profile) => restore(path, digest, profile) };
        return { creation, summary: { ...summary(data), encrypted, missingMailboxes } };
      });
    },
  };
}
