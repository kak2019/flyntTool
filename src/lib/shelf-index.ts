import { randomBytes } from "crypto";
import {
  OSS_SHELF_PREFIX,
  deleteOssObject,
  getPrivateObject,
  putPrivateObject,
  type OssConfig,
} from "@/lib/oss";
import { shelfKeyOk } from "@/lib/shelf";

export const SHELF_MAX_BYTES = 20 * 1024 * 1024;
export const SHELF_LARGE_MAX_BYTES = 200 * 1024 * 1024;
export const SHELF_TEXT_MAX_BYTES = 512 * 1024;
export const SHELF_HOURS = new Set([1, 6, 24, 72, 168]);

export type ShelfKind = "file" | "text";

export type ShelfFile = {
  key: string;
  name: string;
  size: number;
  expiresAt: number;
  uploadedAt: string;
  kind?: ShelfKind;
};

const INDEX_KEY = `${OSS_SHELF_PREFIX}_index.json`;

export function safeShelfName(name: string) {
  const cleaned = name
    .replace(/[/\\]/g, "")
    .replace(/[<>:"|?*\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 120);
  return cleaned || "file";
}

export function shelfContentType(raw: string) {
  const cleaned = raw.replace(/[\r\n]/g, "").trim().slice(0, 120);
  return cleaned || "application/octet-stream";
}

export function newShelfKey(name: string, hours: number) {
  const expiresAt = Math.floor(Date.now() / 1000) + hours * 3600;
  const key = `${OSS_SHELF_PREFIX}${expiresAt}_${randomBytes(4).toString("hex")}/${safeShelfName(name)}`;
  return { key, expiresAt };
}

export function isShelfText(file: { name: string; kind?: string }) {
  return file.kind === "text" || file.name.toLowerCase().endsWith(".txt");
}

function normalize(item: Partial<ShelfFile> | null | undefined): ShelfFile | null {
  if (!item || typeof item.key !== "string" || !shelfKeyOk(item.key)) return null;
  const name = typeof item.name === "string" && item.name ? item.name : item.key.split("/").pop() || "file";
  return {
    key: item.key,
    name,
    size: Number(item.size) || 0,
    expiresAt: Number(item.expiresAt) || 0,
    uploadedAt: typeof item.uploadedAt === "string" ? item.uploadedAt : "",
    kind: item.kind === "text" ? "text" : item.kind === "file" ? "file" : undefined,
  };
}

export async function readShelfIndex(config: OssConfig) {
  const raw = await getPrivateObject(config, INDEX_KEY);
  if (!raw) return [] as ShelfFile[];
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as { files?: Partial<ShelfFile>[] };
    if (!Array.isArray(parsed.files)) return [] as ShelfFile[];
    return parsed.files.flatMap((item) => {
      const file = normalize(item);
      return file ? [file] : [];
    });
  } catch {
    return [] as ShelfFile[];
  }
}

export async function writeShelfIndex(config: OssConfig, files: ShelfFile[]) {
  await putPrivateObject(config, INDEX_KEY, Buffer.from(JSON.stringify({ files })), "application/json");
}

export async function listLiveShelfFiles(config: OssConfig) {
  const now = Math.floor(Date.now() / 1000);
  const stored = await readShelfIndex(config);
  const files: ShelfFile[] = [];
  let changed = false;
  for (const item of stored) {
    if (item.expiresAt <= now) {
      try {
        await deleteOssObject(config, item.key);
        changed = true;
      } catch {
        files.push(item);
      }
      continue;
    }
    files.push(item);
  }
  if (changed) await writeShelfIndex(config, files);
  files.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  return files;
}
