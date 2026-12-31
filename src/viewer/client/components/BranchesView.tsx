import { mount, mountCallback, updateCallback } from "lithent";
import type {
  ViewerBranchItem,
  ViewerBranchStatus,
  ViewerGitStatusResponse,
} from "../../shared";
import { buildResumePrompt, detectResumeLang } from "../../resume";
import { deleteBranchApi, fetchGitStatus, markBranchDoneApi, saveBranchApi } from "../api";
import { copyText, formatDateTime, formatShortDate } from "../format";
import { ConfirmModal } from "./ConfirmModal";

export interface BranchesViewProps {
  items: ViewerBranchItem[];
  projects: string[];
  warnings: string[];
  defaultProject: string | null;
  gitCheckProject: string | null;
  gitStatus: ViewerGitStatusResponse | null;
  targetRequest: { key: string; seq: number } | null;
  readonly: boolean;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onGitStatus: (status: ViewerGitStatusResponse) => void;
  onClearTargetRequest: () => void;
  onOpenCtx: (key: string) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export const BranchesView = mount<BranchesViewProps>((renew, initialProps) => {
  let latestProps = initialProps;
  let projectFilter = initialProps.targetRequest ? "" : initialProps.defaultProject ?? "";
  let initializedProject = Boolean(initialProps.targetRequest || initialProps.defaultProject);
  let statusFilter: "all" | ViewerBranchStatus = "all";
  let search = "";
  let selectedKey: string | null = initialProps.targetRequest?.key ?? null;
  let lastHandledTargetSeq = 0;
  let mode: "view" | "edit" | "create" = "view";
  let busy = false;
  let checkingGit = false;
  let confirmDeleteKey: string | null = null;

  // Form fields
  let formKey = "";
  let formDesc = "";
  let formStatus: ViewerBranchStatus = "active";
  let formBy = "";

  const applyTargetRequest = () => {
    const req = latestProps.targetRequest;
    if (req && req.seq !== lastHandledTargetSeq) {
      lastHandledTargetSeq = req.seq;
      projectFilter = "";
      statusFilter = "all";
      search = "";
      initializedProject = true;
      selectedKey = req.key;
      mode = "view";
      latestProps.onClearTargetRequest();
      renew();
    }
  };

  mountCallback(() => {
    applyTargetRequest();
  });

  updateCallback(
    () => {
      return () => {
        applyTargetRequest();
      };
    },
    () => [latestProps.targetRequest?.seq ?? 0]
  );

  const startCreate = (projects: string[], defaultProj: string | null) => {
    const prefix = projectFilter || defaultProj || projects[0] || "";
    formKey = prefix ? `${prefix}/` : "";
    formDesc = "";
    formStatus = "active";
    formBy = "viewer";
    mode = "create";
    renew();
  };

  const startEdit = (item: ViewerBranchItem) => {
    formKey = item.key;
    formDesc = item.record.desc;
    formStatus = item.record.status;
    formBy = item.record.by ?? "";
    mode = "edit";
    renew();
  };

  return (props) => {
    latestProps = props;
    if (!initializedProject && !props.targetRequest && props.defaultProject) {
      projectFilter = props.defaultProject;
      initializedProject = true;
    }

    const remoteBranchSet = props.gitStatus ? new Set(props.gitStatus.remoteBranches) : null;
    const gitStateFor = (item: ViewerBranchItem): "on-origin" | "gone" | null => {
      if (!props.gitStatus || !remoteBranchSet) return null;
      if (item.project !== props.gitStatus.project) return null;
      return remoteBranchSet.has(item.branch) ? "on-origin" : "gone";
    };

    const q = search.trim().toLowerCase();
    const filtered = props.items.filter((item) => {
      if (projectFilter && item.project !== projectFilter) return false;
      if (statusFilter !== "all" && item.record.status !== statusFilter) return false;
      if (q) {
        const hay = `${item.key} ${item.record.desc} ${item.record.by ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const activeItems = filtered.filter((item) => item.record.status === "active");
    const doneItems = filtered.filter((item) => item.record.status === "done");

    const selectedItem =
      (selectedKey ? filtered.find((item) => item.key === selectedKey) : null) ??
      filtered[0] ??
      null;
    if (mode === "view") {
      selectedKey = selectedItem?.key ?? null;
    }

    const deleteTarget = confirmDeleteKey
      ? props.items.find((item) => item.key === confirmDeleteKey) ?? null
      : null;

    const handleCheckGit = async () => {
      if (checkingGit || !props.gitCheckProject) return;
      checkingGit = true;
      renew();
      try {
        const res = await fetchGitStatus();
        props.onGitStatus(res);
        props.onNotify(
          `Checked ${res.remote} for ${res.project} (${res.remoteBranches.length} remote branches)`
        );
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        checkingGit = false;
        renew();
      }
    };

    const handleSubmit = async (e: Event) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      renew();
      try {
        const saved = await saveBranchApi({
          key: formKey.trim(),
          desc: formDesc,
          status: formStatus,
          by: formBy.trim() || undefined,
        });
        selectedKey = saved.key;
        mode = "view";
        await props.onRefresh();
        props.onNotify(`Saved ${saved.key}`);
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    const handleToggleStatus = async (item: ViewerBranchItem) => {
      if (busy) return;
      busy = true;
      renew();
      try {
        if (item.record.status === "active") {
          await markBranchDoneApi({ key: item.key });
          props.onNotify(`Marked ${item.key} done`);
        } else {
          await saveBranchApi({
            key: item.key,
            desc: item.record.desc,
            status: "active",
            by: item.record.by,
          });
          props.onNotify(`Reopened ${item.key}`);
        }
        await props.onRefresh();
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    const handleConfirmDelete = async (withCtx: boolean) => {
      if (!deleteTarget || busy) return;
      busy = true;
      renew();
      try {
        await deleteBranchApi(deleteTarget.key, withCtx);
        if (selectedKey === deleteTarget.key) {
          selectedKey = null;
        }
        confirmDeleteKey = null;
        mode = "view";
        await props.onRefresh();
        props.onNotify(
          withCtx
            ? `Deleted branch and ctx for ${deleteTarget.key}`
            : `Deleted branch ${deleteTarget.key}`
        );
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    const renderGroup = (label: string, groupItems: ViewerBranchItem[]) => {
      if (groupItems.length === 0) return null;
      return (
        <div>
          <div class="group-heading">
            {label} ({groupItems.length})
          </div>
          {groupItems.map((item) => {
            const gitState = gitStateFor(item);
            return (
              <div
                key={item.key}
                class={`list-item-card ${
                  mode !== "create" && selectedItem?.key === item.key ? "is-selected" : ""
                }`}
              >
                <button
                  type="button"
                  class="list-item-main"
                  onClick={() => {
                    selectedKey = item.key;
                    mode = "view";
                    renew();
                  }}
                >
                  <div class="item-key">{item.key}</div>
                  <div class="item-desc">{item.record.desc}</div>
                </button>
                <div class="item-meta-row">
                  <span>
                    {formatShortDate(item.record.updatedAt)}
                    {item.record.by ? ` · ${item.record.by}` : ""}
                  </span>
                  <div class="pill-row">
                    {gitState === "gone" ? (
                      <span
                        class="pill pill-warn"
                        title="Not found on origin — may be merged or deleted"
                      >
                        gone?
                      </span>
                    ) : null}
                    {item.hasCtx ? (
                      <button
                        type="button"
                        class="pill pill-ctx"
                        title="Open linked context"
                        onClick={() => props.onOpenCtx(item.key)}
                      >
                        ctx
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      );
    };

    const projectOptions = Array.from(
      new Set([
        ...props.projects,
        ...(projectFilter ? [projectFilter] : []),
      ])
    ).sort();

    const selectedGitState = selectedItem ? gitStateFor(selectedItem) : null;

    return (
      <div class="workspace">
        <aside class="sidebar">
          <div class="sidebar-controls">
            <div class="control-row">
              <select
                class="select"
                aria-label="Filter by project"
                value={projectFilter}
                onChange={(e: Event) => {
                  projectFilter = (e.target as HTMLSelectElement).value;
                  renew();
                }}
              >
                <option value="" selected={projectFilter === ""}>
                  All projects ({props.items.length})
                </option>
                {projectOptions.map((proj) => (
                  <option key={proj} value={proj} selected={proj === projectFilter}>
                    {proj}
                  </option>
                ))}
              </select>
              {!props.readonly ? (
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  onClick={() => startCreate(props.projects, props.defaultProject)}
                >
                  + New
                </button>
              ) : null}
            </div>
            <input
              type="search"
              class="input"
              placeholder="Search branches..."
              value={search}
              onInput={(e: Event) => {
                search = (e.target as HTMLInputElement).value;
                renew();
              }}
            />
            <div class="control-row">
              <div class="segmented flex-1">
                {(["all", "active", "done"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    class={statusFilter === st ? "is-active" : ""}
                    onClick={() => {
                      statusFilter = st;
                      renew();
                    }}
                  >
                    {st === "all" ? "All" : st === "active" ? "Active" : "Done"}
                  </button>
                ))}
              </div>
              {props.gitCheckProject ? (
                <button
                  type="button"
                  class="btn btn-sm"
                  disabled={checkingGit}
                  title={`Compare ${props.gitCheckProject} branches against git origin`}
                  onClick={() => void handleCheckGit()}
                >
                  {checkingGit ? "Checking..." : "Check git"}
                </button>
              ) : null}
            </div>
          </div>

          <div class="list-scroll">
            {props.loading && props.items.length === 0 ? (
              <div class="empty-state">Loading branches...</div>
            ) : filtered.length === 0 ? (
              <div class="empty-state">
                No matching branches.
                {projectFilter ? (
                  <div class="mt-8">
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => {
                        projectFilter = "";
                        renew();
                      }}
                    >
                      Show all projects
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div>
                {renderGroup("Active", activeItems)}
                {renderGroup("Done", doneItems)}
              </div>
            )}
          </div>
        </aside>

        <section class="detail-pane">
          {props.warnings.length > 0 ? (
            <div class="banner banner-warn banner-card">
              <span>{props.warnings.join(" | ")}</span>
            </div>
          ) : null}

          {mode === "create" || mode === "edit" ? (
            <div class="detail-card">
              <div class="detail-header">
                <h2 class="detail-title">
                  {mode === "create" ? "New Branch Record" : `Edit ${formKey}`}
                </h2>
              </div>
              <form class="form-grid" onSubmit={handleSubmit}>
                <div class="field">
                  <label>Key (&lt;project&gt;/&lt;branch&gt;)</label>
                  <input
                    type="text"
                    class="input"
                    required
                    disabled={mode === "edit" || busy}
                    placeholder="my-project/feat/example"
                    value={formKey}
                    onInput={(e: Event) => {
                      formKey = (e.target as HTMLInputElement).value;
                      renew();
                    }}
                  />
                </div>
                <div class="field">
                  <label>Description</label>
                  <input
                    type="text"
                    class="input"
                    required
                    maxLength={500}
                    disabled={busy}
                    placeholder="One-line summary of this branch"
                    value={formDesc}
                    onInput={(e: Event) => {
                      formDesc = (e.target as HTMLInputElement).value;
                      renew();
                    }}
                  />
                </div>
                <div class="control-row">
                  <div class="field flex-1">
                    <label>Status</label>
                    <select
                      class="select"
                      disabled={busy}
                      value={formStatus}
                      onChange={(e: Event) => {
                        formStatus = (e.target as HTMLSelectElement).value as ViewerBranchStatus;
                        renew();
                      }}
                    >
                      <option value="active" selected={formStatus === "active"}>active</option>
                      <option value="done" selected={formStatus === "done"}>done</option>
                    </select>
                  </div>
                  <div class="field flex-1">
                    <label>By (optional)</label>
                    <input
                      type="text"
                      class="input"
                      disabled={busy}
                      placeholder="claude / codex / viewer"
                      value={formBy}
                      onInput={(e: Event) => {
                        formBy = (e.target as HTMLInputElement).value;
                        renew();
                      }}
                    />
                  </div>
                </div>
                <div class="detail-actions">
                  <button type="submit" class="btn btn-primary" disabled={busy}>
                    {busy ? "Saving..." : "Save"}
                  </button>
                  <button
                    type="button"
                    class="btn"
                    disabled={busy}
                    onClick={() => {
                      mode = "view";
                      renew();
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          ) : selectedItem ? (
            <div class="detail-card">
              <div class="detail-header">
                <div>
                  <div class="meta-strip mb-8">
                    <span
                      class={`pill ${
                        selectedItem.record.status === "active" ? "pill-active" : "pill-done"
                      }`}
                    >
                      {selectedItem.record.status}
                    </span>
                    <span class="pill pill-mono">{selectedItem.project}</span>
                    {selectedGitState === "gone" ? (
                      <span
                        class="pill pill-warn"
                        title="Not found on origin — may be merged or deleted"
                      >
                        gone? (not on origin)
                      </span>
                    ) : selectedGitState === "on-origin" ? (
                      <span class="pill">on origin</span>
                    ) : null}
                    {selectedItem.hasCtx ? (
                      <button
                        type="button"
                        class="pill pill-ctx"
                        onClick={() => props.onOpenCtx(selectedItem.key)}
                      >
                        Open linked ctx →
                      </button>
                    ) : null}
                  </div>
                  <h2 class="detail-title">{selectedItem.key}</h2>
                </div>

                <div class="detail-actions">
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={async () => {
                      const prompt = buildResumePrompt({
                        key: selectedItem.key,
                        hasCtx: selectedItem.hasCtx,
                        branch: selectedItem.branch,
                        desc: selectedItem.record.desc,
                        lang: detectResumeLang(),
                      });
                      const ok = await copyText(prompt);
                      props.onNotify(ok ? "Copied resume prompt" : "Copy failed");
                    }}
                  >
                    Copy resume
                  </button>
                  {!props.readonly ? (
                    <>
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => handleToggleStatus(selectedItem)}
                      >
                        {selectedItem.record.status === "active" ? "Mark Done" : "Reopen Active"}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm"
                        disabled={busy}
                        onClick={() => startEdit(selectedItem)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        class="btn btn-danger btn-sm"
                        disabled={busy}
                        onClick={() => {
                          confirmDeleteKey = selectedItem.key;
                          renew();
                        }}
                      >
                        Delete
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              <div class="kv-grid">
                <div class="kv-label">Description</div>
                <div class="kv-val">{selectedItem.record.desc}</div>
                <div class="kv-label">Branch</div>
                <div class="kv-val pill-mono">{selectedItem.branch}</div>
                <div class="kv-label">Created</div>
                <div class="kv-val">{formatDateTime(selectedItem.record.createdAt)}</div>
                <div class="kv-label">Updated</div>
                <div class="kv-val">{formatDateTime(selectedItem.record.updatedAt)}</div>
                {selectedItem.record.doneAt ? (
                  <>
                    <div class="kv-label">Done At</div>
                    <div class="kv-val">{formatDateTime(selectedItem.record.doneAt)}</div>
                  </>
                ) : null}
                {selectedItem.record.by ? (
                  <>
                    <div class="kv-label">Actor</div>
                    <div class="kv-val">{selectedItem.record.by}</div>
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <div class="empty-state">Select a branch from the sidebar to view details.</div>
          )}
        </section>

        {deleteTarget ? (
          <ConfirmModal
            key={deleteTarget.key}
            title="Delete branch record?"
            message={`Remove "${deleteTarget.key}" from the branch hash. Git branches are never deleted.`}
            confirmLabel="Delete"
            checkboxLabel={
              deleteTarget.hasCtx ? "Also delete matching ctx entry" : undefined
            }
            busy={busy}
            onConfirm={handleConfirmDelete}
            onCancel={() => {
              confirmDeleteKey = null;
              renew();
            }}
          />
        ) : null}
      </div>
    );
  };
});
