# ctxbin Future Backlog / TODO

Tracked ideas deferred for later consideration so core `ctxbin` stays minimal and deterministic.

## 1. Previous-version `ctx` safety net (`ctx_prev` / `ctx undo`)
- **Problem**: Agents occasionally overwrite a rich handoff `ctx` document with a brief or trivial message.
- **Idea**: On `ctx save`, if a previous value exists for `{key}`, copy that single previous value into a lightweight `ctx_prev` Redis hash (single-slot backup, not full version history).
- **Surface**:
  - CLI: `ctxbin ctx undo [key]` (or `restore-prev`) to restore the previous version.
  - Viewer: Optional `Previous` view / diff and one-click restore in the `Contexts` tab.
- **Constraints**: Keep storage bounded (1 slot per key, optional cleanup on `ctx delete`), zero impact on `ctx load` contract.

## 2. Multi-profile Upstash store configuration (`--profile`)
- **Problem**: Users working across both personal and company repositories may use separate Upstash Redis databases and currently need to swap environment variables manually.
- **Idea**: Support named profiles in `~/.ctxbin/config.json` (e.g., `default`, `work`, `personal`) selectable via `--profile <name>` or `CTXBIN_PROFILE=<name>`, with optional directory-to-profile mapping.
- **Surface**:
  - CLI: `ctxbin --profile work ...`, `ctxbin init --profile work`.
  - Viewer: Display active profile name alongside store host in the header.
- **Constraints**: 100% backward-compatible with existing flat `~/.ctxbin/config.json` (`store_url` / `store_token`) and `CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` precedence.
