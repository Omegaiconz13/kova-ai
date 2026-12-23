/**
 * LLMs emit LaTeX with `\(...\)` / `\[...\]` delimiters, but remark-math only
 * parses dollar-delimited math. Single-dollar parsing is disabled in the
 * renderer (finance text like "from $150 to $120" would become a formula), so
 * everything is normalized to the `$$` forms remark-math still accepts:
 * `\(x\)` → inline `$$x$$`, `\[x\]` → display block. Fenced/inline code is
 * left untouched, including a trailing fence left unclosed mid-stream.
 */

// Fences begin on their own line; inline code uses matching backtick runs.
const CODE_START = /^ {0,3}(`{3,}[^`\n]*|~{3,}[^\n]*)(?:\n|$)|`+/gm;

function findClosingDelimiter(segment: string, from: number, close: string): number {
  for (let i = from; i < segment.length; i += 1) {
    if (segment[i] !== "\\") continue;
    if (segment[i + 1] === "\\") {
      i += 1;
      continue;
    }
    if (segment.startsWith(close, i)) return i;
  }
  return -1;
}

function normalizeSegment(segment: string): string {
  let out = "";
  let i = 0;
  while (i < segment.length) {
    if (segment.startsWith("$$", i)) {
      const end = segment.indexOf("$$", i + 2);
      if (end === -1) {
        out += segment.slice(i);
        break;
      }
      out += segment.slice(i, end + 2);
      i = end + 2;
      continue;
    }
    if (segment[i] === "\\") {
      const next = segment[i + 1];
      if (next === "\\") {
        out += "\\\\";
        i += 2;
        continue;
      }
      if (next === "[" || next === "(") {
        const close = next === "[" ? "\\]" : "\\)";
        const end = findClosingDelimiter(segment, i + 2, close);
        if (end !== -1) {
          const expr = segment.slice(i + 2, end).trim();
          out += next === "[" ? `\n\n$$\n${expr}\n$$\n\n` : `$$${expr}$$`;
          i = end + 2;
          continue;
        }
      }
    }
    out += segment[i];
    i += 1;
  }
  return out;
}

export function normalizeMathDelimiters(content: string): string {
  const starts = new RegExp(CODE_START.source, CODE_START.flags);
  const parts: string[] = [];
  let textStart = 0;
  let start: RegExpExecArray | null;

  while ((start = starts.exec(content)) !== null) {
    const fence = start[1] ? /^(`{3,}|~{3,})/.exec(start[1]) : null;
    let codeEnd: number;
    if (fence) {
      // A shorter run or backticks inside a code line cannot close a fence.
      const closing = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*\\r?$`, "gm");
      closing.lastIndex = starts.lastIndex;
      const end = closing.exec(content);
      codeEnd = end ? end.index + end[0].length : content.length;
    } else {
      const runs = /`+/g;
      runs.lastIndex = starts.lastIndex;
      let end: RegExpExecArray | null;
      do {
        end = runs.exec(content);
      } while (end && end[0].length !== start[0].length);
      // An unmatched inline delimiter is prose, unlike a streaming fence.
      if (!end) continue;
      codeEnd = end.index + end[0].length;
    }
    parts.push(normalizeSegment(content.slice(textStart, start.index)));
    parts.push(content.slice(start.index, codeEnd));
    textStart = codeEnd;
    starts.lastIndex = codeEnd;
  }
  parts.push(normalizeSegment(content.slice(textStart)));
  return parts.join("");
}
