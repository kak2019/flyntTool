import { NextRequest, NextResponse } from "next/server";
import { getShelfConfig, headPrivateObject, signedPutUrl } from "@/lib/oss";
import { shelfClientIp, shelfExpiry, shelfKeyOk, shelfRateLimited } from "@/lib/shelf";
import {
  SHELF_HOURS,
  SHELF_LARGE_MAX_BYTES,
  newShelfKey,
  readShelfIndex,
  shelfContentType,
  writeShelfIndex,
  type ShelfFile,
} from "@/lib/shelf-index";

export const runtime = "nodejs";

const UPLOAD_WINDOW_SEC = 15 * 60;

function tooFast() {
  return NextResponse.json({ error: "请求太频繁，稍等再试" }, { status: 429 });
}

export async function POST(req: NextRequest) {
  if (shelfRateLimited(shelfClientIp(req.headers))) return tooFast();
  const config = getShelfConfig();
  if (!config) {
    return NextResponse.json({ error: "未配置 OSS" }, { status: 500 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    name?: string;
    size?: number;
    contentType?: string;
    hours?: number;
  };
  const size = Number(body.size);
  const hours = Number(body.hours);
  const name = String(body.name ?? "");
  if (!name.trim()) {
    return NextResponse.json({ error: "没有文件名" }, { status: 400 });
  }
  if (!SHELF_HOURS.has(hours)) {
    return NextResponse.json({ error: "请选择有效期" }, { status: 400 });
  }
  if (!Number.isFinite(size) || size <= 0 || size > SHELF_LARGE_MAX_BYTES) {
    return NextResponse.json({ error: "大文件需在 200MB 以内" }, { status: 400 });
  }
  const contentType = shelfContentType(String(body.contentType ?? ""));
  const { key, expiresAt } = newShelfKey(name, hours);
  const ticketExpires = Math.floor(Date.now() / 1000) + UPLOAD_WINDOW_SEC;
  const signed = signedPutUrl(config, key, ticketExpires, contentType);
  return NextResponse.json({
    key,
    expiresAt,
    url: signed.url,
    headers: signed.headers,
  });
}

export async function PUT(req: NextRequest) {
  if (shelfRateLimited(shelfClientIp(req.headers))) return tooFast();
  const config = getShelfConfig();
  if (!config) {
    return NextResponse.json({ error: "未配置 OSS" }, { status: 500 });
  }
  const body = (await req.json().catch(() => ({}))) as { key?: string };
  const key = String(body.key ?? "");
  if (!shelfKeyOk(key)) {
    return NextResponse.json({ error: "文件不存在" }, { status: 400 });
  }
  const expiresAt = shelfExpiry(key);
  const now = Math.floor(Date.now() / 1000);
  if (expiresAt <= now) {
    return NextResponse.json({ error: "文件已过期" }, { status: 410 });
  }
  try {
    const files = await readShelfIndex(config);
    const existing = files.find((item) => item.key === key);
    if (existing) return NextResponse.json(existing);
    const head = await headPrivateObject(config, key);
    if (!head) {
      return NextResponse.json({ error: "OSS 上还没有这个文件" }, { status: 404 });
    }
    if (head.size <= 0) {
      return NextResponse.json({ error: "OSS 没有返回文件大小，无法登记" }, { status: 502 });
    }
    if (head.size > SHELF_LARGE_MAX_BYTES) {
      return NextResponse.json({ error: "大文件需在 200MB 以内" }, { status: 400 });
    }
    const item: ShelfFile = {
      key,
      name: key.split("/").pop() || "file",
      size: head.size,
      expiresAt,
      uploadedAt: new Date().toISOString(),
      kind: "file",
    };
    files.push(item);
    await writeShelfIndex(config, files);
    return NextResponse.json(item);
  } catch (err) {
    const message = err instanceof Error ? err.message : "登记大文件失败";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
