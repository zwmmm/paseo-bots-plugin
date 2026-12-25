import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { zipSync, type Zippable } from "fflate";
import { importBudget } from "./bot-import.ts";
import { isWindowsDeviceName } from "./windows-filenames.ts";

const marker = Buffer.from("PaseoBot\x01");
const derive = promisify<string, Buffer, number, Buffer>(scrypt);
const limit = importBudget().download;
const saltLength = 16;
const ivEnd = saltLength + 12;
const tagEnd = ivEnd + 16;

function inside(root: string, path: string) {
  const local = relative(root, path);
  return local !== ".." && !local.startsWith(".." + sep) && !isAbsolute(local);
}

export async function packagePath(root: string, workspace: string, input: string) {
  if (/^[\\/]{2}|^[a-z]+:\/\//i.test(input)) throw new Error("BOT_PACKAGE_PATH");
  const path = resolve(workspace, input);
  const name = basename(path);
  const directory = await realpath(dirname(path)).catch(() => undefined);
  if (!directory || !/^.+\.bot$/i.test(name) || /[<>:"\\|?*\x00-\x1f]/.test(name) || isWindowsDeviceName(name) ||
      (inside(root, directory) || !isAbsolute(input)) && (!inside(workspace, directory) || directory !== dirname(path))) {
    throw new Error("BOT_PACKAGE_PATH");
  }
  return join(directory, name);
}

async function regularFile(path: string, remaining: number, signal: AbortSignal) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || await realpath(path) !== path) throw new Error("BOT_PACKAGE_PATH");
  if (info.size > remaining) throw new Error("BOT_PACKAGE_LIMIT");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size) throw new Error("BOT_PACKAGE_CHANGED");
    const data = await file.readFile({ signal });
    if (data.length !== info.size) throw new Error("BOT_PACKAGE_CHANGED");
    return { data, mode: info.mode };
  } finally {
    await file.close();
  }
}

export async function pack(manifest: unknown, skills: { path: string; info: { id: string } }[], signal: AbortSignal) {
  const files: Zippable = {};
  const budget = importBudget();
  function add(name: string, data: Buffer, mode: number) {
    budget.expanded -= data.length;
    if (budget.expanded < 0 || --budget.entries < 0) throw new Error("BOT_PACKAGE_LIMIT");
    files[name] = [data, { os: 3, attrs: (0o600 | (mode & 0o100)) << 16, level: data.length > 1024 * 1024 ? 0 : 6 }];
  }
  async function walk(path: string, prefix: string) {
    if (prefix.split("/").length > 32 || await realpath(path) !== path) throw new Error("INVALID_SKILL_RESOURCE");
    for (const entry of await readdir(path, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (entry.name.toLowerCase() === ".git") continue;
      const child = join(path, entry.name);
      const name = prefix + "/" + entry.name;
      if (entry.isDirectory()) await walk(child, name);
      else if (entry.isFile()) {
        const { data, mode } = await regularFile(child, budget.expanded, signal);
        add(name, data, mode);
      } else throw new Error("INVALID_SKILL_RESOURCE");
    }
  }
  add("manifest.json", Buffer.from(JSON.stringify(manifest)), 0);
  for (const { path, info } of skills) await walk(path, "skills/" + info.id);
  const zip = Buffer.from(zipSync(files));
  if (zip.length > limit) throw new Error("BOT_PACKAGE_LIMIT");
  return zip;
}

export async function writePackage(path: string, zip: Buffer, password: string | undefined, signal: AbortSignal) {
  let bytes = zip;
  if (password) {
    const salt = randomBytes(saltLength);
    const iv = randomBytes(ivEnd - saltLength);
    const cipher = createCipheriv("aes-256-gcm", await derive(password, salt, 32), iv);
    const encrypted = Buffer.concat([cipher.update(zip), cipher.final()]);
    bytes = Buffer.concat([marker, salt, iv, cipher.getAuthTag(), encrypted]);
  }
  signal.throwIfAborted();
  const file = await open(path, "wx", 0o600).catch((error) => {
    throw new Error(error.code === "EEXIST" ? "BOT_PACKAGE_EXISTS" : "BOT_PACKAGE_PATH");
  });
  try {
    await file.writeFile(bytes, { signal });
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
  return { path, bytes: bytes.length, encrypted: !!password };
}

export async function readPackage(path: string, signal: AbortSignal, expected?: string) {
  const { data } = await regularFile(path, limit + marker.length + tagEnd, signal).catch((error) => {
    throw new Error(error.message === "BOT_PACKAGE_LIMIT" ? error.message : "BOT_PACKAGE_PATH");
  });
  const digest = createHash("sha256").update(data).digest("hex");
  if (expected && expected !== digest) throw new Error("BOT_PACKAGE_CHANGED");
  if (!data.subarray(0, marker.length).equals(marker)) return { zip: data, digest, encrypted: false };
  const password = process.env.PASEO_BOT_TRANSFER_PASSWORD;
  if (!password) throw new Error("BOT_PACKAGE_PASSWORD_REQUIRED");
  const body = data.subarray(marker.length);
  try {
    const key = await derive(password, body.subarray(0, saltLength), 32);
    const decipher = createDecipheriv("aes-256-gcm", key, body.subarray(saltLength, ivEnd));
    decipher.setAuthTag(body.subarray(ivEnd, tagEnd));
    return { zip: Buffer.concat([decipher.update(body.subarray(tagEnd)), decipher.final()]), digest, encrypted: true };
  } catch {
    throw new Error("BOT_PACKAGE_DECRYPT_FAILED");
  }
}
