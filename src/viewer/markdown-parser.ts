export type InlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "link"; label: string; href: string };

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "code"; lang: string; value: string }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "table"; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "hr" };

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseInline(input: string, depth = 0): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  let textBuf = "";

  const flushText = () => {
    if (textBuf) {
      nodes.push({ type: "text", value: textBuf });
      textBuf = "";
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Escaped markdown punctuation
    if (ch === "\\" && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!|]/.test(input[i + 1])) {
      textBuf += input[i + 1];
      i += 2;
      continue;
    }

    // Inline code span
    if (ch === "`") {
      const end = input.indexOf("`", i + 1);
      if (end !== -1 && end > i + 1) {
        flushText();
        nodes.push({ type: "code", value: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Link [label](url)
    if (ch === "[") {
      const closeBracket = input.indexOf("]", i + 1);
      if (closeBracket !== -1 && input[closeBracket + 1] === "(") {
        const closeParen = input.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const rawHref = input.slice(closeBracket + 2, closeParen).trim();
          flushText();
          if (isSafeHttpUrl(rawHref)) {
            nodes.push({ type: "link", label: label || rawHref, href: rawHref });
          } else {
            // Degrade unsafe or non-http(s) URLs to literal plain text
            nodes.push({ type: "text", value: label || rawHref });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if (depth < 4 && (input.startsWith("**", i) || input.startsWith("__", i))) {
      const delim = input.slice(i, i + 2);
      const end = input.indexOf(delim, i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        nodes.push({
          type: "strong",
          children: parseInline(input.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._ (avoid intraword snake_case underscores)
    if (depth < 4 && (ch === "*" || ch === "_")) {
      const prevChar = i > 0 ? input[i - 1] : "";
      if (ch === "_" && /\w/.test(prevChar)) {
        textBuf += ch;
        i += 1;
        continue;
      }
      const end = input.indexOf(ch, i + 1);
      const nextChar = end !== -1 && end + 1 < input.length ? input[end + 1] : "";
      if (
        end !== -1 &&
        end > i + 1 &&
        input[i + 1] !== " " &&
        input[end - 1] !== " " &&
        !(ch === "_" && /\w/.test(nextChar))
      ) {
        flushText();
        nodes.push({
          type: "em",
          children: parseInline(input.slice(i + 1, end), depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return nodes;
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function matchFenceStart(line: string): { marker: string; lang: string } | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)/);
  if (!m) return null;
  return { marker: m[1][0], lang: m[2] ?? "" };
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (!line.trim()) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (matchFenceStart(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (/^\s{0,3}[-*+]\s+/.test(line)) return true;
  if (/^\s{0,3}\d+\.\s+/.test(line)) return true;
  if (line.includes("|") && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) return true;
  return false;
}

const MAX_BLOCKQUOTE_DEPTH = 8;

export function parseMarkdown(source: string, depth = 0): BlockNode[] {
  const normalized = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = matchFenceStart(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s{0,3}${fence.marker}{3,}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang: fence.lang, value: codeLines.join("\n") });
      continue;
    }

    // Heading
    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, children: parseInline(headingMatch[2]) });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i += 1;
      }
      const inner = quoteLines.join("\n");
      const quoteBlocks: BlockNode[] =
        depth < MAX_BLOCKQUOTE_DEPTH
          ? parseMarkdown(inner, depth + 1)
          : [{ type: "paragraph", children: parseInline(inner.replace(/\n+/g, " ").trim()) }];
      blocks.push({ type: "blockquote", blocks: quoteBlocks });
      continue;
    }

    // Pipe table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      const colCount = headerCells.length;
      i += 2;
      const rows: InlineNode[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const rawCells = splitTableRow(lines[i]);
        const padded: InlineNode[][] = [];
        for (let c = 0; c < colCount; c += 1) {
          padded.push(parseInline(rawCells[c] ?? ""));
        }
        rows.push(padded);
        i += 1;
      }
      blocks.push({
        type: "table",
        headers: headerCells.map((h) => parseInline(h)),
        rows,
      });
      continue;
    }

    // Unordered list
    if (/^\s{0,3}[-*+]\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^\s{0,3}[-*+]\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s{0,3}[-*+]\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s{0,3}\d+\.\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^\s{0,3}\d+\.\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\s{0,3}\d+\.\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", children: parseInline(paraLines.join(" ")) });
  }

  return blocks;
}
