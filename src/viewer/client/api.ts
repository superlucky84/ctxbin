import type {
  ViewerBranchDeleteResponse,
  ViewerBranchMutationResponse,
  ViewerBranchStatus,
  ViewerBranchesResponse,
  ViewerCtxListResponse,
  ViewerDeleteResponse,
  ViewerErrorBody,
  ViewerGitStatusResponse,
  ViewerInfo,
  ViewerKeysResponse,
  ViewerSkillItemResponse,
  ViewerTextItemResponse,
} from "../shared";

export class ViewerClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getSessionToken(): string {
  const meta = document.querySelector('meta[name="ctxbin-token"]');
  return meta?.getAttribute("content") ?? "";
}

async function requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    "X-Ctxbin-Token": getSessionToken(),
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new ViewerClientError(res.status, "IO", `unexpected response (${res.status})`);
  }

  if (!res.ok) {
    const errBody = data as Partial<ViewerErrorBody>;
    const code = errBody?.error?.code ?? "IO";
    const message = errBody?.error?.message ?? `request failed (${res.status})`;
    throw new ViewerClientError(res.status, code, message);
  }

  return data as T;
}

export function fetchInfo(): Promise<ViewerInfo> {
  return requestJson<ViewerInfo>("GET", "/api/info");
}

export function fetchGitStatus(): Promise<ViewerGitStatusResponse> {
  return requestJson<ViewerGitStatusResponse>("GET", "/api/branches/git-status");
}

export function fetchBranches(opts?: {
  project?: string;
  status?: ViewerBranchStatus;
}): Promise<ViewerBranchesResponse> {
  const params = new URLSearchParams();
  if (opts?.project) params.set("project", opts.project);
  if (opts?.status) params.set("status", opts.status);
  const qs = params.toString();
  return requestJson<ViewerBranchesResponse>("GET", `/api/branches${qs ? `?${qs}` : ""}`);
}

export function saveBranchApi(payload: {
  key: string;
  desc: string;
  status?: ViewerBranchStatus;
  by?: string;
}): Promise<ViewerBranchMutationResponse> {
  return requestJson<ViewerBranchMutationResponse>("POST", "/api/branches", payload);
}

export function markBranchDoneApi(payload: {
  key: string;
  desc?: string;
  by?: string;
}): Promise<ViewerBranchMutationResponse> {
  return requestJson<ViewerBranchMutationResponse>("POST", "/api/branches/done", payload);
}

export function deleteBranchApi(
  key: string,
  withCtx: boolean
): Promise<ViewerBranchDeleteResponse> {
  const params = new URLSearchParams({ key });
  if (withCtx) params.set("withCtx", "1");
  return requestJson<ViewerBranchDeleteResponse>("DELETE", `/api/branches?${params.toString()}`);
}

export function fetchCtxList(): Promise<ViewerCtxListResponse> {
  return requestJson<ViewerCtxListResponse>("GET", "/api/ctx");
}

export function fetchCtxItem(key: string): Promise<ViewerTextItemResponse> {
  const params = new URLSearchParams({ key });
  return requestJson<ViewerTextItemResponse>("GET", `/api/ctx/item?${params.toString()}`);
}

export function saveCtxItem(payload: {
  key: string;
  body: string;
  by?: string;
  raw?: boolean;
}): Promise<ViewerTextItemResponse> {
  return requestJson<ViewerTextItemResponse>("PUT", "/api/ctx/item", payload);
}

export function deleteCtxItem(key: string): Promise<ViewerDeleteResponse> {
  const params = new URLSearchParams({ key });
  return requestJson<ViewerDeleteResponse>("DELETE", `/api/ctx/item?${params.toString()}`);
}

export function fetchSkillList(): Promise<ViewerKeysResponse> {
  return requestJson<ViewerKeysResponse>("GET", "/api/skills");
}

export function fetchSkillItem(key: string): Promise<ViewerSkillItemResponse> {
  const params = new URLSearchParams({ key });
  return requestJson<ViewerSkillItemResponse>("GET", `/api/skills/item?${params.toString()}`);
}

export function fetchAgentList(): Promise<ViewerKeysResponse> {
  return requestJson<ViewerKeysResponse>("GET", "/api/agents");
}

export function fetchAgentItem(key: string): Promise<ViewerTextItemResponse> {
  const params = new URLSearchParams({ key });
  return requestJson<ViewerTextItemResponse>("GET", `/api/agents/item?${params.toString()}`);
}
