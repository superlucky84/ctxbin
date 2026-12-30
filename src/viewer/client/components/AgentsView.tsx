import { mount, mountCallback, updateCallback } from "lithent";
import type { ViewerTextItemResponse } from "../../shared";
import { fetchAgentItem } from "../api";
import { MarkdownPane } from "./MarkdownPane";

export interface AgentsViewProps {
  keys: string[];
  loadingList: boolean;
  refreshVersion: number;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

export const AgentsView = mount<AgentsViewProps>((renew, initialProps) => {
  let latestProps = initialProps;
  let search = "";
  let selectedKey: string | null = null;
  let loadedItem: ViewerTextItemResponse | null = null;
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
      const item = await fetchAgentItem(key);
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

    return (
      <div class="workspace">
        <aside class="sidebar">
          <div class="sidebar-controls">
            <input
              type="search"
              class="input"
              placeholder="Search agents..."
              value={search}
              onInput={(e: Event) => {
                search = (e.target as HTMLInputElement).value;
                renew();
              }}
            />
          </div>
          <div class="list-scroll">
            {props.loadingList && props.keys.length === 0 ? (
              <div class="empty-state">Loading agents...</div>
            ) : filtered.length === 0 ? (
              <div class="empty-state">No agents found.</div>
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
            <div class="empty-state">Loading agent:{selectedKey}...</div>
          ) : loadedItem ? (
            <div class="detail-card">
              <div class="detail-header">
                <div>
                  <div class="meta-strip mb-8">
                    <span class="pill">read-only</span>
                  </div>
                  <h2 class="detail-title">{loadedItem.key}</h2>
                </div>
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
            <div class="empty-state">Select an agent from the sidebar to inspect it.</div>
          )}
        </section>
      </div>
    );
  };
});
