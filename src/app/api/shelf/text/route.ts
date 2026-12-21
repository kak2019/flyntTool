import { NextRequest, NextResponse } from "next/server";
import { getPrivateObject, getShelfConfig } from "@/lib/oss";
import { shelfClientIp, shelfKeyOk, shelfRateLimited } from "@/lib/shelf";
import { SHELF_TEXT_MAX_BYTES, isShelfText, readShelfIndex } from "@/lib/shelf-index";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  if (shelfRateLimited(shelfClientIp(req.headers))) {
    return NextResponse.json({ error: "请求太频繁，稍等再试" }, { status: 429 });
  }
  const config = getShelfConfig();
  if (!config) {
    return NextResponse.json({ error: "未配置 OSS" }, { status: 500 });
  }
  const key = req.nextUrl.searchParams.get("key") ?? "";
  if (!shelfKeyOk(key)) {
    return NextResponse.json({ error: "文件不存在" }, { status: 400 });
  }
  try {
    const item = (await readShelfIndex(config)).find((file) => file.key === key);
    if (!item) {
      return NextResponse.json({ error: "文件不存在" }, { status: 404 });
    }
    if (!isShelfText(item)) {
      return NextResponse.json({ error: "这不是文本" }, { status: 400 });
    }
    if (item.size > SHELF_TEXT_MAX_BYTES) {
      return NextResponse.json({ error: "文本超过 512KB，请下载后再复制" }, { status: 400 });
    }
    const bytes = await getPrivateObject(config, key);
    if (!bytes) {
      return NextResponse.json({ error: "文本已不在 OSS 上" }, { status: 404 });
    }
    return NextResponse.json({ text: bytes.toString("utf8") });
  } catch (err) {
    const message = err instanceof Error ? err.message : "读取文本失败";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
