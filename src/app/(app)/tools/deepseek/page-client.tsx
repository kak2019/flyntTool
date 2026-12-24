"use client";

import Link from "next/link";
import { ClipboardEvent, DragEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { chatDeepseek, uploadDeepseekFile } from "@/lib/client-deepseek";
import {
  DEEPSEEK_EFFORTS,
  type DeepseekAttachment,
  type DeepseekChatMessage,
  type DeepseekEffort,
  type DeepseekSource,
} from "@/lib/deepseek";
import { MAX_DEEPSEEK_ATTACHMENTS, MAX_DEEPSEEK_CHARS } from "@/lib/limits";
import { markdownToHtml } from "@/lib/markdown";

const CHAT_KEY = "flynt-deepseek-chats-v1";

type ChatItem = DeepseekChatMessage & {
  displayReasoning?: string;
  sources?: DeepseekSource[];
  status?: string;
  pending?: boolean;
};

type Conversation = {
  id: string;
  title: string;
  updatedAt: number;
  messages: ChatItem[];
};

function newId() {
  return crypto.randomUUID();
}

function titleOf(messages: ChatItem[]) {
  const first = messages.find((item) => item.role === "user");
  const text = first?.content.trim() || first?.attachments?.[0]?.name || "";
  return text.replace(/\s+/g, " ").slice(0, 24) || "新对话";
}

function loadChats(): Conversation[] {
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Conversation[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === "string" && Array.isArray(item.messages))
      .map((item) => ({
        id: item.id,
        title: String(item.title || "新对话"),
        updatedAt: Number(item.updatedAt) || Date.now(),
        messages: item.messages
          .filter((msg) => msg && (msg.role === "user" || msg.role === "assistant") && !msg.pending)
          .map((msg) => ({ ...msg, pending: false, status: undefined })),
      }))
      .filter((item) => item.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 40);
  } catch {
    return [];
  }
}

function saveChats(chats: Conversation[]) {
  localStorage.setItem(CHAT_KEY, JSON.stringify(chats.slice(0, 40)));
}

function dayLabel(ts: number) {
  const now = new Date();
  const date = new Date(ts);
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((start(now) - start(date)) / 86_400_000);
  if (diff <= 0) return "今天";
  if (diff === 1) return "昨天";
  if (diff < 7) return "7 天内";
  return "更早";
}

function forApi(messages: ChatItem[]): DeepseekChatMessage[] {
  return messages.map((item) => ({
    role: item.role,
    content: item.content,
    reasoning: item.reasoning,
    serverToolCalls: item.serverToolCalls,
    attachments: item.attachments,
  }));
}

function Bubble({ item, waitSec }: { item: ChatItem; waitSec: number }) {
  const html = useMemo(
    () => (item.role === "assistant" ? markdownToHtml(item.content) : ""),
    [item.content, item.role],
  );

  if (item.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl bg-[#f4f4f4] px-4 py-2.5 text-[15px] leading-7 text-[#1a1a1a]">
          {item.attachments?.length ? (
            <ul className="mb-1 space-y-0.5 text-[13px] text-[#666]">
              {item.attachments.map((file) => (
                <li key={file.fileId}>{file.name}</li>
              ))}
            </ul>
          ) : null}
          {item.content ? <p className="whitespace-pre-wrap break-words">{item.content}</p> : null}
        </div>
      </div>
    );
  }

  const waiting = item.status || (waitSec >= 3 ? `正在等待 DeepSeek（${waitSec} 秒）…` : "正在思考…");

  return (
    <div className="max-w-none">
      {item.displayReasoning ? (
        <details className="mb-3 text-[13px] leading-6 text-[#8b8b8b]" open={Boolean(item.pending && !item.content)}>
          <summary className="cursor-pointer select-none">已深度思考</summary>
          <p className="mt-1 whitespace-pre-wrap border-l-2 border-[#ececec] pl-3">{item.displayReasoning}</p>
        </details>
      ) : null}
      {item.pending && item.status ? <p className="mb-2 text-[13px] text-[#8b8b8b]">{item.status}</p> : null}
      {html ? (
        <div className="doc-html" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="text-[15px] text-[#8b8b8b]">{item.pending ? waiting : "没有内容"}</p>
      )}
      {item.sources?.length ? (
        <details className="mt-3 text-[13px] text-[#666]">
          <summary className="cursor-pointer select-none text-[#4d6bfe]">{item.sources.length} 个网页</summary>
          <ul className="mt-2 space-y-1">
            {item.sources.map((src) => (
              <li key={src.url}>
                <a href={src.url} target="_blank" rel="noreferrer noopener" className="hover:underline">
                  {src.site ? `${src.site} · ` : ""}
                  {src.title}
                </a>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export default function DeepseekPage() {
  const [thinking, setThinking] = useState(true);
  const [search, setSearch] = useState(true);
  const [effort, setEffort] = useState<DeepseekEffort>("high");
  const [input, setInput] = useState("");
  const [chats, setChats] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState("");
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [pending, setPending] = useState(false);
  const [waitSec, setWaitSec] = useState(0);
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [balanceText, setBalanceText] = useState("");
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [attachments, setAttachments] = useState<DeepseekAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const count = useMemo(() => input.trim().length, [input]);
  const overLimit = count > MAX_DEEPSEEK_CHARS;
  const canSend = (count > 0 || attachments.length > 0) && !pending && !overLimit && !uploading;

  const groups = useMemo(() => {
    const order = ["今天", "昨天", "7 天内", "更早"];
    const map = new Map<string, Conversation[]>();
    for (const chat of chats) {
      const label = dayLabel(chat.updatedAt);
      map.set(label, [...(map.get(label) ?? []), chat]);
    }
    return order.flatMap((label) => {
      const items = map.get(label);
      return items?.length ? [{ label, items }] : [];
    });
  }, [chats]);

  useEffect(() => {
    const saved = loadChats();
    setChats(saved);
    if (saved[0]) {
      setActiveId(saved[0].id);
      setMessages(saved[0].messages);
    } else {
      setActiveId(newId());
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready || pending || !activeId) return;
    setChats((cur) => {
      if (!messages.length) {
        const next = cur.filter((item) => item.id !== activeId);
        if (next.length === cur.length) return cur;
        saveChats(next);
        return next;
      }
      const existing = cur.find((item) => item.id === activeId);
      const unchanged =
        existing &&
        existing.messages.length === messages.length &&
        existing.messages.at(-1)?.content === messages.at(-1)?.content &&
        existing.messages.at(-1)?.displayReasoning === messages.at(-1)?.displayReasoning;
      if (unchanged) return cur;
      const next = [
        { id: activeId, title: titleOf(messages), updatedAt: Date.now(), messages },
        ...cur.filter((item) => item.id !== activeId),
      ];
      saveChats(next);
      return next;
    });
  }, [ready, pending, activeId, messages]);

  useEffect(() => {
    const box = listRef.current;
    if (!box) return;
    box.scrollTop = box.scrollHeight;
  }, [messages, pending]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!pending) {
      setWaitSec(0);
      return;
    }
    const start = Date.now();
    const id = window.setInterval(() => setWaitSec(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [pending]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  async function loadBalance() {
    if (balanceBusy) return;
    setBalanceBusy(true);
    setBalanceText("");
    try {
      const res = await fetch("/api/deepseek");
      const data = (await res.json()) as {
        error?: string;
        available?: boolean;
        balances?: { currency: string; total: string; granted: string; toppedUp: string }[];
      };
      if (!res.ok) throw new Error(data.error || "查询余额失败");
      const lines = (data.balances ?? []).map((item) => {
        const unit = item.currency === "USD" ? "$" : "¥";
        return `${unit}${item.total}（充值 ${unit}${item.toppedUp} · 赠金 ${unit}${item.granted}）`;
      });
      const prefix = data.available === false ? "余额不足 · " : "";
      setBalanceText(lines.length ? prefix + lines.join("；") : "没有查到余额");
    } catch (err) {
      setBalanceText(err instanceof Error ? err.message : "查询余额失败");
    } finally {
      setBalanceBusy(false);
    }
  }

  function startNewChat() {
    abortRef.current?.abort();
    setPending(false);
    setActiveId(newId());
    setMessages([]);
    setInput("");
    setAttachments([]);
    setError("");
    setSidebarOpen(false);
    inputRef.current?.focus();
  }

  function openChat(chat: Conversation) {
    if (chat.id === activeId) {
      setSidebarOpen(false);
      return;
    }
    abortRef.current?.abort();
    setPending(false);
    setActiveId(chat.id);
    setMessages(chat.messages);
    setInput("");
    setAttachments([]);
    setError("");
    setSidebarOpen(false);
  }

  async function addFiles(list: FileList | File[] | null | undefined) {
    const files = list ? Array.from(list) : [];
    if (!files.length || pending || uploading) return;
    const room = Math.max(0, MAX_DEEPSEEK_ATTACHMENTS - attachments.length);
    if (room <= 0) {
      setError(`最多 ${MAX_DEEPSEEK_ATTACHMENTS} 个文件`);
      return;
    }
    setError("");
    setUploading(true);
    try {
      const added: DeepseekAttachment[] = [];
      for (const file of files.slice(0, room)) {
        try {
          added.push(await uploadDeepseekFile(file));
        } catch (err) {
          setError(err instanceof Error ? err.message : "上传失败");
        }
      }
      if (added.length) setAttachments((cur) => [...cur, ...added].slice(0, MAX_DEEPSEEK_ATTACHMENTS));
      if (files.length > room) setError(`最多 ${MAX_DEEPSEEK_ATTACHMENTS} 个文件`);
    } finally {
      setUploading(false);
    }
  }

  function removeChat(id: string) {
    setChats((cur) => {
      const next = cur.filter((item) => item.id !== id);
      saveChats(next);
      return next;
    });
    if (id === activeId) startNewChat();
  }

  async function send() {
    if (!canSend) return;
    const text = input.trim();
    const files = attachments;
    if (!text && !files.length) return;
    const nextMessages: ChatItem[] = [
      ...messages,
      { role: "user", content: text, attachments: files.length ? files : undefined },
    ];
    setInput("");
    setAttachments([]);
    setError("");
    setPending(true);
    setMessages([...nextMessages, { role: "assistant", content: "", pending: true }]);

    const ac = new AbortController();
    abortRef.current = ac;
    let gotDelta = false;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      if (!gotDelta) {
        timedOut = true;
        ac.abort();
      }
    }, 120_000);

    try {
      const result = await chatDeepseek({
        messages: forApi(nextMessages),
        thinking,
        search,
        effort,
        signal: ac.signal,
        onDelta: (state) => {
          gotDelta = true;
          window.clearTimeout(timeout);
          setMessages([
            ...nextMessages,
            {
              role: "assistant",
              content: state.content,
              reasoning: state.replyReasoning,
              displayReasoning: state.reasoning,
              serverToolCalls: state.serverToolCalls,
              sources: state.sources,
              status: state.status,
              pending: true,
            },
          ]);
        },
      });
      window.clearTimeout(timeout);
      setMessages([
        ...nextMessages,
        {
          role: "assistant",
          content: result.content,
          reasoning: result.replyReasoning,
          displayReasoning: result.reasoning,
          serverToolCalls: result.serverToolCalls,
          sources: result.sources,
        },
      ]);
    } catch (err) {
      window.clearTimeout(timeout);
      if (ac.signal.aborted) {
        setMessages((cur) =>
          cur.map((item, i) =>
            i === cur.length - 1 && item.role === "assistant"
              ? { ...item, pending: false, content: item.content || "（已停止）" }
              : item,
          ),
        );
        if (!gotDelta) {
          setError(timedOut ? "等了 120 秒还没出字。深度思考加联网会更慢，请再试一次。" : "");
        }
        return;
      }
      setError(err instanceof Error ? err.message : "请求失败");
      setMessages((cur) => {
        const last = cur[cur.length - 1];
        if (last?.role === "assistant" && (last.content || last.displayReasoning || last.sources?.length)) {
          return cur.map((item, i) => (i === cur.length - 1 ? { ...item, pending: false } : item));
        }
        return nextMessages;
      });
    } finally {
      window.clearTimeout(timeout);
      abortRef.current = null;
      setPending(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void addFiles(e.dataTransfer.files);
  }

  const sidebar = (
    <aside className="flex h-full w-[260px] shrink-0 flex-col bg-[#f9f9f9] px-3 py-3">
      <div className="mb-3 flex items-center justify-between px-1">
        <Link href="/" className="text-[15px] font-semibold tracking-tight text-[#4d6bfe]">
          deepseek
        </Link>
        <Link href="/" className="text-xs text-[#8b8b8b] hover:text-[#1a1a1a]">
          工具箱
        </Link>
      </div>
      <button
        type="button"
        onClick={startNewChat}
        className="mb-4 flex h-10 items-center gap-2 rounded-xl bg-white px-3 text-sm text-[#1a1a1a] shadow-[0_0_0_1px_rgba(0,0,0,0.06)] hover:bg-[#f3f4f6]"
      >
        <span className="text-base leading-none">＋</span>
        开启新对话
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.length === 0 ? (
          <p className="px-2 text-xs text-[#b0b0b0]">还没有对话</p>
        ) : (
          groups.map((group) => (
            <div key={group.label} className="mb-3">
              <p className="px-2 pb-1 text-xs text-[#b0b0b0]">{group.label}</p>
              {group.items.map((chat) => (
                <div
                  key={chat.id}
                  className={`group flex items-center rounded-lg ${
                    chat.id === activeId ? "bg-[#e8eefc]" : "hover:bg-[#f0f0f0]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openChat(chat)}
                    className="min-w-0 flex-1 truncate px-2 py-2 text-left text-[13px] text-[#333]"
                  >
                    {chat.title}
                  </button>
                  <button
                    type="button"
                    aria-label={`删除 ${chat.title}`}
                    onClick={() => removeChat(chat.id)}
                    className="mr-1 hidden h-6 w-6 rounded text-[#999] hover:bg-white group-hover:block"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
      <div className="mt-2 border-t border-[#ececec] px-1 pb-12 pt-2">
        <button
          type="button"
          onClick={() => void loadBalance()}
          disabled={balanceBusy}
          className="text-left text-[13px] text-[#4d6bfe] hover:underline disabled:text-[#b0b0b0]"
        >
          {balanceBusy ? "正在查询余额…" : "查询余额"}
        </button>
        {balanceText ? <p className="mt-1 text-[12px] leading-5 text-[#666]">{balanceText}</p> : null}
      </div>
    </aside>
  );

  return (
    <div className="ds-chat fixed inset-0 z-40 flex bg-white text-[#1a1a1a]">
      <div className="hidden md:block">{sidebar}</div>
      {sidebarOpen ? (
        <div className="absolute inset-0 z-10 flex md:hidden">
          {sidebar}
          <button type="button" className="flex-1 bg-black/20" aria-label="关闭侧栏" onClick={() => setSidebarOpen(false)} />
        </div>
      ) : null}

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center gap-2 border-b border-[#f0f0f0] px-3 md:hidden">
          <button type="button" className="rounded-lg px-2 py-1 text-sm text-[#555]" onClick={() => setSidebarOpen(true)}>
            对话
          </button>
          <span className="truncate text-sm font-medium">{messages.length ? titleOf(messages) : "新对话"}</span>
        </header>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <p className="text-[28px] font-semibold tracking-tight text-[#4d6bfe]">deepseek</p>
              <p className="mt-3 text-[22px] font-medium">今天有什么可以帮到你？</p>
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6 px-4 py-8">
              {messages.map((item, i) => (
                <Bubble key={`${item.role}-${i}`} item={item} waitSec={item.pending ? waitSec : 0} />
              ))}
            </div>
          )}
        </div>

        <div className="px-4 pb-4 pt-2">
          <div className="mx-auto w-full max-w-[780px]">
            {error ? <p className="mb-2 text-sm text-red-600">{error}</p> : null}
            {overLimit ? <p className="mb-2 text-sm text-red-600">超出字数上限，请缩短后再发。</p> : null}
            <div
              className={`rounded-[24px] border bg-white px-4 pb-3 pt-3 shadow-[0_8px_24px_rgba(0,0,0,0.04)] ${
                dragging ? "border-[#4d6bfe]" : "border-[#e6e6e6]"
              }`}
              onDragEnter={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              {attachments.length ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {attachments.map((file) => (
                    <span
                      key={file.fileId}
                      className="flex max-w-48 items-center gap-1 rounded-full bg-[#f4f4f4] px-2.5 py-1 text-[12px] text-[#444]"
                    >
                      <span className="truncate">{file.name}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${file.name}`}
                        className="text-[#999]"
                        onClick={() => setAttachments((cur) => cur.filter((item) => item.fileId !== file.fileId))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                rows={1}
                placeholder="给 DeepSeek 发送消息，或把文件拖进来"
                className="max-h-[180px] w-full resize-none bg-transparent text-[15px] leading-6 outline-none placeholder:text-[#b0b0b0]"
              />
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                accept=".jpg,.jpeg,.png,.gif,.webp,.pdf,.doc,.docx,.ppt,.pptx,.txt,.md,.csv,.json,.xlsx,.xls,.epub,.mobi,.py,.ts,.js,.html,.xml,.yml,.yaml,.log"
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  disabled={pending || uploading || attachments.length >= MAX_DEEPSEEK_ATTACHMENTS}
                  onClick={() => fileRef.current?.click()}
                  className="rounded-full bg-[#f4f4f4] px-3 py-1 text-[13px] text-[#666] disabled:text-[#bbb]"
                >
                  {uploading ? "正在上传…" : "上传文件"}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setThinking((value) => !value)}
                  className={`rounded-full px-3 py-1 text-[13px] ${
                    thinking ? "bg-[#eef2ff] text-[#4d6bfe]" : "bg-[#f4f4f4] text-[#666]"
                  }`}
                >
                  深度思考
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setSearch((value) => !value)}
                  className={`rounded-full px-3 py-1 text-[13px] ${
                    search ? "bg-[#eef2ff] text-[#4d6bfe]" : "bg-[#f4f4f4] text-[#666]"
                  }`}
                >
                  联网搜索
                </button>
                {thinking ? (
                  <select
                    value={effort}
                    disabled={pending}
                    onChange={(e) => setEffort(e.target.value as DeepseekEffort)}
                    className="rounded-full border-0 bg-transparent text-[13px] text-[#888] outline-none"
                  >
                    {DEEPSEEK_EFFORTS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                ) : null}
                <div className="ml-auto">
                  {pending ? (
                    <button
                      type="button"
                      aria-label="停止"
                      onClick={() => abortRef.current?.abort()}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4d6bfe] text-white"
                    >
                      <span className="h-2.5 w-2.5 rounded-[2px] bg-white" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label="发送"
                      disabled={!canSend}
                      onClick={() => void send()}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4d6bfe] text-white disabled:bg-[#d6d6d6]"
                    >
                      <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
                        <path
                          d="M8 12.5V3.5M8 3.5 4.5 7M8 3.5 11.5 7"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
            <p className="mt-2 text-center text-[11px] text-[#c0c0c0]">内容由 AI 生成，请仔细甄别</p>
          </div>
        </div>
      </section>
    </div>
  );
}
