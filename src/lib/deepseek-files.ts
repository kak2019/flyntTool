const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp"]);
const DOC_EXTS = new Set(["pdf", "doc", "docx", "ppt", "pptx"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "rb",
  "php",
  "sh",
  "yml",
  "yaml",
  "toml",
  "ini",
  "log",
  "sql",
  "xlsx",
  "xls",
  "epub",
  "mobi",
]);

export type DeepseekUploadPlan = {
  purpose: "user_data" | "rich_layout_recognition";
  kind: "image" | "file";
  maxBytes: number;
};

function extOf(name: string) {
  const base = name.split(/[/\\]/).pop() || "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function planDeepseekUpload(name: string, type: string): DeepseekUploadPlan | null {
  const ext = extOf(name);
  if (IMAGE_EXTS.has(ext) || ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(type)) {
    return { purpose: "user_data", kind: "image", maxBytes: 64 * 1024 * 1024 };
  }
  if (DOC_EXTS.has(ext)) {
    return { purpose: "rich_layout_recognition", kind: "file", maxBytes: 100 * 1024 * 1024 };
  }
  if (TEXT_EXTS.has(ext) || type.startsWith("text/")) {
    return { purpose: "user_data", kind: "file", maxBytes: 32 * 1024 * 1024 };
  }
  return null;
}
