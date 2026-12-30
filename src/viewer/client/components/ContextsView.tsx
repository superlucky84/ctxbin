import { mount, mountCallback, updateCallback } from "lithent";
import type { ViewerTextItemResponse } from "../../shared";
import { deleteCtxItem, fetchCtxItem, saveCtxItem } from "../api";
import { extractProject } from "../format";
import { ConfirmModal } from "./ConfirmModal";
import { MarkdownPane } from "./MarkdownPane";

export interface ContextsViewProps {
  keys: string[];
  projects: string[];
  defaultProject: string | null;
  targetRequest: { key: string; seq: number } | null;
  readonly: boolean;
  loadingList: boolean;
  refreshVersion: number;
  onRefresh: () => Promise<void>;
  onClearTargetKey: () => void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export const ContextsView = mount<ContextsViewProps>((renew, initialProps) => {
  let latestProps = initialProps;
  let projectFilter = initialProps.targetRequest ? "" : initialProps.defaultProject ?? "";
  let initializedProject = Boolean(initialProps.targetRequest || initialProps.defaultProject);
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

  const loadKey = async (key: string, silent = false) => {
    selectedKey = key;
    mode = "view";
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

    const q = search.trim().toLowerCase();
    const filteredKeys = props.keys.filter((key) => {
      if (projectFilter && extractProject(key) !== projectFilter) return false;
      if (q && !key.toLowerCase().includes(q)) return false;
      return true;
    });

    const projectOptions = Array.from(
      new Set([
        ...props.projects,
        ...(projectFilter ? [projectFilter] : []),
      ])
    ).sort();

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
          </div>

          <div class="list-scroll">
            {props.loadingList && props.keys.length === 0 ? (
              <div class="empty-state">Loading context keys...</div>
            ) : filteredKeys.length === 0 ? (
              <div class="empty-state">
                No matching context keys.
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
              filteredKeys.map((key) => (
                <button
                  key={key}
                  type="button"
                  class={`list-item ${
                    mode !== "create" && selectedKey === key ? "is-selected" : ""
                  }`}
                  onClick={() => void loadKey(key)}
                >
                  <div class="item-key">{key}</div>
                </button>
              ))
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
                <h2 class="detail-title">{loadedItem.key}</h2>
                {!props.readonly ? (
                  <div class="detail-actions">
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={() => {
                        if (!loadedItem) return;
                        formKey = loadedItem.key;
                        formBody = loadedItem.body;
                        formBy = loadedItem.meta?.by ?? "viewer";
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
                  </div>
                ) : null}
              </div>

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
