const MARKS = ["\n\n", "\n", "。", "！", "？", ".", "!", "?", "；", ";", "，", ",", " "];

function findCut(text: string, max: number) {
  const window = text.slice(0, max);
  const min = Math.floor(max * 0.5);
  for (const mark of MARKS) {
    const at = window.lastIndexOf(mark);
    if (at >= min) return at + mark.length;
  }
  return max;
}

export function splitTranslateText(text: string, max: number) {
  const source = text.trim();
  if (!source) return [];
  if (source.length <= max) return [source];

  const parts: string[] = [];
  let buf = "";

  function flush() {
    const piece = buf.trim();
    if (piece) parts.push(piece);
    buf = "";
  }

  for (const block of source.split(/(\n+)/)) {
    if (!block) continue;
    if (buf.length + block.length <= max) {
      buf += block;
      continue;
    }
    if (buf.trim()) flush();
    let rest = block.trim();
    while (rest.length > max) {
      const cut = findCut(rest, max);
      const piece = rest.slice(0, cut).trim();
      if (piece) parts.push(piece);
      rest = rest.slice(cut).trim();
    }
    buf = rest;
  }
  flush();
  return parts;
}
