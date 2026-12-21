"use client";

import { DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { btnClass, fieldClass, primaryBtnClass, selectClass } from "@/lib/styles";

type ShelfFile = {
  key: string;
  name: string;
  size: number;
  expiresAt: number;
  uploadedAt: string;
  kind?: "file" | "text";
};

const SMALL_MAX = 20 * 1024 * 1024;
const LARGE_MAX = 200 * 1024 * 1024;
const TEXT_MAX = 200_000;

const HOURS = [
  { value: 1, label: "1 小时" },
  { value: 6, label: "6 小时" },
  { value: 24, label: "1 天" },
  { value: 72, label: "3 天" },
  { value: 168, label: "7 天" },
];

function formatSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function formatWhen(sec: number) {
  return new Date(sec * 1000).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Shanghai",
  });
}

function isText(file: ShelfFile) {
  return file.kind === "text" || file.name.toLowerCase().endsWith(".txt");
}

function textName() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `文本-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`;
}

export default function ShelfPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const largeRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLTextAreaElement>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [files, setFiles] = useState<ShelfFile[]>([]);
  const [hours, setHours] = useState(24);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<{ key: string; text: string } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const res = await fetch("/api/shelf");
    const data = (await res.json()) as { configured?: boolean; files?: ShelfFile[]; error?: string };
    if (!res.ok) throw new Error(data.error || "读取失败");
    setConfigured(Boolean(data.configured));
    setFiles(data.files ?? []);
  }, []);

  useEffect(() => {
    void load().catch((err: unknown) => setError(err instanceof Error ? err.message : "读取失败"));
  }, [load]);

  async function upload(list: FileList | File[], kind: "file" | "text" = "file") {
    const batch = [...list];
    if (!batch.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      for (const file of batch) {
        if (file.size > SMALL_MAX) {
          throw new Error(`「${file.name}」超过 20MB，请用「上传大文件」。`);
        }
        const body = new FormData();
        body.set("file", file);
        body.set("hours", String(hours));
        body.set("kind", kind);
        const res = await fetch("/api/shelf", { method: "POST", body });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || `${file.name} 上传失败`);
      }
      if (kind === "text") {
        setNote("");
        setNotice("文本已放上文件架，可以复制，分享链接打开也是这段文本。");
      } else {
        setNotice(batch.length === 1 ? "已放上文件架" : `已放上 ${batch.length} 个文件`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setBusy(false);
    }
  }

  async function uploadLarge(list: FileList | File[]) {
    const batch = [...list];
    if (!batch.length) return;
    const oversized = batch.find((file) => file.size > LARGE_MAX);
    if (oversized) {
      setError(`「${oversized.name}」超过 200MB。`);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      for (const file of batch) {
        setNotice(`正在直传 ${file.name}…`);
        const start = await fetch("/api/shelf/direct", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: file.name,
            size: file.size,
            contentType: file.type || "application/octet-stream",
            hours,
          }),
        });
        const ticket = (await start.json()) as {
          key?: string;
          url?: string;
          headers?: Record<string, string>;
          error?: string;
        };
        if (!start.ok || !ticket.url || !ticket.key || !ticket.headers) {
          throw new Error(ticket.error || `${file.name} 没能开始上传`);
        }
        let put: Response;
        try {
          put = await fetch(ticket.url, { method: "PUT", headers: ticket.headers, body: file });
        } catch {
          throw new Error("大文件没能直接传到 OSS。请在 flyntpan 的跨域规则里允许这个网站 PUT，并允许请求头 Content-Type 和 x-oss-object-acl。");
        }
        if (!put.ok) {
          throw new Error(`「${file.name}」直传失败（${put.status}）。请检查 OSS 跨域是否允许 PUT。`);
        }
        const done = await fetch("/api/shelf/direct", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: ticket.key }),
        });
        const saved = (await done.json()) as { error?: string };
        if (!done.ok) throw new Error(saved.error || `${file.name} 登记失败`);
      }
      setNotice(batch.length === 1 ? "大文件已放上文件架" : `已放上 ${batch.length} 个大文件`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function saveNote() {
    const text = note.replace(/\r\n/g, "\n");
    if (!text.trim()) {
      setError("先贴上要保存的文本。");
      return;
    }
    if (text.length > TEXT_MAX) {
      setError("文本超过 20 万字。");
      return;
    }
    const file = new File([text], textName(), { type: "text/plain" });
    await upload([file], "text");
  }

  async function shareUrl(key: string) {
    const res = await fetch("/api/shelf/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const data = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !data.url) throw new Error(data.error || "生成链接失败");
    return data.url;
  }

  async function copyShare(file: ShelfFile) {
    setError("");
    setNotice("");
    try {
      const url = await shareUrl(file.key);
      await navigator.clipboard.writeText(url);
      setNotice(
        isText(file)
          ? "分享链接已复制。对方不用登录，打开就能看到文本并复制，到期后打不开。"
          : "分享链接已复制。对方不用登录，到期后打不开。",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "复制失败");
    }
  }

  async function copyText(file: ShelfFile) {
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/shelf/text?key=${encodeURIComponent(file.key)}`);
      const data = (await res.json()) as { text?: string; error?: string };
      if (!res.ok || typeof data.text !== "string") throw new Error(data.error || "读取文本失败");
      setPreview({ key: file.key, text: data.text });
      try {
        await navigator.clipboard.writeText(data.text);
        setNotice("文本已复制。");
      } catch {
        setNotice("浏览器没能自动复制。下面的文本已经选好，按 Ctrl+C 即可。");
        window.setTimeout(() => previewRef.current?.select(), 0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "复制失败");
    }
  }

  async function download(key: string) {
    setError("");
    try {
      const url = await shareUrl(key);
      window.open(url, "_blank", "noopener");
    } catch (err) {
      setError(err instanceof Error ? err.message : "下载失败");
    }
  }

  async function remove(file: ShelfFile) {
    if (!window.confirm(`删除「${file.name}」？分享链接也会失效。`)) return;
    setError("");
    setNotice("");
    const res = await fetch("/api/shelf", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: file.key }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error || "删除失败");
      return;
    }
    setFiles((cur) => cur.filter((item) => item.key !== file.key));
    setPreview((cur) => (cur?.key === file.key ? null : cur));
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (busy || configured === false) return;
    const dropped = [...e.dataTransfer.files];
    const small = dropped.filter((file) => file.size <= SMALL_MAX);
    const large = dropped.filter((file) => file.size > SMALL_MAX);
    void (async () => {
      if (small.length) await upload(small);
      if (large.length) await uploadLarge(large);
    })();
  }

  const locked = busy || configured === false;

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">临时文件架</h1>
      <p className="mt-1 text-sm text-zinc-500">
        文件放在 OSS 的 flyntpan。20MB 以内经服务器上传，更大的文件由浏览器直接传到 OSS，单个不超过 200MB。文本贴在下面，到期后分享链接失效。
      </p>

      {configured === false ? (
        <p className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          还没配文件架的 OSS。需要 OSS_ACCESS_KEY_ID、OSS_ACCESS_KEY_SECRET、OSS_SHELF_BUCKET、OSS_SHELF_REGION。
        </p>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <label className="text-sm text-zinc-600" htmlFor="shelf-hours">
          保留
        </label>
        <select
          id="shelf-hours"
          className={selectClass}
          value={hours}
          disabled={locked}
          onChange={(e) => setHours(Number(e.target.value))}
        >
          {HOURS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <button type="button" className={primaryBtnClass} disabled={locked} onClick={() => inputRef.current?.click()}>
          {busy ? "上传中…" : "选择文件"}
        </button>
        <button type="button" className={btnClass} disabled={locked} onClick={() => largeRef.current?.click()}>
          上传大文件
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = e.target.files;
            if (picked?.length) void upload(picked);
            e.target.value = "";
          }}
        />
        <input
          ref={largeRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = e.target.files;
            if (picked?.length) void uploadLarge(picked);
            e.target.value = "";
          }}
        />
      </div>

      <div
        className={`mt-3 rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-zinc-500 ${
          dragging ? "border-teal-700 bg-teal-50" : "border-zinc-300"
        }`}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        把文件拖进来。20MB 以内走服务器，更大的直接传到 OSS，单个不超过 200MB。
      </div>

      <div className="mt-5">
        <label className="text-sm text-zinc-600" htmlFor="shelf-note">
          粘贴文本
        </label>
        <textarea
          id="shelf-note"
          className={`${fieldClass} mt-2 min-h-36 resize-y`}
          value={note}
          disabled={locked}
          placeholder="把要暂存的文字贴在这里"
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className={primaryBtnClass} disabled={locked || !note.trim()} onClick={() => void saveNote()}>
            放到文件架
          </button>
          <button
            type="button"
            className={btnClass}
            disabled={!note}
            onClick={() => {
              void navigator.clipboard.writeText(note).then(
                () => {
                  setError("");
                  setNotice("框里的文本已复制。");
                },
                () => setError("复制失败"),
              );
            }}
          >
            复制框里的文本
          </button>
          <span className="text-xs text-zinc-400">{note.length} 字，最多 20 万字</span>
        </div>
      </div>

      {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
      {notice ? <p className="mt-3 text-sm text-teal-800">{notice}</p> : null}

      <ul className="mt-6 divide-y divide-zinc-200 rounded-2xl border border-zinc-200">
        {files.length === 0 ? (
          <li className="px-4 py-6 text-sm text-zinc-500">文件架是空的。</li>
        ) : (
          files.map((file) => (
            <li key={file.key} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{file.name}</p>
                  <p className="text-xs text-zinc-500">
                    {isText(file) ? "文本" : "文件"} · {formatSize(file.size)} · {formatWhen(file.expiresAt)} 到期
                  </p>
                </div>
                {isText(file) ? (
                  <button type="button" className={btnClass} onClick={() => void copyText(file)}>
                    复制文本
                  </button>
                ) : null}
                <button type="button" className={btnClass} onClick={() => void download(file.key)}>
                  {isText(file) ? "打开" : "下载"}
                </button>
                <button type="button" className={btnClass} onClick={() => void copyShare(file)}>
                  复制分享链接
                </button>
                <button type="button" className={btnClass} onClick={() => void remove(file)}>
                  删除
                </button>
              </div>
              {preview?.key === file.key ? (
                <textarea
                  ref={previewRef}
                  readOnly
                  className={`${fieldClass} mt-3 min-h-28 resize-y bg-zinc-50`}
                  value={preview.text}
                  onFocus={(e) => e.currentTarget.select()}
                />
              ) : null}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
