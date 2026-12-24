import { NextRequest, NextResponse } from "next/server";
import { MAX_DEEPSEEK_CHARS, MAX_DEEPSEEK_MESSAGES } from "@/lib/limits";
import { isDeepseekEffort, type DeepseekChatMessage } from "@/lib/deepseek";

export const runtime = "nodejs";
export const maxDuration = 300;

const WINDOW_MS = 60_000;
const MAX_HITS = 20;
const hits = new Map<string, { n: number; t: number }>();

function clientIp(req: NextRequest) {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "local"
  );
}

function rateLimited(ip: string) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now - rec.t > WINDOW_MS) {
    hits.set(ip, { n: 1, t: now });
    return false;
  }
  rec.n += 1;
  return rec.n > MAX_HITS;
}

function upstreamError(status: number, raw: string) {
  let detail = raw.slice(0, 280);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } | string };
    if (typeof parsed.error === "string") detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw slice
  }
  return `DeepSeek 接口失败（${status}）：${detail}`;
}

export async function POST(req: NextRequest) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "请求太频繁，稍等再试" }, { status: 429 });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: "未配置 DEEPSEEK_API_KEY" }, { status: 500 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    messages?: DeepseekChatMessage[];
    thinking?: boolean;
    search?: boolean;
    effort?: string;
  };

  const thinking = body.thinking !== false;
  const search = body.search !== false;
  const effort = isDeepseekEffort(String(body.effort ?? "")) ? body.effort : "high";
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const messages = raw
    .filter((item) => item && (item.role === "user" || item.role === "assistant"))
    .map((item) => {
      const content = String(item.content ?? "").trim();
      if (item.role === "user") return { role: "user" as const, content };
      const message: {
        role: "assistant";
        content: string;
        reasoning_content?: string;
        server_tool_calls?: unknown[];
      } = { role: "assistant", content };
      if (search) {
        const reasoning = String(item.reasoning ?? "").trim();
        if (reasoning) message.reasoning_content = reasoning;
        if (Array.isArray(item.serverToolCalls) && item.serverToolCalls.length) {
          message.server_tool_calls = item.serverToolCalls.slice(0, 40);
        }
      }
      return message;
    })
    .filter((item) => item.content)
    .slice(-MAX_DEEPSEEK_MESSAGES);

  if (!messages.length || messages[messages.length - 1]?.role !== "user") {
    return NextResponse.json({ error: "请先输入问题" }, { status: 400 });
  }
  if (messages.some((item) => item.content.length > MAX_DEEPSEEK_CHARS)) {
    return NextResponse.json(
      { error: `单条最多 ${MAX_DEEPSEEK_CHARS} 字，请缩短后再发` },
      { status: 400 },
    );
  }

  const tools = search
    ? [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]
    : undefined;
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
  const upstream = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "deepseek-flash",
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: thinking ? "enabled" : "disabled" },
      reasoning_effort: thinking ? effort : undefined,
      tools,
      messages,
    }),
    signal: req.signal,
  });

  if (!upstream.ok) {
    const err = await upstream.text();
    return NextResponse.json({ error: upstreamError(upstream.status, err) }, { status: 502 });
  }
  if (!upstream.body) {
    return NextResponse.json({ error: "DeepSeek 没有返回内容" }, { status: 502 });
  }

  return new Response(upstream.body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
