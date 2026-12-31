import { mount, mountCallback, updateCallback } from "lithent";
import type { ViewerBranchItem, ViewerTextItemResponse } from "../../shared";
import { buildResumePrompt, detectResumeLang } from "../../resume";
import { deleteCtxItem, fetchCtxItem, saveBranchApi, saveCtxItem } from "../api";
import { copyText, extractProject } from "../format";
import { ConfirmModal } from "./ConfirmModal";
import { MarkdownPane } from "./MarkdownPane";

type LinkFilter = "all" | "active" | "done" | "unlinked";

export interface ContextsViewProps {
  keys: string[];
  projects: string[];
  branches: ViewerBranchItem[];
  defaultProject: string | null;
  targetRequest: { key: string; seq: number } | null;
  readonly: boolean;
  loadingList: boolean;
  refreshVersion: number;
  onRefresh: () => Promise<void>;
  onClearTargetKey: () => void;
  onOpenBranch: (key: string) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export const ContextsView = mount<ContextsViewProps>((renew, initialProps) => {
  let latestProps = initialProps;
  let projectFilter = initialProps.targetRequest ? "" : initialProps.defaultProject ?? "";
  let initializedProject = Boolean(initialProps.targetRequest || initialProps.defaultProject);
  let linkFilter: LinkFilter = "all";
  let search = "";
  let selectedKey: string | null = null;
  let loadedItem: ViewerTextItemResponse | null = null;
  let loadingItem = false;
  let fetchSeq = 0;
  let lastHandledTargetSeq = 0;
  let lastRefreshVersion = initialProps.refreshVersion;

  let mode: "view" | "edit" | "create" = "view";
  let formKey = "";
  let formBody = "";
  let formBy = "viewer";
  let busy = false;
  let confirmDelete = false;

  // Inline "+ Track branch" mini-form state
  let trackingBranch = false;
  let trackDesc = "";
  let trackBy = "viewer";

  const loadKey = async (key: string, silent = false) => {
    selectedKey = key;
    mode = "view";
    trackingBranch = false;
    confirmDelete = false;
    if (!silent) {
      loadingItem = true;
      loadedItem = null;
    }
    const seq = ++fetchSeq;
    renew();
    try {
      const item = await fetchCtxItem(key);
      if (seq !== fetchSeq) return;
      loadedItem = item;
    } catch (err) {
      if (seq !== fetchSeq) return;
      latestProps.onError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === fetchSeq) {
        loadingItem = false;
        renew();
      }
    }
  };

  const syncFromProps = () => {
    const props = latestProps;
    if (props.targetRequest && props.targetRequest.seq !== lastHandledTargetSeq) {
      lastHandledTargetSeq = props.targetRequest.seq;
      const target = props.targetRequest.key;
      projectFilter = "";
      linkFilter = "all";
      search = "";
      initializedProject = true;
      props.onClearTargetKey();
      void loadKey(target);
      return;
    }

    if (props.refreshVersion !== lastRefreshVersion) {
      lastRefreshVersion = props.refreshVersion;
      if (selectedKey && mode === "view") {
        if (!props.keys.includes(selectedKey)) {
          selectedKey = null;
          loadedItem = null;
          loadingItem = false;
          trackingBranch = false;
          confirmDelete = false;
          renew();
        } else {
          void loadKey(selectedKey, true);
        }
      }
    }
  };

  mountCallback(() => {
    syncFromProps();
    return () => {
      fetchSeq += 1;
    };
  });

  updateCallback(
    () => {
      return () => {
        syncFromProps();
      };
    },
    () => [latestProps.targetRequest?.seq ?? 0, latestProps.refreshVersion]
  );

  return (props) => {
    latestProps = props;
    if (!initializedProject && !props.targetRequest && props.defaultProject) {
      projectFilter = props.defaultProject;
      initializedProject = true;
    }

    const branchByKey = new Map<string, ViewerBranchItem>();
    for (const item of props.branches) {
      branchByKey.set(item.key, item);
    }

    const q = search.trim().toLowerCase();
    const filteredKeys = props.keys.filter((key) => {
      if (projectFilter && extractProject(key) !== projectFilter) return false;
      const linked = branchByKey.get(key);
      if (linkFilter === "active" && linked?.record.status !== "active") return false;
      if (linkFilter === "done" && linked?.record.status !== "done") return false;
      if (linkFilter === "unlinked" && linked !== undefined) return false;
      if (q && !key.toLowerCase().includes(q)) return false;
      return true;
    });

    const projectOptions = Array.from(
      new Set([
        ...props.projects,
        ...(projectFilter ? [projectFilter] : []),
      ])
    ).sort();

    const linkedBranch = loadedItem ? branchByKey.get(loadedItem.key) ?? null : null;
    const canTrackAsBranch = Boolean(
      loadedItem && !linkedBranch && !props.readonly && extractProject(loadedItem.key)
    );

    const handleSave = async (e: Event) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      renew();
      try {
        const saved = await saveCtxItem({
          key: formKey.trim(),
          body: formBody,
          by: formBy.trim() || undefined,
        });
        selectedKey = saved.key;
        loadedItem = saved;
        mode = "view";
        await props.onRefresh();
        props.onNotify(`Saved ctx:${saved.key}`);
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    const handleTrackBranch = async (e: Event) => {
      e.preventDefault();
      if (!loadedItem || busy) return;
      const targetKey = loadedItem.key;
      busy = true;
      renew();
      try {
        await saveBranchApi({
          key: targetKey,
          desc: trackDesc,
          status: "active",
          by: trackBy.trim() || undefined,
        });
        trackingBranch = false;
        trackDesc = "";
        await props.onRefresh();
        props.onNotify(`Tracked branch ${targetKey}`);
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    const handleDelete = async () => {
      if (!selectedKey || busy) return;
      const target = selectedKey;
      busy = true;
      renew();
      try {
        await deleteCtxItem(target);
        confirmDelete = false;
        selectedKey = null;
        loadedItem = null;
        trackingBranch = false;
        mode = "view";
        await props.onRefresh();
        props.onNotify(`Deleted ctx:${target}`);
      } catch (err) {
        props.onError(err instanceof Error ? err.message : String(err));
      } finally {
        busy = false;
        renew();
      }
    };

    return (
      <div class="workspace">
        <aside class="sidebar">
          <div class="sidebar-controls">
            <div class="control-row">
              <select
                class="select"
                aria-label="Filter contexts by project"
                value={projectFilter}
                onChange={(e: Event) => {
                  projectFilter = (e.target as HTMLSelectElement).value;
                  renew();
                }}
              >
                <option value="" selected={projectFilter === ""}>
                  All projects ({props.keys.length})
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
                  onClick={() => {
                    const prefix = projectFilter || props.defaultProject || "";
                    formKey = prefix ? `${prefix}/` : "";
                    formBody = "";
                    formBy = "viewer";
                    trackingBranch = false;
                    mode = "create";
                    renew();
                  }}
                >
                  + New
                </button>
              ) : null}
            </div>
            <input
              type="search"
              class="input"
              placeholder="Search context keys..."
              value={search}
              onInput={(e: Event) => {
                search = (e.target as HTMLInputElement).value;
                renew();
              }}
            />
            <div class="segmented">
              {(["all", "active", "done", "unlinked"] as const).map((lf) => (
                <button
                  key={lf}
                  type="button"
                  class={linkFilter === lf ? "is-active" : ""}
                  onClick={() => {
                    linkFilter = lf;
                    renew();
                  }}
                >
                  {lf === "all"
                    ? "All"
                    : lf === "active"
                    ? "Active"
                    : lf === "done"
                    ? "Done"
                    : "Unlinked"}
                </button>
              ))}
            </div>
          </div>

          <div class="list-scroll">
            {props.loadingList && props.keys.length === 0 ? (
              <div class="empty-state">Loading context keys...</div>
            ) : filteredKeys.length === 0 ? (
              <div class="empty-state">
                No matching context keys.
                {projectFilter || linkFilter !== "all" ? (
                  <div class="mt-8">
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => {
                        projectFilter = "";
                        linkFilter = "all";
                        renew();
                      }}
                    >
                      Reset filters
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              filteredKeys.map((key) => {
                const linked = branchByKey.get(key);
                return (
                  <button
                    key={key}
                    type="button"
                    class={`list-item ${
                      mode !== "create" && selectedKey === key ? "is-selected" : ""
                    }`}
                    onClick={() => void loadKey(key)}
                  >
                    <div class="item-key">{key}</div>
                    {linked ? (
                      <div class="item-meta-row">
                        <span class="item-desc">{linked.record.desc}</span>
                        <span
                          class={`pill ${
                            linked.record.status === "active" ? "pill-active" : "pill-done"
                          }`}
                        >
                          {linked.record.status}
                        </span>
                      </div>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <section class="detail-pane">
          {mode === "create" || mode === "edit" ? (
            <div class="detail-card">
              <div class="detail-header">
                <h2 class="detail-title">
                  {mode === "create" ? "New Context" : `Edit ${formKey}`}
                </h2>
              </div>
              <form class="form-grid" onSubmit={handleSave}>
                <div class="control-row">
                  <div class="field flex-2">
                    <label>Key</label>
                    <input
                      type="text"
                      class="input"
                      required
                      disabled={mode === "edit" || busy}
                      placeholder="project/branch"
                      value={formKey}
                      onInput={(e: Event) => {
                        formKey = (e.target as HTMLInputElement).value;
                        renew();
                      }}
                    />
                  </div>
                  <div class="field flex-1">
                    <label>By (metadata)</label>
                    <input
                      type="text"
                      class="input"
                      disabled={busy}
                      placeholder="viewer"
                      value={formBy}
                      onInput={(e: Event) => {
                        formBy = (e.target as HTMLInputElement).value;
                        renew();
                      }}
                    />
                  </div>
                </div>
                <div class="field">
                  <label>Markdown body</label>
                  <textarea
                    class="textarea"
                    disabled={busy}
                    placeholder="# Context notes..."
                    value={formBody}
                    onInput={(e: Event) => {
                      formBody = (e.target as HTMLTextAreaElement).value;
                      renew();
                    }}
                  />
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
          ) : loadingItem ? (
            <div class="empty-state">Loading {selectedKey}...</div>
          ) : loadedItem ? (
            <div class="detail-card">
              <div class="detail-header">
                <div>
                  <div class="meta-strip mb-8">
                    {linkedBranch ? (
                      <>
                        <span
                          class={`pill ${
                            linkedBranch.record.status === "active" ? "pill-active" : "pill-done"
                          }`}
                        >
                          branch: {linkedBranch.record.status}
                        </span>
                        <button
                          type="button"
                          class="pill pill-ctx"
                          onClick={() => props.onOpenBranch(loadedItem!.key)}
                        >
                          Open branch →
                        </button>
                      </>
                    ) : (
                      <span class="pill">no branch record</span>
                    )}
                  </div>
                  <h2 class="detail-title">{loadedItem.key}</h2>
                </div>

                <div class="detail-actions">
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={async () => {
                      const prompt = buildResumePrompt({
                        key: loadedItem!.key,
                        hasCtx: true,
                        lang: detectResumeLang(),
                      });
                      const ok = await copyText(prompt);
                      props.onNotify(ok ? "Copied resume prompt" : "Copy failed");
                    }}
                  >
                    Copy resume
                  </button>
                  {canTrackAsBranch && !trackingBranch ? (
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => {
                        trackDesc = "";
                        trackBy = loadedItem?.meta?.by ?? "viewer";
                        trackingBranch = true;
                        renew();
                      }}
                    >
                      + Track branch
                    </button>
                  ) : null}
                  {!props.readonly ? (
                    <>
                      <button
                        type="button"
                        class="btn btn-sm"
                        onClick={() => {
                          if (!loadedItem) return;
                          formKey = loadedItem.key;
                          formBody = loadedItem.body;
                          formBy = loadedItem.meta?.by ?? "viewer";
                          trackingBranch = false;
                          mode = "edit";
                          renew();
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        class="btn btn-danger btn-sm"
                        onClick={() => {
                          confirmDelete = true;
                          renew();
                        }}
                      >
                        Delete
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              {trackingBranch && canTrackAsBranch ? (
                <form class="inline-panel form-grid" onSubmit={handleTrackBranch}>
                  <div class="control-row">
                    <div class="field flex-2">
                      <label>Branch summary for {loadedItem.key}</label>
                      <input
                        type="text"
                        class="input"
                        required
                        maxLength={500}
                        disabled={busy}
                        placeholder="One-line summary of this branch"
                        value={trackDesc}
                        onInput={(e: Event) => {
                          trackDesc = (e.target as HTMLInputElement).value;
                          renew();
                        }}
                      />
                    </div>
                    <div class="field flex-1">
                      <label>By (optional)</label>
                      <input
                        type="text"
                        class="input"
                        disabled={busy}
                        placeholder="viewer"
                        value={trackBy}
                        onInput={(e: Event) => {
                          trackBy = (e.target as HTMLInputElement).value;
                          renew();
                        }}
                      />
                    </div>
                  </div>
                  <div class="detail-actions">
                    <button type="submit" class="btn btn-primary btn-sm" disabled={busy}>
                      {busy ? "Tracking..." : "Save branch"}
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      disabled={busy}
                      onClick={() => {
                        trackingBranch = false;
                        renew();
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}

              <MarkdownPane
                body={loadedItem.body}
                raw={loadedItem.raw}
                meta={loadedItem.meta}
                bytes={loadedItem.bytes}
                onNotify={props.onNotify}
              />
            </div>
          ) : (
            <div class="empty-state">Select a context key from the sidebar to load its content.</div>
          )}
        </section>

        {confirmDelete && selectedKey ? (
          <ConfirmModal
            key={selectedKey}
            title="Delete context?"
            message={`Permanently delete ctx:${selectedKey} from Redis.`}
            confirmLabel="Delete"
            busy={busy}
            onConfirm={() => void handleDelete()}
            onCancel={() => {
              confirmDelete = false;
              renew();
            }}
          />
        ) : null}
      </div>
    );
  };
});
