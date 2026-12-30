export function shellQuoteArg(value: string): string {
  if (/^[A-Za-z0-9._/@:-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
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
}

export function buildResumePrompt(opts: ResumePromptOptions): string {
  const quotedKey = shellQuoteArg(opts.key);
  if (opts.hasCtx) {
    const cmd = formatCodeSpan(`npx ctxbin ctx load ${quotedKey}`);
    return `Run ${cmd} and continue from # next.`;
  }
  const branchLabel = collapseLine(opts.branch || opts.key);
  const cleanedDesc = opts.desc ? collapseLine(opts.desc) : "";
  const descPart = cleanedDesc ? ` (${cleanedDesc})` : "";
  const cmd = formatCodeSpan(`npx ctxbin branch load ${quotedKey}`);
  return `Continue work on branch ${branchLabel}${descPart}. Run ${cmd} for branch details.`;
}
