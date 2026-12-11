import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { connectApp, connectAppIds, connectApps, type ConnectApp, type ConnectAttempt, type ConnectLocale, type ConnectState } from "../shared/connect.ts";
import { readJson, writeJson } from "./json-file.ts";
import { createKeyedSerialQueue } from "./serial-queue.ts";
import { ConnectError, connectCredential, type ConnectArgs, type ConnectProvider } from "./connect-provider.ts";

const connection = z.object({ revision: z.uuid(), credential: connectCredential });
type Connection = z.infer<typeof connection>;
type Attempt = { controller: AbortController; state: ConnectAttempt; keepConnection: boolean };

export function createConnect(root: string, lifetime: AbortSignal, providers: Record<(typeof connectApps)[ConnectApp]["provider"], ConnectProvider>) {
  const directory = join(root, "connect");
  const queue = createKeyedSerialQueue<ConnectApp>();
  const attempts = new Map<ConnectApp, Attempt>();
  const feedback = new Map<ConnectApp, Exclude<ConnectState, { kind: "connected" }>>();
  const pickerFeedback = new Map<ConnectApp, ConnectAttempt>();
  const leases = new Map<ConnectApp, AbortController>();
  function resolve(id: ConnectApp) {
    const app = connectApps[connectApp.parse(id)];
    return { app, provider: providers[app.provider], file: join(directory, id + ".json") };
  }
  async function saved(file: string) {
    return connection.nullable().parse(await readJson(file, null));
  }
  function publicState(record: Connection, picker?: ConnectAttempt): ConnectState {
    const { account } = record.credential;
    return { kind: "connected", revision: record.revision, account,
      ...(record.credential.kind === "oauth" && { files: record.credential.files }), ...(picker && { picker }) };
  }
  async function state(id: ConnectApp): Promise<ConnectState> {
    const { file } = resolve(id);
    const pending = attempts.get(id);
    const record = await saved(file);
    const stored = record ? { saved: true } : {};
    if (pending && !pending.keepConnection) return { ...pending.state, ...stored };
    const last = feedback.get(id);
    if (last) return { ...last, ...stored };
    if (!record) return { kind: "connect" };
    if (record.credential.kind === "lark" && !record.credential.userId) return { kind: "reauthorize", saved: true };
    if (record.credential.kind === "oauth" && record.credential.expiresAt !== undefined &&
        record.credential.expiresAt <= Date.now() && !record.credential.refreshToken) return { kind: "reauthorize", saved: true };
    return publicState(record, pending?.state ?? pickerFeedback.get(id));
  }
  async function checkPrerequisites(id: ConnectApp) {
    const { app, provider } = resolve(id);
    const result = await provider.inspect(app, { root: directory, signal: lifetime });
    if (result !== "ready") {
      feedback.set(id, { kind: result });
      return false;
    }
    const last = feedback.get(id)?.kind;
    if (last === "install_required" || last === "setup_required") feedback.delete(id);
    return true;
  }
  function invalidateLease(id: ConnectApp) {
    leases.get(id)?.abort();
    leases.delete(id);
  }
  function cancel(id: ConnectApp) {
    return queue(id)(async () => {
      const pending = attempts.get(id);
      if (pending) {
        attempts.delete(id);
        pending.controller.abort(new ConnectError("cancelled"));
        (pending.keepConnection ? pickerFeedback : feedback).set(id, { kind: "cancelled" });
      }
      return state(id);
    });
  }
  function disconnect(id: ConnectApp) {
    return queue(id)(async () => {
      const { file, provider } = resolve(id);
      const pending = attempts.get(id);
      attempts.delete(id);
      pending?.controller.abort(new ConnectError("cancelled"));
      invalidateLease(id);
      const previous = await saved(file);
      await writeJson(file, null, { flush: true });
      feedback.delete(id);
      pickerFeedback.delete(id);
      if (previous) await provider.dispose?.(previous.credential, { root: directory, signal: lifetime });
      return state(id);
    });
  }
  async function attachSession(id: ConnectApp, readSession: NonNullable<ConnectProvider["readSession"]>) {
    const { file } = resolve(id);
    try {
      const credential = await readSession({ root: directory, signal: lifetime });
      if (credential === "install_required") {
        feedback.set(id, { kind: "install_required" });
      } else {
        const previous = await saved(file);
        const sameUser = previous?.credential.kind === "lark" && previous.credential.userId === credential.userId;
        if (!sameUser || previous.credential.account !== credential.account) {
          await writeJson(file, { revision: sameUser ? previous.revision : randomUUID(), credential }, { flush: true, signal: lifetime });
        }
        if (!sameUser) invalidateLease(id);
        feedback.delete(id);
      }
    } catch (error) {
      feedback.set(id, { kind: error instanceof ConnectError ? error.state : "failed" });
    }
    return state(id);
  }
  function begin(id: ConnectApp, locale: ConnectLocale, pick = false) {
    return queue(id)(async () => {
      const { app, provider, file } = resolve(id);
      if (attempts.has(id) || (pick && !("oauth" in app && app.oauth.kind === "google"))) return state(id);
      if (provider.readSession) return attachSession(id, provider.readSession);
      if (!await checkPrerequisites(id)) return state(id);
      const current = await state(id);
      if (current.kind === "connected" && !pick) return current;
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal, AbortSignal.timeout(10 * 60_000)]);
      const attempt: Attempt = {
        controller, state: { kind: "starting" }, keepConnection: current.kind === "connected",
      };
      attempts.set(id, attempt);
      if (!attempt.keepConnection) feedback.delete(id);
      pickerFeedback.delete(id);
      void provider.authorize(app, {
        root: directory, signal, locale, pick,
        onUrl(url) {
          if (!signal.aborted && attempts.get(id) === attempt) attempt.state = { kind: "waiting", url };
        },
        commit(credential) {
          return queue(id)(async () => {
            signal.throwIfAborted();
            if (attempts.get(id) !== attempt) throw new ConnectError("cancelled");
            const previous = await saved(file);
            const old = previous?.credential;
            const next = pick && old?.kind === "oauth" && credential.kind === "oauth" &&
                old.clientId === credential.clientId && old.account === credential.account
              ? { ...credential, files: [...new Set([...(old.files ?? []), ...(credential.files ?? [])])] }
              : credential;
            await writeJson(file, { revision: randomUUID(), credential: next }, { flush: true, signal });
            feedback.delete(id);
            invalidateLease(id);
            attempts.delete(id);
            if (previous) await provider.dispose?.(previous.credential, { root: directory, signal: lifetime });
          });
        },
      }).catch(async (error: unknown) => {
        await queue(id)(async () => {
          if (attempts.get(id) !== attempt) return;
          attempts.delete(id);
          (attempt.keepConnection ? pickerFeedback : feedback).set(id, { kind: error instanceof ConnectError ? error.state : "failed" });
        });
      });
      return current.kind === "connected" ? { ...current, picker: attempt.state } : { ...attempt.state, saved: current.saved };
    });
  }
  async function access<T>(id: ConnectApp, use: (record: Connection, context: { root: string; signal: AbortSignal }) => Promise<T>) {
    const { app, file, provider } = resolve(id);
    const { record, context } = await queue(id)(async () => {
      let record = await saved(file);
      if (!record || (await state(id)).kind !== "connected") throw new Error("CONNECT_UNAVAILABLE");
      if (!await checkPrerequisites(id)) throw new Error("CONNECT_UNAVAILABLE");
      const lease = leases.get(id) ?? new AbortController();
      leases.set(id, lease);
      const context = { root: directory, signal: AbortSignal.any([lifetime, lease.signal]) };
      const credential = record.credential;
      if (credential.kind === "oauth" && credential.expiresAt !== undefined && credential.expiresAt < Date.now() + 30_000 && provider.refresh) {
        try {
          record = { ...record, credential: await provider.refresh(app, credential, context) };
          await writeJson(file, record, { flush: true, signal: context.signal });
        } catch (error) {
          if (error instanceof ConnectError && error.state === "reauthorize") feedback.set(id, { kind: "reauthorize" });
          throw error;
        }
      }
      return { record, context };
    });
    try {
      const result = await use(record, context);
      context.signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof ConnectError && error.state === "reauthorize" && !context.signal.aborted) {
        await queue(id)(async () => {
          if ((await saved(file))?.revision === record.revision) feedback.set(id, { kind: error.state });
        });
      }
      throw error;
    }
  }
  function allowed(id: ConnectApp, name: string) {
    return connectApps[id].readTools.some((tool) => tool === name);
  }
  return {
    state, cancel, begin, disconnect,
    recheck(id: ConnectApp) {
      return queue(id)(async () => {
        const { provider } = resolve(id);
        if (provider.readSession) return attachSession(id, provider.readSession);
        if (!attempts.has(id) && await checkPrerequisites(id) && feedback.get(id)?.kind === "permission") feedback.delete(id);
        return state(id);
      });
    },
    async list() {
      return Object.fromEntries(await Promise.all(connectAppIds.map(async (id) => [id, await state(id)])));
    },
    tools(id: ConnectApp) {
      const { app, provider } = resolve(id);
      return access(id, async ({ credential }, context) =>
        (await provider.tools(app, credential, context)).filter(({ name }) => allowed(id, name)));
    },
    read(id: ConnectApp, name: string, args: ConnectArgs) {
      const { app, provider } = resolve(id);
      if (!allowed(id, name)) return Promise.reject(new Error("CONNECT_TOOL_DENIED"));
      return access(id, ({ credential }, context) => provider.read(app, credential, name, args, context));
    },
  };
}
