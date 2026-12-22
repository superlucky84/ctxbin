import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

export const StorageModel = mount(() => {
  return () => (
    <div class="page-sheet">
      <h1>Storage Model</h1>

      <p>
        ctxbin uses <strong>Upstash Redis</strong> as its storage backend,
        accessed via the <strong>HTTP REST API</strong>.
        Only the <strong>HASH</strong> data type is used.
      </p>

      <h2>Redis Data Model</h2>
      <p>Each resource type maps to one Redis hash:</p>

      <h3>Context (ctx)</h3>
      <CodeBlock
        language="text"
        code={`Redis Key (HASH): ctx
Field           : {project}/{branch}
Value           : markdown string (UTF-8)`}
      />
      <CodeBlock
        language="bash"
        code={`# Redis equivalent
HSET ctx my-project/main "# Context markdown..."
HGET ctx my-project/main
HDEL ctx my-project/main`}
      />

      <h3>Agent</h3>
      <CodeBlock
        language="text"
        code={`Redis Key (HASH): agent
Field           : {agent-name}
Value           : markdown string`}
      />
      <CodeBlock
        language="bash"
        code={`# Redis equivalent
HSET agent frontend-reviewer "# Agent role markdown..."
HGET agent frontend-reviewer
HDEL agent frontend-reviewer`}
      />

      <h3>Skill</h3>
      <CodeBlock
        language="text"
        code={`Redis Key (HASH): skill
Field           : {skill-name}
Value           : markdown string | skillpack | skillref`}
      />
      <CodeBlock
        language="bash"
        code={`# Redis equivalent
HSET skill fp-pack "# Skill markdown..."
HGET skill fp-pack
HDEL skill fp-pack`}
      />

      <h3>Branch (branch, optional)</h3>
      <CodeBlock
        language="text"
        code={`Redis Key (HASH): branch
Field           : {project}/{branch}
Value           : JSON string ({ version, status, desc, createdAt, updatedAt, doneAt?, by? })`}
      />
      <CodeBlock
        language="bash"
        code={`# Redis equivalent
HSET branch my-project/feat/login '{"version":1,"status":"active","desc":"...","createdAt":"...","updatedAt":"..."}'
HGET branch my-project/feat/login
HGETALL branch
HDEL branch my-project/feat/login`}
      />
      <p>The <code>branch</code> hash stays completely separate from <code>ctx</code>. Listing branches checks <code>ctx</code> existence best-effort via <code>HKEYS ctx</code> without downloading context bodies. See <span onClick={() => navigateTo('/commands/branch')} class="text-indigo-600 hover:underline cursor-pointer">branch commands</span>.</p>

      <h2>Local Installation State</h2>
      <p>Sync reads included hashes with HGETALL and filters selected names before validation/downloads; excluded resource hashes are unused. It does not access ctx, create another Redis hash, or write to the remote store. Native local formats are generated from the downloaded definitions.</p>
      <p>Each destination stores .ctxbin-sync.json with item ownership and a digest of the source URL. --prune deletes only local installs tracked to the same source and absent remotely. Installing a same-name item from another store transfers ownership; other-store and unmanaged items remain. Bundled skill installs from <span onClick={() => navigateTo('/commands/agents-install')} class="text-indigo-600 hover:underline cursor-pointer">agents install</span> are tracked separately in <code>.ctxbin-bundled.json</code> so <code>sync --prune</code> never removes them. Both manifests are separate from ~/.ctxbin/config.json credentials. See <span onClick={() => navigateTo('/commands/sync')} class="text-indigo-600 hover:underline cursor-pointer">sync commands</span>.</p>

      <h2>Internal Store Interface</h2>
      <CodeBlock
        language="typescript"
        code={`interface Store {
  get(hash: string, field: string): string | null;
  set(hash: string, field: string, value: string): void;
  delete(hash: string, field: string): void;
  list(hash: string): Array<{ field: string; value: string }>;
  keys?(hash: string): string[];
}`}
      />

      <h2>Remote Deletion Rules</h2>
      <ul>
        <li><strong>Deletion is always explicit</strong></li>
        <li>Saving an empty value <strong>never deletes data</strong></li>
        <li>Explicit delete removes remote entries; failed restore rollback may undo its own newly created entries</li>
        <li>No soft-delete</li>
        <li>No confirmation prompts (agent-safe)</li>
      </ul>

      <h2>Non-Goals</h2>
      <ul>
        <li>No RAG</li>
        <li>No embeddings</li>
        <li>No search</li>
        <li>No versioning</li>
        <li>No remote content history</li>
        <li>No merge</li>
        <li>No permissions</li>
        <li>No inference</li>
      </ul>
      <p>Backup exports raw skill/agent values; restore merges backed-up names, guards conflicts, and preserves unrelated entries. It does not include ctx or create native installations. See <span onClick={() => navigateTo('/commands/backup-restore')} class="text-indigo-600 hover:underline cursor-pointer">backup / restore</span>.</p>
    </div>
  );
});
