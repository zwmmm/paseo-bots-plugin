type BotIdentity = { id: string; hostId?: string };
type OrderStorage = {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  exclusive?(work: () => Promise<boolean>): Promise<boolean>;
};

export function botOrderKey(bot: BotIdentity, hostId: string) {
  return JSON.stringify([bot.hostId ?? hostId, bot.id]);
}

export function sortSidebarBots<T extends BotIdentity>(bots: readonly T[], hostId: string, keys: readonly string[]) {
  const positions = new Map(keys.map((key, index) => [key, index]));
  return [...bots].sort((a, b) => (positions.get(botOrderKey(a, hostId)) ?? keys.length) -
    (positions.get(botOrderKey(b, hostId)) ?? keys.length));
}

export function createSidebarOrder(storage: OrderStorage) {
  let state: { ready: boolean; keys: readonly string[] } = { ready: false, keys: [] };
  const listeners = new Set<() => void>();
  let loading: Promise<void> | undefined;
  let pending = Promise.resolve();

  function publish(keys: readonly string[]) {
    if (state.ready && keys.length === state.keys.length && keys.every((key, index) => key === state.keys[index])) return;
    state = { ready: true, keys };
    for (const listener of listeners) listener();
  }

  async function read() {
    const raw = await storage.read();
    try {
      const keys: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(keys) && keys.every((key): key is string => typeof key === "string")) return [...new Set(keys)];
    } catch { /* An invalid stored order is equivalent to a fresh client. */ }
    return [];
  }

  function load() {
    return loading ??= read().then(publish, () => publish(state.keys));
  }

  function update(work: (current: string[]) => string[] | undefined) {
    const apply = async () => {
      await load();
      const current = await read();
      const keys = work(current);
      if (!keys) {
        publish(current);
        return false;
      }
      await storage.write(JSON.stringify(keys));
      publish(keys);
      return true;
    };
    const result = pending.then(() => storage.exclusive ? storage.exclusive(apply) : apply());
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    refresh: () => update(() => undefined),
    remember(keys: readonly string[]) {
      return update((current) => {
        if (!current.length) return;
        const next = [...new Set([...current, ...keys])];
        return next.length > current.length ? next : undefined;
      });
    },
    move(keys: readonly string[], source: string, target: string) {
      return update((current) => {
        const sourceSlot = keys.indexOf(source);
        const targetSlot = keys.indexOf(target);
        if (sourceSlot < 0 || targetSlot < 0 || sourceSlot === targetSlot) return;
        const next = [...new Set([...current, ...keys])];
        const from = next.indexOf(source);
        const anchor = next.indexOf(target);
        const to = anchor + (sourceSlot < targetSlot ? 1 : 0) - (from < anchor ? 1 : 0);
        if (from === to && next.length === current.length) return;
        next.splice(from, 1);
        next.splice(to, 0, source);
        return next;
      });
    },
  };
}
