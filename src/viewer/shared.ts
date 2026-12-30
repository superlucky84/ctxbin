export type ViewerBranchStatus = "active" | "done";

export interface ViewerBranchRecord {
  version: 1;
  status: ViewerBranchStatus;
  desc: string;
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
  by?: string;
}

export interface ViewerBranchItem {
  key: string;
  project: string;
  branch: string;
  record: ViewerBranchRecord;
  hasCtx: boolean;
}

export interface ViewerMetadata {
  savedAt: string;
  by?: string;
}

export interface ViewerInfo {
  version: string;
  storeHost: string;
  defaultProject: string | null;
  gitCheckProject: string | null;
  readonly: boolean;
}

export interface ViewerGitStatusResponse {
  project: string;
  remote: string;
  remoteBranches: string[];
  checkedAt: string;
}

export interface ViewerErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export interface ViewerBranchesResponse {
  items: ViewerBranchItem[];
  projects: string[];
  warnings: string[];
}

export interface ViewerBranchMutationResponse {
  key: string;
  record: ViewerBranchRecord;
}

export interface ViewerBranchDeleteResponse {
  deleted: true;
  key: string;
  withCtx: boolean;
}

export interface ViewerCtxListResponse {
  keys: string[];
  projects: string[];
}

export interface ViewerTextItemResponse {
  key: string;
  raw: string;
  body: string;
  meta: ViewerMetadata | null;
  bytes: number;
}

export interface ViewerDeleteResponse {
  deleted: true;
  key: string;
}

export interface ViewerKeysResponse {
  keys: string[];
}

export interface ViewerSkillref {
  url: string;
  path: string;
  ref?: string;
  track?: "default";
}

export interface ViewerSkillpackEntry {
  path: string;
  type: string;
  size: number;
}

export type ViewerSkillItemResponse =
  | {
      key: string;
      type: "string";
      raw: string;
      body: string;
      meta: ViewerMetadata | null;
      bytes: number;
    }
  | {
      key: string;
      type: "skillref";
      raw: string;
      skillref: ViewerSkillref | null;
      bytes: number;
      inspectError?: string;
    }
  | {
      key: string;
      type: "skillpack";
      bytes: number;
      archiveBytes: number;
      entries: ViewerSkillpackEntry[];
      inspectError?: string;
    };
