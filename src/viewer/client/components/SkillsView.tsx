import { mount, mountCallback, updateCallback } from "lithent";
import type { ViewerSkillItemResponse } from "../../shared";
import { isSafeHttpUrl } from "../../markdown-parser";
import { fetchSkillItem } from "../api";
import { copyText, formatBytes } from "../format";
import { MarkdownPane } from "./MarkdownPane";

export interface SkillsViewProps {
  keys: string[];
  loadingList: boolean;
  refreshVersion: number;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

function shellQuoteArg(value: string): string {
  if (/^[A-Za-z0-9._/@:-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export const SkillsView = mount<SkillsViewProps>((renew, initialProps) => {
  let latestProps = initialProps;
  let search = "";
  let selectedKey: string | null = null;
  let loadedItem: ViewerSkillItemResponse | null = null;
  let loadingItem = false;
  let fetchSeq = 0;
  let lastRefreshVersion = initialProps.refreshVersion;

  const loadKey = async (key: string, silent = false) => {
    selectedKey = key;
    if (!silent) {
      loadingItem = true;
      loadedItem = null;
    }
    const seq = ++fetchSeq;
    renew();
    try {
      const item = await fetchSkillItem(key);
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

  mountCallback(() => {
    return () => {
      fetchSeq += 1;
    };
  });

  updateCallback(
    () => {
      return () => {
        if (latestProps.refreshVersion !== lastRefreshVersion) {
          lastRefreshVersion = latestProps.refreshVersion;
          if (selectedKey) {
            if (!latestProps.keys.includes(selectedKey)) {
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
    },
    () => [latestProps.refreshVersion]
  );

  return (props) => {
    latestProps = props;
    const q = search.trim().toLowerCase();
    const filtered = props.keys.filter((k) => !q || k.toLowerCase().includes(q));
    const cliSnippet = loadedItem
      ? `npx ctxbin skill load ${shellQuoteArg(loadedItem.key)} --dir ${shellQuoteArg(
          `./${loadedItem.key}`
        )}`
      : "";

    return (
      <div class="workspace">
        <aside class="sidebar">
          <div class="sidebar-controls">
            <input
              type="search"
              class="input"
              placeholder="Search skills..."
              value={search}
              onInput={(e: Event) => {
                search = (e.target as HTMLInputElement).value;
                renew();
              }}
            />
          </div>
          <div class="list-scroll">
            {props.loadingList && props.keys.length === 0 ? (
              <div class="empty-state">Loading skills...</div>
            ) : filtered.length === 0 ? (
              <div class="empty-state">No skills found.</div>
            ) : (
              filtered.map((key) => (
                <button
                  key={key}
                  type="button"
                  class={`list-item ${selectedKey === key ? "is-selected" : ""}`}
                  onClick={() => void loadKey(key)}
                >
                  <div class="item-key">{key}</div>
                </button>
              ))
            )}
          </div>
        </aside>

        <section class="detail-pane">
          {loadingItem ? (
            <div class="empty-state">Loading skill:{selectedKey}...</div>
          ) : loadedItem ? (
            <div class="detail-card">
              <div class="detail-header">
                <div>
                  <div class="meta-strip mb-8">
                    <span class="pill pill-active">
                      {loadedItem.type === "string" ? "markdown" : loadedItem.type}
                    </span>
                    <span class="pill">read-only</span>
                    {loadedItem.type !== "string" ? (
                      <span class="pill pill-mono">{formatBytes(loadedItem.bytes)}</span>
                    ) : null}
                  </div>
                  <h2 class="detail-title">{loadedItem.key}</h2>
                </div>
              </div>

              {loadedItem.type === "string" ? (
                <MarkdownPane
                  body={loadedItem.body}
                  raw={loadedItem.raw}
                  meta={loadedItem.meta}
                  bytes={loadedItem.bytes}
                  onNotify={props.onNotify}
                />
              ) : loadedItem.type === "skillref" ? (
                <div>
                  {loadedItem.inspectError ? (
                    <div class="banner banner-warn banner-card">
                      <span>Skillref parse warning: {loadedItem.inspectError}</span>
                    </div>
                  ) : null}
                  {loadedItem.skillref ? (
                    <div class="kv-grid">
                      <div class="kv-label">Repository</div>
                      <div class="kv-val">
                        {isSafeHttpUrl(loadedItem.skillref.url) ? (
                          <a
                            href={loadedItem.skillref.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {loadedItem.skillref.url}
                          </a>
                        ) : (
                          loadedItem.skillref.url
                        )}
                      </div>
                      <div class="kv-label">Path</div>
                      <div class="kv-val pill-mono">{loadedItem.skillref.path}</div>
                      <div class="kv-label">Reference</div>
                      <div class="kv-val pill-mono">
                        {loadedItem.skillref.ref ??
                          `track: ${loadedItem.skillref.track ?? "default"}`}
                      </div>
                    </div>
                  ) : (
                    <pre class="raw-pre mb-14">{loadedItem.raw}</pre>
                  )}
                  <div class="control-row">
                    <pre class="raw-pre flex-1">{cliSnippet}</pre>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={async () => {
                        const ok = await copyText(cliSnippet);
                        props.onNotify(ok ? "Copied CLI command" : "Copy failed");
                      }}
                    >
                      Copy
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div class="kv-grid">
                    <div class="kv-label">Archive Size</div>
                    <div class="kv-val pill-mono">{formatBytes(loadedItem.archiveBytes)}</div>
                    <div class="kv-label">Entries</div>
                    <div class="kv-val">{loadedItem.entries.length}</div>
                  </div>
                  {loadedItem.inspectError ? (
                    <div class="banner banner-warn banner-card">
                      <span>Archive inspection warning: {loadedItem.inspectError}</span>
                    </div>
                  ) : null}
                  {loadedItem.entries.length > 0 ? (
                    <div class="md-table-wrap mb-14">
                      <table class="data-table">
                        <thead>
                          <tr>
                            <th>Path</th>
                            <th>Type</th>
                            <th>Size</th>
                          </tr>
                        </thead>
                        <tbody>
                          {loadedItem.entries.map((entry) => (
                            <tr key={entry.path}>
                              <td class="pill-mono">{entry.path}</td>
                              <td>{entry.type}</td>
                              <td class="pill-mono">{formatBytes(entry.size)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  <div class="control-row">
                    <pre class="raw-pre flex-1">{cliSnippet}</pre>
                    <button
                      type="button"
                      class="btn btn-sm"
                      onClick={async () => {
                        const ok = await copyText(cliSnippet);
                        props.onNotify(ok ? "Copied CLI command" : "Copy failed");
                      }}
                    >
                      Copy
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div class="empty-state">Select a skill from the sidebar to inspect it.</div>
          )}
        </section>
      </div>
    );
  };
});
