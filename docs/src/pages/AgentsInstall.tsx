import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

const basicCommands = (ko: boolean) => `# ${ko ? '감지된 클라이언트에 미리보기 후 기본 ctxbin 스킬 설치' : 'Preview and install the bundled core ctxbin skill into detected clients'}
npx ctxbin agents install --dry-run
npx ctxbin agents install

# ${ko ? '모든 지원 클라이언트 또는 특정 클라이언트 지정' : 'Target all supported clients or a specific client'}
npx ctxbin agents install --target all
npx ctxbin agents install --target claude

# ${ko ? '현재 프로젝트 폴더에만 로컬 설치 (.claude/skills, .agents/skills)' : 'Install into the current workspace (.claude/skills, .agents/skills)'}
npx ctxbin agents install --local

# ${ko ? '선택적 브랜치 추적 확장(ctxbin-branch) 함께 설치' : 'Opt in to the optional branch tracking extension (ctxbin-branch)'}
npx ctxbin agents install --ext branch`;

const page = (ko: boolean) => (
  <div class="page-sheet">
    <h1>{ko ? 'agents install 명령어' : 'agents install Command'}</h1>
    <p>{ko
      ? '내장된 기본 ctxbin 스킬(ctxbin help)을 Claude Code, Codex, Antigravity에 글로벌(또는 프로젝트 로컬)로 설치합니다. Upstash 자격 증명이나 네트워크 접근 없이 오프라인으로 동작합니다.'
      : 'Install the bundled core ctxbin skill (ctxbin help) globally or into the current workspace for Claude Code, Codex, and Antigravity. Runs completely offline without Upstash credentials or network access.'}</p>
    <p>{ko
      ? '기본 실행은 순수한 ctxbin 코어 스킬만 설치하며 브랜치 추적 규칙은 포함하지 않습니다. 선택적 브랜치 추적은 --ext branch로 명시적으로 켤 수 있습니다.'
      : 'By default, agents install installs only the pure core ctxbin skill without branch-tracking rules. Branch tracking is opt-in via --ext branch.'}</p>
    <CodeBlock language="bash" code={basicCommands(ko)} />

    <h2>{ko ? '옵션' : 'Options'}</h2>
    <table>
      <thead><tr><th>{ko ? '옵션' : 'Option'}</th><th>{ko ? '동작' : 'Behavior'}</th></tr></thead>
      <tbody>
        <tr><td><code>--target claude|codex|antigravity|all</code></td><td>{ko ? '설치할 대상 지정. 생략 시 설치된 클라이언트 자동 감지(미감지 시 claude 기본)' : 'Select one client or all three. Auto-detects installed clients when omitted (defaults to claude if none found)'}</td></tr>
        <tr><td><code>--local</code></td><td>{ko ? '홈 디렉터리 대신 현재 프로젝트 폴더에 설치' : 'Install into the current project workspace instead of home directories'}</td></tr>
        <tr><td><code>--skills-dir &lt;path&gt;</code></td><td>{ko ? '단일 대상의 스킬 설치 경로 직접 지정 (--target all과 함께 사용 불가)' : 'Override the skills directory for a single target (cannot be combined with --target all)'}</td></tr>
        <tr><td><code>--ext branch|all</code></td><td>{ko ? '선택적 내장 확장 스킬 추가 설치 (현재 branch -> ctxbin-branch 제공)' : 'Include optional bundled extension skills (currently branch -> ctxbin-branch)'}</td></tr>
        <tr><td><code>--dry-run</code></td><td>{ko ? '파일을 쓰지 않고 설치·업데이트·충돌 계획만 미리보기' : 'Preview create, update, unchanged, and conflict actions without writing files'}</td></tr>
        <tr><td><code>--force</code></td><td>{ko ? '직접 관리하거나 ctxbin sync로 설치된 기존 동일 이름 스킬 교체 허용' : 'Allow replacing unmanaged or remote-synced skills with the same name'}</td></tr>
      </tbody>
    </table>

    <h2>{ko ? '설치 경로' : 'Installation paths'}</h2>
    <table>
      <thead><tr><th>{ko ? '대상' : 'Target'}</th><th>{ko ? '글로벌 (기본)' : 'Global (default)'}</th><th>{ko ? '프로젝트 (--local)' : 'Workspace (--local)'}</th></tr></thead>
      <tbody>
        <tr><td>Claude Code</td><td><code>~/.claude/skills/&lt;skill&gt;/SKILL.md</code></td><td><code>.claude/skills/&lt;skill&gt;/SKILL.md</code></td></tr>
        <tr><td>Codex</td><td><code>~/.agents/skills/&lt;skill&gt;/SKILL.md</code></td><td><code>.agents/skills/&lt;skill&gt;/SKILL.md</code></td></tr>
        <tr><td>Antigravity</td><td><code>~/.gemini/config/skills/&lt;skill&gt;/SKILL.md</code></td><td><code>.agents/skills/&lt;skill&gt;/SKILL.md</code></td></tr>
      </tbody>
    </table>
    <p>{ko
      ? '--local 모드에서 Codex와 Antigravity는 .agents/skills를 공유하므로 경로 중복을 제거해 한 번만 기록합니다. 또한 ~/.claude, ~/.codex, ~/.agents, ~/.gemini 폴더 존재 여부로 설치된 클라이언트를 자동 감지합니다.'
      : 'With --local, Codex and Antigravity share .agents/skills, so duplicate destination paths are deduplicated and written once. Without --target, installed clients are auto-detected from ~/.claude, ~/.codex, ~/.agents, and ~/.gemini.'}</p>

    <h2>{ko ? 'ctxbin sync --prune과의 공존 및 안전 규칙' : 'Coexistence with ctxbin sync --prune & safety'}</h2>
    <ul>
      <li>{ko ? '내장 스킬 설치 이력은 .ctxbin-sync.json과 분리된 .ctxbin-bundled.json에 기록됩니다. 따라서 ctxbin sync --prune이 내장 ctxbin 또는 ctxbin-branch 스킬을 삭제하지 않습니다.' : 'Bundled skill installs are tracked in .ctxbin-bundled.json separately from .ctxbin-sync.json, so ctxbin sync --prune will never delete bundled ctxbin or ctxbin-branch skills.'}</li>
      <li>{ko ? '이미 같은 이름의 수동 작성 스킬이나 원격 동기화 스킬이 있으면 기본적으로 거부하며 --force를 지정해야 교체합니다. --force로 원격 동기화 스킬을 교체하면 기존 파일을 정리하고 .ctxbin-sync.json에서 소유권을 이전합니다.' : 'Existing unmanaged or remote-synced skills with the same name fail unless --force is passed. With --force, stale files are cleared and ownership is cleanly transferred out of .ctxbin-sync.json.'}</li>
      <li>{ko ? '설치 대상 경로에 심볼릭 링크가 있으면 안전을 위해 거부합니다.' : 'Symlinked destination paths are rejected for safety.'}</li>
    </ul>

    <h2>{ko ? '출력 형식' : 'Output format'}</h2>
    <p>{ko ? '출력은 탭으로 구분된 작업·대상·스킬 이름·절대 경로입니다. --dry-run에서는 맨 앞에 dry-run이 붙습니다.' : 'Output is tab-separated action, target, skill name, and absolute path; --dry-run prepends dry-run.'}</p>
    <CodeBlock language="text" code={`dry-run\tcreate\tclaude\tctxbin\t/Users/example/.claude/skills/ctxbin/SKILL.md
dry-run\tcreate\tcodex\tctxbin\t/Users/example/.agents/skills/ctxbin/SKILL.md
dry-run\tcreate\tantigravity\tctxbin\t/Users/example/.gemini/config/skills/ctxbin/SKILL.md`} />

    <p>{ko ? '원격 Upstash 저장소의 커스텀 스킬과 에이전트를 로컬에 설치하려면 ' : 'To install custom remote skills and agents from your Upstash store, use '}<span onClick={() => navigateTo('/commands/sync')} class="text-indigo-600 hover:underline cursor-pointer">sync</span>{ko ? '를, 선택적 브랜치 추적 워크플로는 ' : '; for the optional branch tracking workflow, see '}<span onClick={() => navigateTo('/commands/branch')} class="text-indigo-600 hover:underline cursor-pointer">{ko ? 'branch 명령어' : 'branch commands'}</span>{ko ? '를 참고하세요.' : '.'}</p>
  </div>
);

export const AgentsInstall = mount(() => () => page(false));
export const AgentsInstallKo = mount(() => () => page(true));
