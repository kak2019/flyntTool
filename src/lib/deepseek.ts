export const DEEPSEEK_EFFORTS = [
  { id: "low", label: "思考：低" },
  { id: "high", label: "思考：高" },
  { id: "max", label: "思考：最强" },
] as const;

export type DeepseekEffort = (typeof DEEPSEEK_EFFORTS)[number]["id"];

export type DeepseekSource = {
  url: string;
  title: string;
  site?: string;
};

export type DeepseekUsage = {
  prompt: number;
  completion: number;
  total: number;
  search: number;
  fetch: number;
};

export type DeepseekAttachment = {
  fileId: string;
  name: string;
  kind: "image" | "file";
};

export type DeepseekChatMessage = {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  serverToolCalls?: unknown[];
  attachments?: DeepseekAttachment[];
};

export function deepseekFileIdOk(value: string) {
  return /^file-api-[A-Za-z0-9_-]{8,80}$/.test(value);
}

export function isDeepseekEffort(value: string): value is DeepseekEffort {
  return DEEPSEEK_EFFORTS.some((item) => item.id === value);
}

export function emptyDeepseekUsage(): DeepseekUsage {
  return { prompt: 0, completion: 0, total: 0, search: 0, fetch: 0 };
}

export function addDeepseekUsage(a: DeepseekUsage, b: DeepseekUsage): DeepseekUsage {
  return {
    prompt: a.prompt + b.prompt,
    completion: a.completion + b.completion,
    total: a.total + b.total,
    search: a.search + b.search,
    fetch: a.fetch + b.fetch,
  };
}

export function parseDeepseekUsage(raw: unknown): DeepseekUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    server_tool_use?: { tool_search?: number; tool_fetch?: number };
  };
  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  const total = Number(usage.total_tokens) || prompt + completion;
  if (!prompt && !completion && !total) return null;
  return {
    prompt,
    completion,
    total,
    search: Number(usage.server_tool_use?.tool_search) || 0,
    fetch: Number(usage.server_tool_use?.tool_fetch) || 0,
  };
}
