import { mount } from "lithent";
import type { ViewerMetadata } from "../../shared";
import { copyText, formatBytes, formatDateTime } from "../format";
import { renderMarkdownView } from "../markdown";

export interface MarkdownPaneProps {
  body: string;
  raw: string;
  meta: ViewerMetadata | null;
  bytes: number;
  onNotify: (message: string) => void;
}

export const MarkdownPane = mount<MarkdownPaneProps>((renew) => {
  let mode: "preview" | "raw" = "preview";

  return (props) => (
    <div>
      <div class="meta-strip">
        <div class="segmented">
          <button
            type="button"
            class={mode === "preview" ? "is-active" : ""}
            onClick={() => {
              mode = "preview";
              renew();
            }}
          >
            Preview
          </button>
          <button
            type="button"
            class={mode === "raw" ? "is-active" : ""}
            onClick={() => {
              mode = "raw";
              renew();
            }}
          >
            Raw
          </button>
        </div>
        <button
          type="button"
          class="btn btn-sm"
          onClick={async () => {
            const ok = await copyText(mode === "raw" ? props.raw : props.body);
            props.onNotify(ok ? "Copied to clipboard" : "Copy failed");
          }}
        >
          Copy
        </button>
        <span class="pill pill-mono">{formatBytes(props.bytes)}</span>
        {props.meta?.savedAt ? (
          <span class="pill">saved {formatDateTime(props.meta.savedAt)}</span>
        ) : (
          <span class="pill">no metadata header</span>
        )}
        {props.meta?.by ? <span class="pill">by {props.meta.by}</span> : null}
      </div>

      {mode === "raw" ? (
        <pre class="raw-pre">{props.raw}</pre>
      ) : props.body.trim() ? (
        renderMarkdownView(props.body)
      ) : (
        <div class="empty-state">Empty content.</div>
      )}
    </div>
  );
});
