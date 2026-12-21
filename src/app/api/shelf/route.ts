import { NextRequest, NextResponse } from "next/server";
import { deleteOssObject, getShelfConfig, putPrivateObject } from "@/lib/oss";
import { shelfClientIp, shelfKeyOk, shelfRateLimited } from "@/lib/shelf";
import {
  SHELF_HOURS,
  SHELF_MAX_BYTES,
  SHELF_TEXT_MAX_BYTES,
  listLiveShelfFiles,
  newShelfKey,
  readShelfIndex,
  writeShelfIndex,
  type ShelfFile,
  type ShelfKind,
} from "@/lib/shelf-index";

export const runtime = "nodejs";

function tooFast() {
  return NextResponse.json({ error: "请求太频繁，稍等再试" }, { status: 429 });
}

export async function GET(req: NextRequest) {
  if (shelfRateLimited(shelfClientIp(req.headers))) return tooFast();
  const config = getShelfConfig();
  if (!config) {
    return NextResponse.json({ configured: false, files: [] });
  }
  try {
    const files = await listLiveShelfFiles(config);
    return NextResponse.json({ configured: true, files });
  } catch (err) {
    const message = err instanceof Error ? err.message : "读取文件架失败";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(req: NextRequest) {
  if (shelfRateLimited(shelfClientIp(req.headers))) return tooFast();
  const config = getShelfConfig();
  if (!config) {
    return NextResponse.json({ error: "未配置 OSS" }, { status: 500 });
  }
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const hours = Number(form?.get("hours"));
  const kind: ShelfKind = form?.get("kind") === "text" ? "text" : "file";
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "没有文件" }, { status: 400 });
  }
  if (!SHELF_HOURS.has(hours)) {
    return NextResponse.json({ error: "请选择有效期" }, { status: 400 });
  }
  const maxBytes = kind === "text" ? SHELF_TEXT_MAX_BYTES : SHELF_MAX_BYTES;
  if (file.size <= 0 || file.size > maxBytes) {
    const limit = kind === "text" ? "512KB" : "20MB";
    return NextResponse.json({ error: `单个${kind === "text" ? "文本" : "文件"}需在 ${limit} 以内` }, { status: 400 });
  }
  const { key, expiresAt } = newShelfKey(file.name, hours);
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const contentType = kind === "text" ? "text/plain; charset=utf-8" : file.type || "application/octet-stream";
    await putPrivateObject(config, key, bytes, contentType);
    const item: ShelfFile = {
      key,
      name: key.split("/").pop() || file.name,
      size: file.size,
      expiresAt,
      uploadedAt: new Date().toISOString(),
      kind,
    };
    const files = await readShelfIndex(config);
    files.push(item);
    await writeShelfIndex(config, files);
    return NextResponse.json(item);
  } catch (err) {
    const message = err instanceof Error ? err.message : "上传失败";
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
    return NextResponse.json({ error: cause ? `${message}: ${cause}` : message }, { status: 502 });
  }
}

export async function DELETE(req: NextRequest) {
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
  try {
    await deleteOssObject(config, key);
    const files = (await readShelfIndex(config)).filter((item) => item.key !== key);
    await writeShelfIndex(config, files);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "删除失败";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
