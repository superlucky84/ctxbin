export type ResumeLang = "en" | "ko";

export function shellQuoteArg(value: string): string {
  if (/^[A-Za-z0-9._/@:-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function detectResumeLang(locale?: string | readonly string[] | null): ResumeLang {
  let primary: string | undefined;
  if (typeof locale === "string") {
    primary = locale;
  } else if (Array.isArray(locale)) {
    primary = locale.find((item) => typeof item === "string" && item.trim().length > 0);
  } else if (locale === undefined && typeof globalThis !== "undefined") {
    const nav = (globalThis as { navigator?: { languages?: readonly string[]; language?: string } })
      .navigator;
    if (nav) {
      primary =
        (Array.isArray(nav.languages) &&
          nav.languages.find((item) => typeof item === "string" && item.trim().length > 0)) ||
        nav.language;
    }
  }
  if (!primary) return "en";
  return /^ko(?:[-_]|$)/i.test(primary.trim()) ? "ko" : "en";
}

function formatCodeSpan(code: string): string {
  let longest = 0;
  let run = 0;
  for (let i = 0; i < code.length; i += 1) {
    if (code[i] === "`") {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  const fence = "`".repeat(longest + 1);
  const pad = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${fence}${pad}${code}${pad}${fence}`;
}

function collapseLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

export interface ResumePromptOptions {
  key: string;
  hasCtx: boolean;
  branch?: string;
  desc?: string;
  lang?: ResumeLang;
}

export function buildResumePrompt(opts: ResumePromptOptions): string {
  const quotedKey = shellQuoteArg(opts.key);
  const lang = opts.lang ?? "en";

  if (opts.hasCtx) {
    const cmd = formatCodeSpan(`npx ctxbin ctx load ${quotedKey}`);
    if (lang === "ko") {
      return `${cmd} 실행해서 컨텍스트 불러오고 # next부터 이어서 작업해줘.`;
    }
    return `Run ${cmd} and continue from # next.`;
  }

  const branchLabel = collapseLine(opts.branch || opts.key);
  const cleanedDesc = opts.desc ? collapseLine(opts.desc) : "";
  const descPart = cleanedDesc ? ` (${cleanedDesc})` : "";
  const cmd = formatCodeSpan(`npx ctxbin branch load ${quotedKey}`);
  if (lang === "ko") {
    return `${branchLabel}${descPart} 브랜치 작업 이어서 진행해줘. (${cmd}로 브랜치 상세 확인)`;
  }
  return `Continue work on branch ${branchLabel}${descPart}. Run ${cmd} for branch details.`;
}
