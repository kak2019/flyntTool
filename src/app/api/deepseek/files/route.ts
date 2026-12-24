import { NextRequest, NextResponse } from "next/server";
import { planDeepseekUpload } from "@/lib/deepseek-files";

export const runtime = "nodejs";
export const maxDuration = 300;

function upstreamError(status: number, raw: string) {
  let detail = raw.slice(0, 280);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } | string };
    if (typeof parsed.error === "string") detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw slice
  }
  return `DeepSeek 上传失败（${status}）：${detail}`;
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: "未配置 DEEPSEEK_API_KEY" }, { status: 500 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "没有文件" }, { status: 400 });
  }

  const plan = planDeepseekUpload(file.name, file.type);
  if (!plan) {
    return NextResponse.json(
      { error: "暂不支持这种文件。可以上传图片、PDF、Word、PPT、表格、电子书和文本。" },
      { status: 400 },
    );
  }
  if (file.size <= 0 || file.size > plan.maxBytes) {
    return NextResponse.json(
      { error: `这个文件需在 ${Math.round(plan.maxBytes / 1024 / 1024)}MB 以内` },
      { status: 400 },
    );
  }

  const outbound = new FormData();
  outbound.set("purpose", plan.purpose);
  outbound.set("file", file, file.name);
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");

  try {
    const upstream = await fetch(`${baseUrl}/files`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: outbound,
      signal: AbortSignal.timeout(plan.purpose === "rich_layout_recognition" ? 240_000 : 120_000),
    });
    const raw = await upstream.text();
    if (!upstream.ok) {
      return NextResponse.json({ error: upstreamError(upstream.status, raw) }, { status: 502 });
    }
    const data = JSON.parse(raw) as { id?: string; filename?: string };
    if (!data.id) {
      return NextResponse.json({ error: "DeepSeek 没有返回文件编号" }, { status: 502 });
    }
    return NextResponse.json({
      fileId: data.id,
      name: data.filename || file.name,
      kind: plan.kind,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "上传失败";
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
    return NextResponse.json({ error: cause ? `${message}: ${cause}` : message }, { status: 502 });
  }
}
