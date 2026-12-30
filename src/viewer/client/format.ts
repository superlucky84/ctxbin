export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatShortDate(iso?: string): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function extractProject(key: string): string {
  const firstSlash = key.indexOf("/");
  if (firstSlash <= 0 || firstSlash === key.length - 1) return "";
  if (key.startsWith("@")) {
    const scope = key.slice(1, firstSlash);
    if (!scope) return "";
    const secondSlash = key.indexOf("/", firstSlash + 1);
    if (secondSlash <= firstSlash + 1 || secondSlash === key.length - 1) return "";
    return key.slice(0, secondSlash);
  }
  return key.slice(0, firstSlash);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.className = "sr-copy-input";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
