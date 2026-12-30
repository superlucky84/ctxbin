import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

export const Home = mount(() => {
  return () => (
    <div class="page-sheet">
      <div class="text-center py-12">
        <div class="mx-auto mb-4 flex h-20 w-20 items-center justify-center bg-white/80 shadow-md ring-1 ring-gray-200 dark:bg-white/10 dark:ring-gray-700 md:h-24 md:w-24">
          <img src="/ctxbin/ctxbin.png" alt="ctxbin logo" class="h-14 w-14 md:h-16 md:w-16" />
        </div>
        <h1 class="text-4xl md:text-5xl font-bold text-gray-900 dark:text-white mb-4">
          ctxbin
        </h1>
        <p class="text-xl text-gray-600 dark:text-gray-400 mb-8 max-w-2xl mx-auto">
          Let AI agents persist and restore branch-scoped context,
          so the next agent can continue without re-explanation.
        </p>

        <div class="flex flex-wrap justify-center gap-4 mb-12">
          <button
            onClick={() => navigateTo('/guide/quick-start')}
            class="px-6 py-3 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
          >
            Get Started
          </button>
          <a
            href="https://github.com/superlucky84/ctxbin"
            target="_blank"
            rel="noopener noreferrer"
            class="px-6 py-3 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors font-medium"
          >
            GitHub
          </a>
        </div>
      </div>

      {/* Prerequisite Notice */}
      <div class="mb-8 p-4 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-600 dark:bg-amber-900/20">
        <p class="text-amber-800 dark:text-amber-200 text-center">
          ⚠️ <strong>Prerequisite:</strong> ctxbin requires{' '}
          <a href="https://upstash.com/" target="_blank" rel="noopener noreferrer" class="underline font-semibold">
            Upstash Redis
          </a>{' '}
          for storage. Create a free database, then run <code class="bg-amber-100 dark:bg-amber-800 px-1 rounded">npx ctxbin init</code> to configure.
        </p>
      </div>

      {/* Agent Workflow - Core Usage */}
      <div class="mb-12 p-6 rounded-lg border-2 border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20">
        <h2 class="text-indigo-700 dark:text-indigo-300">Agent Workflow (Core)</h2>
        <p>
          <strong>This is the most important usage.</strong> Let agents consistently save and load branch context.
          This workflow assumes a git-based project for <span onClick={() => navigateTo('/guide/key-inference')} class="text-indigo-600 hover:underline cursor-pointer">automatic key inference</span>.
        </p>

        <h3 class="text-lg font-semibold mt-4 mb-2">Option 1: Zero-setup (simplest)</h3>
        <p>Just ask your AI agent directly:</p>
        <CodeBlock
          language="text"
          code={`"Run \`npx ctxbin help\`, read the output, then save the current context."`}
        />
        <p class="text-sm text-gray-600 dark:text-gray-400">
          The agent will self-discover the usage guide and follow it.
        </p>

        <h3 class="text-lg font-semibold mt-6 mb-2">Option 2: Add-on file</h3>
        <p>For consistent behavior across sessions, copy the add-on into your agent instruction file:</p>
        <ol>
          <li>
            Copy <span onClick={() => navigateTo('/guide/agent-addon')} class="text-indigo-600 hover:underline cursor-pointer">agent-addon.md</span> into
            your project's agent instruction file (e.g. <code>AGENT.md</code>, <code>CLAUDE.md</code>, or any equivalent)
          </li>
          <li>Then simply ask your AI agent:</li>
        </ol>
        <CodeBlock
          language="text"
          code={`"Use npx ctxbin to save the current context."
"Use npx ctxbin to load the current context."`}
        />
        <p>
          The add-on tells agents how to format context (summary, next steps, decisions)
          and how to use <code>npx ctxbin ctx save/load</code> correctly.
        </p>

        <h3 class="text-lg font-semibold mt-6 mb-2">Option 3: Global bundled skill (Claude Code, Codex, Antigravity)</h3>
        <p>Install the bundled <code>ctxbin</code> skill once globally without Upstash credentials:</p>
        <CodeBlock
          language="bash"
          code={`npx ctxbin agents install`}
        />
        <p class="text-sm text-gray-600 dark:text-gray-400">
          See <span onClick={() => navigateTo('/commands/agents-install')} class="text-indigo-600 hover:underline cursor-pointer">agents install</span> for client targeting, <code>--local</code>, and optional <code>--ext branch</code> tracking.
        </p>
      </div>

      <div class="mb-12">
        <h2>Direct CLI Usage</h2>
        <p>
          You can also use ctxbin directly from the command line. Inside a git repo, ctx keys are
          inferred automatically. Outside git, you must pass an explicit key. See{' '}
          <span onClick={() => navigateTo('/commands/ctx')} class="text-indigo-600 hover:underline cursor-pointer">ctx commands</span> for details.
        </p>
        <CodeBlock
          language="bash"
          code={`$ npx ctxbin ctx save --value "project context here"
$ npx ctxbin ctx load`}
        />
      </div>

      <div class="mb-12">
        <h2>Install Skills and Agents Locally</h2>
        <p>Install all remote skills/agents by default, or select keys with repeatable --skill/--agent flags. Preview the changes before replacing matching local items:</p>
        <CodeBlock language="bash" code={`npx ctxbin sync --target all --dry-run
npx ctxbin sync --target all`} />
        <p>Matching skill directories are replaced completely. Local-only entries remain; --prune removes only tracked items from the same store that are absent remotely. See <span onClick={() => navigateTo('/commands/sync')} class="text-indigo-600 hover:underline cursor-pointer">sync commands</span> for installation paths, overrides, and agent formats.</p>
      </div>

      <div class="mb-12 p-6 rounded-lg border border-gray-200 dark:border-gray-700">
        <h2>Companion: ctxloc</h2>
        <p>
          <strong>ctxbin</strong> remains the remote-storage-oriented CLI.
          For local-first context workflows and explicit context replication, use{' '}
          <a
            href="https://github.com/superlucky84/ctxloc"
            target="_blank"
            rel="noopener noreferrer"
            class="text-indigo-600 hover:underline"
          >
            ctxloc
          </a>
          {' '}and run <code>ctxloc sync</code>.
        </p>
        <p><code>ctxbin sync</code> installs remote skills and agents into local clients; context replication remains in <code>ctxloc</code>.</p>
      </div>

      <div class="grid md:grid-cols-2 gap-6 mb-12">
        <div class="p-6 rounded-lg border border-gray-200 dark:border-gray-700">
          <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-2">
            🤖 Agent-First Design
          </h3>
          <p class="text-gray-600 dark:text-gray-400">
            Built for AI agents to persist context across sessions.
            Non-interactive, no prompts, fail-fast with clear errors.
          </p>
        </div>

        <div class="p-6 rounded-lg border border-gray-200 dark:border-gray-700 cursor-pointer hover:border-indigo-300 dark:hover:border-indigo-600 transition-colors" onClick={() => navigateTo('/guide/key-inference')}>
          <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-2">
            🔑 Key Inference
          </h3>
          <p class="text-gray-600 dark:text-gray-400">
            Automatic key inference from package.json name (or folder name) and branch for context storage.
          </p>
        </div>

        <div class="p-6 rounded-lg border border-gray-200 dark:border-gray-700">
          <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-2">
            📁 Skillpacks
          </h3>
          <p class="text-gray-600 dark:text-gray-400">
            Bundle entire skill directories as tar.gz archives for easy distribution.
          </p>
        </div>

        <div class="p-6 rounded-lg border border-gray-200 dark:border-gray-700">
          <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-2">
            🔗 GitHub Skillrefs
          </h3>
          <p class="text-gray-600 dark:text-gray-400">
            Reference skills directly from GitHub repositories without storing content.
          </p>
        </div>
      </div>

      <div class="mb-12">
        <h2>What ctxbin is NOT</h2>
        <ul>
          <li>Not AI memory</li>
          <li>Not RAG system</li>
          <li>Not semantic search</li>
          <li>Not intelligent retrieval</li>
        </ul>
        <p>
          ctxbin is a <strong>thin Redis HASH client</strong> - explicit, predictable, and deterministic.
        </p>
      </div>
      <p>Replacing an unmanaged matching local item requires --force. Preview labels it replace-unmanaged; identical managed entries are unchanged without rewrites.</p>
      <p>Keep original stored skill/agent data in a local recovery file with <span onClick={() => navigateTo('/commands/backup-restore')} class="text-indigo-600 hover:underline cursor-pointer">backup / restore</span>, track active and completed working branches optionally with <span onClick={() => navigateTo('/commands/branch')} class="text-indigo-600 hover:underline cursor-pointer">branch commands</span>, or browse and manage everything locally in your browser with <span onClick={() => navigateTo('/commands/viewer')} class="text-indigo-600 hover:underline cursor-pointer">ctxbin viewer</span>.</p>
    </div>
  );
});
