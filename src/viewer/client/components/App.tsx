import { mount, mountCallback } from "lithent";
import type { ViewerBranchItem, ViewerGitStatusResponse, ViewerInfo } from "../../shared";
import {
  fetchAgentList,
  fetchBranches,
  fetchCtxList,
  fetchInfo,
  fetchSkillList,
} from "../api";
import { AgentsView } from "./AgentsView";
import { BranchesView } from "./BranchesView";
import { ContextsView } from "./ContextsView";
import { SkillsView } from "./SkillsView";

type TabId = "branches" | "ctx" | "skills" | "agents";

function getInitialTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem("ctxbin-viewer-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage errors
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("ctxbin-viewer-theme", theme);
  } catch {
    // ignore
  }
}

export const App = mount((renew) => {
  let theme: "light" | "dark" = getInitialTheme();
  applyTheme(theme);

  let activeTab: TabId = "branches";
  let info: ViewerInfo = {
    version: "",
    storeHost: "",
    defaultProject: null,
    gitCheckProject: null,
    readonly: false,
  };

  let branches: ViewerBranchItem[] = [];
  let branchProjects: string[] = [];
  let branchWarnings: string[] = [];
  let gitStatus: ViewerGitStatusResponse | null = null;
  let targetBranchSeq = 0;
  let targetBranchRequest: { key: string; seq: number } | null = null;

  let ctxKeys: string[] = [];
  let ctxProjects: string[] = [];
  let targetCtxSeq = 0;
  let targetCtxRequest: { key: string; seq: number } | null = null;

  let skillKeys: string[] = [];
  let agentKeys: string[] = [];

  let loading = true;
  let refreshSeq = 0;
  let refreshVersion = 0;
  let errorMsg: string | null = null;
  let toastMsg: string | null = null;
  let toastTimer: number | null = null;

  const notify = (msg: string) => {
    toastMsg = msg;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastMsg = null;
      renew();
    }, 2400);
    renew();
  };

  const reportError = (msg: string) => {
    errorMsg = msg;
    renew();
  };

  const refreshAll = async () => {
    const seq = ++refreshSeq;
    loading = true;
    errorMsg = null;
    renew();
    try {
      const [infoRes, branchRes, ctxRes, skillRes, agentRes] = await Promise.all([
        fetchInfo(),
        fetchBranches(),
        fetchCtxList(),
        fetchSkillList(),
        fetchAgentList(),
      ]);
      if (seq !== refreshSeq) return;
      info = infoRes;
      branches = branchRes.items;
      branchProjects = branchRes.projects;
      branchWarnings = branchRes.warnings;
      ctxKeys = ctxRes.keys;
      ctxProjects = ctxRes.projects;
      skillKeys = skillRes.keys;
      agentKeys = agentRes.keys;
      refreshVersion += 1;
    } catch (err) {
      if (seq !== refreshSeq) return;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === refreshSeq) {
        loading = false;
        renew();
      }
    }
  };

  const openCtx = (key: string) => {
    targetCtxSeq += 1;
    targetCtxRequest = { key, seq: targetCtxSeq };
    activeTab = "ctx";
    renew();
  };

  const openBranch = (key: string) => {
    targetBranchSeq += 1;
    targetBranchRequest = { key, seq: targetBranchSeq };
    activeTab = "branches";
    renew();
  };

  mountCallback(() => {
    void refreshAll();
  });

  return () => (
    <div class="app-shell">
      <header class="topbar">
        <div class="brand-group">
          <span class="brand-title">ctxbin</span>
          {info.storeHost ? <span class="pill pill-mono">{info.storeHost}</span> : null}
          {info.readonly ? <span class="pill pill-warn">read-only</span> : null}
        </div>

        <nav class="tabs" aria-label="Resources">
          <button
            type="button"
            class={`tab-btn ${activeTab === "branches" ? "is-active" : ""}`}
            onClick={() => {
              activeTab = "branches";
              renew();
            }}
          >
            Branches <span class="tab-count">{branches.length}</span>
          </button>
          <button
            type="button"
            class={`tab-btn ${activeTab === "ctx" ? "is-active" : ""}`}
            onClick={() => {
              activeTab = "ctx";
              renew();
            }}
          >
            Contexts <span class="tab-count">{ctxKeys.length}</span>
          </button>
          <button
            type="button"
            class={`tab-btn ${activeTab === "skills" ? "is-active" : ""}`}
            onClick={() => {
              activeTab = "skills";
              renew();
            }}
          >
            Skills <span class="tab-count">{skillKeys.length}</span>
          </button>
          <button
            type="button"
            class={`tab-btn ${activeTab === "agents" ? "is-active" : ""}`}
            onClick={() => {
              activeTab = "agents";
              renew();
            }}
          >
            Agents <span class="tab-count">{agentKeys.length}</span>
          </button>
        </nav>

        <div class="topbar-actions">
          <button
            type="button"
            class="btn btn-sm"
            disabled={loading}
            onClick={() => void refreshAll()}
          >
            {loading ? "Loading..." : "Refresh"}
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => {
              theme = theme === "dark" ? "light" : "dark";
              applyTheme(theme);
              renew();
            }}
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </header>

      {errorMsg ? (
        <div class="banner banner-error" role="alert">
          <span>{errorMsg}</span>
          <div class="detail-actions">
            <button
              type="button"
              class="btn btn-sm"
              disabled={loading}
              onClick={() => void refreshAll()}
            >
              Retry
            </button>
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => {
                errorMsg = null;
                renew();
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {activeTab === "branches" ? (
        <BranchesView
          items={branches}
          projects={branchProjects}
          warnings={branchWarnings}
          defaultProject={info.defaultProject}
          gitCheckProject={info.gitCheckProject}
          gitStatus={gitStatus}
          targetRequest={targetBranchRequest}
          readonly={info.readonly}
          loading={loading}
          onRefresh={refreshAll}
          onGitStatus={(res) => {
            gitStatus = res;
            renew();
          }}
          onClearTargetRequest={() => {
            targetBranchRequest = null;
          }}
          onOpenCtx={openCtx}
          onNotify={notify}
          onError={reportError}
        />
      ) : activeTab === "ctx" ? (
        <ContextsView
          keys={ctxKeys}
          projects={ctxProjects}
          branches={branches}
          defaultProject={info.defaultProject}
          targetRequest={targetCtxRequest}
          readonly={info.readonly}
          loadingList={loading}
          refreshVersion={refreshVersion}
          onRefresh={refreshAll}
          onClearTargetKey={() => {
            targetCtxRequest = null;
          }}
          onOpenBranch={openBranch}
          onNotify={notify}
          onError={reportError}
        />
      ) : activeTab === "skills" ? (
        <SkillsView
          keys={skillKeys}
          loadingList={loading}
          refreshVersion={refreshVersion}
          onNotify={notify}
          onError={reportError}
        />
      ) : (
        <AgentsView
          keys={agentKeys}
          loadingList={loading}
          refreshVersion={refreshVersion}
          onNotify={notify}
          onError={reportError}
        />
      )}

      {toastMsg ? <div class="toast">{toastMsg}</div> : null}
    </div>
  );
});
