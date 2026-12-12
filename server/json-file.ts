import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createSerialQueue } from "./serial-queue.ts";

export async function readJson<T>(file: string, missing: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return missing;
    throw error;
  }
}

export async function writeJson(file: string, data: unknown, { indent, flush, signal }: {
  indent?: number; flush?: boolean; signal?: AbortSignal;
} = {}) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const draft = file + ".tmp";
  try {
    await writeFile(draft, JSON.stringify(data, null, indent), { mode: 0o600, flush, signal });
    signal?.throwIfAborted();
    await rename(draft, file);
  } finally {
    await rm(draft, { force: true }).catch(() => undefined);
  }
}

export function createJsonStore<State>(file: string, initial: () => State) {
  const queue = createSerialQueue();
  const read = () => readJson(file, initial());
  function mutate<T>(update: (state: State) => T | undefined | Promise<T | undefined>) {
    return queue(async () => {
      const state = await read();
      const result = await update(state);
      if (result !== undefined) await writeJson(file, state, { flush: true });
      return result;
    });
  }
  return { read, mutate };
}
