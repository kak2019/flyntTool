import {
  parseDeepseekUsage,
  type DeepseekChatMessage,
  type DeepseekEffort,
  type DeepseekSource,
  type DeepseekUsage,
} from "@/lib/deepseek";

export type DeepseekDelta = {
  content: string;
  reasoning: string;
  replyReasoning: string;
  status: string;
  sources: DeepseekSource[];
  serverToolCalls: unknown[];
  usage: DeepseekUsage | null;
};

type ToolCall = {
  action?: { type?: string; queries?: string[]; url?: string; pattern?: string };
  status?: string;
  sources?: { url?: string; title?: string; site_name?: string }[];
  page?: { url?: string; title?: string };
  error?: { code?: string };
};

function addSource(list: DeepseekSource[], url: string, title: string, site?: string) {
  const href = url.trim();
  if (!href || list.some((item) => item.url === href)) return list;
  return [...list, { url: href, title: title.trim() || href, site: site?.trim() || undefined }];
}

function actionText(call: ToolCall | undefined) {
  const action = call?.action;
  if (!action) return "正在检索…";
  if (action.type === "search") {
    const queries = (action.queries ?? []).filter(Boolean).slice(0, 3).join("、");
    return queries ? `正在搜索：${queries}` : "正在搜索…";
  }
  if (action.type === "open_page") return action.url ? `正在打开 ${action.url}` : "正在打开网页…";
  if (action.type === "find_in_page") {
    return action.pattern ? `正在页内查找「${action.pattern}」` : "正在页内查找…";
  }
  if (action.type === "read_link") return action.url ? `正在阅读 ${action.url}` : "正在阅读链接…";
  return "正在检索…";
}

export async function uploadDeepseekFile(file: File) {
  const body = new FormData();
  body.set("file", file);
  const res = await fetch("/api/deepseek/files", { method: "POST", body });
  const data = (await res.json().catch(() => ({}))) as {
    fileId?: string;
    name?: string;
    kind?: "image" | "file";
    error?: string;
  };
  if (!res.ok || !data.fileId) throw new Error(data.error || `${file.name} 上传失败`);
  return {
    fileId: data.fileId,
    name: data.name || file.name,
    kind: data.kind === "image" ? ("image" as const) : ("file" as const),
  };
}

export async function chatDeepseek(opts: {
  messages: DeepseekChatMessage[];
  thinking: boolean;
  search: boolean;
  effort: DeepseekEffort;
  signal?: AbortSignal;
  onDelta?: (state: DeepseekDelta) => void;
}): Promise<DeepseekDelta> {
  const res = await fetch("/api/deepseek", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: opts.signal,
    body: JSON.stringify({
      messages: opts.messages,
      thinking: opts.thinking,
      search: opts.search,
      effort: opts.effort,
    }),
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `请求失败（${res.status}）`);
  }
  if (!res.body) throw new Error("DeepSeek 没有返回内容");
  return readDeepseekSse(res.body, opts.onDelta);
}

async function readDeepseekSse(
  body: ReadableStream<Uint8Array>,
  onDelta?: (state: DeepseekDelta) => void,
): Promise<DeepseekDelta> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let reasoning = "";
  let assigned = 0;
  let replyReasoning = "";
  let status = "";
  let sources: DeepseekSource[] = [];
  let serverToolCalls: unknown[] = [];
  let usage: DeepseekUsage | null = null;
  let buffer = "";

  const emit = () => {
    onDelta?.({
      content,
      reasoning,
      replyReasoning: replyReasoning || reasoning.slice(assigned),
      status,
      sources,
      serverToolCalls,
      usage,
    });
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let json: {
        error?: { message?: string } | string;
        usage?: unknown;
        choices?: {
          finish_reason?: string | null;
          server_tool_event?: { type?: string; call?: ToolCall };
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            annotations?: { url_citation?: { url?: string; title?: string } }[];
            server_tool_calls?: unknown[];
          };
        }[];
      };
      try {
        json = JSON.parse(payload) as typeof json;
      } catch {
        continue;
      }
      if (json.error) {
        const message = typeof json.error === "string" ? json.error : json.error.message;
        throw new Error(message || "DeepSeek 返回错误");
      }

      const choice = json.choices?.[0];
      const delta = choice?.delta;
      const nextReason = delta?.reasoning_content ?? "";
      const nextContent = delta?.content ?? "";
      if (nextReason) reasoning += nextReason;
      if (nextContent) {
        content += nextContent;
        status = "";
      }

      const event = choice?.server_tool_event;
      if (event?.type === "step_reasoning_done") {
        assigned = reasoning.length;
        status = "正在检索…";
      } else if (event?.type === "call_started") {
        status = actionText(event.call);
      } else if (event?.type === "call_completed" && event.call) {
        for (const src of event.call.sources ?? []) {
          sources = addSource(sources, String(src.url ?? ""), String(src.title ?? ""), src.site_name);
        }
        if (event.call.page?.url) {
          sources = addSource(sources, event.call.page.url, String(event.call.page.title ?? ""));
        }
        if (event.call.status === "failed") status = "有一次检索失败，继续回答…";
      }

      if (Array.isArray(delta?.server_tool_calls)) serverToolCalls = delta.server_tool_calls;
      for (const item of delta?.annotations ?? []) {
        const cite = item.url_citation;
        if (cite?.url) sources = addSource(sources, cite.url, String(cite.title ?? ""));
      }
      const nextUsage = parseDeepseekUsage(json.usage);
      if (nextUsage) usage = nextUsage;
      if (choice?.finish_reason) {
        replyReasoning = reasoning.slice(assigned);
        status = "";
      }
      if (nextReason || nextContent || event || nextUsage || choice?.finish_reason) emit();
    }
  }

  if (!replyReasoning) replyReasoning = reasoning.slice(assigned) || reasoning;
  return { content, reasoning, replyReasoning, status: "", sources, serverToolCalls, usage };
}
