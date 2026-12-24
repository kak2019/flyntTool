import { NextRequest, NextResponse } from "next/server";
import { MAX_DEEPSEEK_ATTACHMENTS, MAX_DEEPSEEK_CHARS, MAX_DEEPSEEK_MESSAGES } from "@/lib/limits";
import { deepseekFileIdOk, isDeepseekEffort, type DeepseekAttachment, type DeepseekChatMessage } from "@/lib/deepseek";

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

function normalizeAttachments(raw: DeepseekAttachment[] | undefined) {
  if (!Array.isArray(raw)) return [];
  const out: DeepseekAttachment[] = [];
  for (const item of raw) {
    const fileId = String(item?.fileId ?? "");
    if (!deepseekFileIdOk(fileId) || out.some((file) => file.fileId === fileId)) continue;
    out.push({
      fileId,
      name: String(item?.name ?? "文件").slice(0, 180) || "文件",
      kind: item?.kind === "image" ? "image" : "file",
    });
    if (out.length >= MAX_DEEPSEEK_ATTACHMENTS) break;
  }
  return out;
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

export async function GET(req: NextRequest) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "请求太频繁，稍等再试" }, { status: 429 });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: "未配置 DEEPSEEK_API_KEY" }, { status: 500 });
  }

  const baseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/$/, "");
  try {
    const upstream = await fetch(`${baseUrl}/user/balance`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const raw = await upstream.text();
    if (!upstream.ok) {
      return NextResponse.json({ error: upstreamError(upstream.status, raw) }, { status: 502 });
    }
    const data = JSON.parse(raw) as {
      is_available?: boolean;
      balance_infos?: {
        currency?: string;
        total_balance?: string;
        granted_balance?: string;
        topped_up_balance?: string;
      }[];
    };
    const balances = (data.balance_infos ?? []).map((item) => ({
      currency: item.currency === "USD" ? "USD" : "CNY",
      total: String(item.total_balance ?? "0"),
      granted: String(item.granted_balance ?? "0"),
      toppedUp: String(item.topped_up_balance ?? "0"),
    }));
    return NextResponse.json({ available: data.is_available !== false, balances });
  } catch (err) {
    const message = err instanceof Error ? err.message : "查询余额失败";
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
    return NextResponse.json({ error: cause ? `${message}: ${cause}` : message }, { status: 502 });
  }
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
      if (item.role === "user") {
        const attachments = normalizeAttachments(item.attachments);
        if (!attachments.length) return { role: "user" as const, content };
        return {
          role: "user" as const,
          content: [
            ...attachments.map((file) => ({ type: "file" as const, file_id: file.fileId })),
            { type: "text" as const, text: content || "请阅读这些文件。" },
          ],
        };
      }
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
    .filter((item) => (typeof item.content === "string" ? item.content : item.content.length > 0))
    .slice(-MAX_DEEPSEEK_MESSAGES);

  if (!messages.length || messages[messages.length - 1]?.role !== "user") {
    return NextResponse.json({ error: "请先输入问题，或上传文件" }, { status: 400 });
  }
  if (
    messages.some((item) =>
      typeof item.content === "string"
        ? item.content.length > MAX_DEEPSEEK_CHARS
        : item.content.some((part) => part.type === "text" && part.text.length > MAX_DEEPSEEK_CHARS),
    )
  ) {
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
