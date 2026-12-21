import { MAX_TRANSLATE_CHARS } from "@/lib/limits";
import { splitTranslateText } from "@/lib/translate-chunks";

export async function translateText(opts: {
  text: string;
  sourceLang: string;
  targetLang: string;
  preserveLayout?: boolean;
  onDelta?: (full: string) => void;
  onProgress?: (index: number, total: number) => void;
}): Promise<string> {
  const chunks = splitTranslateText(opts.text, MAX_TRANSLATE_CHARS);
  if (!chunks.length) throw new Error("没有要翻译的文本");
  const joiner = opts.preserveLayout ? "\n" : "\n\n";
  let combined = "";
  for (let i = 0; i < chunks.length; i++) {
    opts.onProgress?.(i + 1, chunks.length);
    if (i > 0) {
      combined += joiner;
      opts.onDelta?.(combined);
    }
    const base = combined;
    const piece = await translateOnce({
      ...opts,
      text: chunks[i],
      onDelta: (full) => opts.onDelta?.(base + full),
    });
    combined = base + piece;
  }
  return combined;
}

async function translateOnce(opts: {
  text: string;
  sourceLang: string;
  targetLang: string;
  preserveLayout?: boolean;
  onDelta?: (full: string) => void;
}): Promise<string> {
  const res = await fetch("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: opts.text,
      sourceLang: opts.sourceLang,
      targetLang: opts.targetLang,
      preserveLayout: opts.preserveLayout === true,
      stream: true,
    }),
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `翻译失败（${res.status}）`);
  }

  const ctype = res.headers.get("content-type") || "";
  if (ctype.includes("text/event-stream") && res.body) {
    return readSse(res.body, opts.onDelta);
  }

  const data = (await res.json()) as { text?: string };
  const text = data.text ?? "";
  opts.onDelta?.(text);
  return text;
}

export async function readSse(
  body: ReadableStream<Uint8Array>,
  onDelta?: (full: string) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let full = "";
  let buffer = "";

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
      try {
        const json = JSON.parse(payload) as {
          choices?: { delta?: { content?: string } }[];
        };
        const piece = json.choices?.[0]?.delta?.content ?? "";
        if (piece) {
          full += piece;
          onDelta?.(full);
        }
      } catch {
        // ignore incomplete json chunks
      }
    }
  }

  return full;
}
