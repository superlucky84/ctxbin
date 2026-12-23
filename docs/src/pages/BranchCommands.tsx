import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

const installSnippet = (ko: boolean) => `# ${ko ? '선택적 브랜치 추적 확장 스킬 설치' : 'Install the optional branch tracking extension skill'}
npx ctxbin agents install --ext branch --dry-run
npx ctxbin agents install --ext branch`;

const usageSnippet = (ko: boolean) => `# ${ko ? '현재 작업 브랜치 등록 또는 설명 수정 (푸시한 원격 이름으로 <project>/<branch> 자동 추론)' : 'Register or update the current working branch (<project>/<branch> inferred from the pushed remote name)'}
npx ctxbin branch set --desc "Fix scroll event listener memory leak" --by claude

# ${ko ? '작업 완료 표시 (git 브랜치나 ctx/branch 키는 절대 자동 삭제하지 않음)' : 'Mark branch completed (NEVER deletes git branches, branch keys, or ctx keys)'}
npx ctxbin branch done --desc "Scroll listener cleanup merged and verified" --by claude

# ${ko ? '추적 중인 브랜치 목록 확인 ([active] / [done] 구분)' : 'List tracked branches grouped by [active] and [done]'}
npx ctxbin branch list
npx ctxbin branch list --status done
npx ctxbin branch list --all --json

# ${ko ? '단일 브랜치 메타데이터 조회' : 'Inspect a single branch record'}
npx ctxbin branch load

# ${ko ? '완료 목록 확인 후 사용자가 직접 정리 (선택적으로 연결된 ctx도 함께 삭제)' : 'Explicitly remove a branch record after review (optionally delete linked ctx too)'}
npx ctxbin branch delete my-project/feat/scroll
npx ctxbin branch delete my-project/feat/scroll --with-ctx`;

const listSample = `[active]
  feat/scroll-leak      Fix scroll event listener memory leak  (claude, 2026-12-22) [ctx]
  feat/oauth-refresh    Add token refresh retry guard          (codex, 2026-12-21)

[done]
  fix/login-redirect    Redirect back to original path         (claude, done 2026-12-20) [ctx]`;

const page = (ko: boolean) => (
  <div class="page-sheet">
    <h1>{ko ? 'branch 명령어 (선택 확장)' : 'branch Commands (Optional)'}</h1>
    <p>{ko
      ? '여러 브랜치와 AI 에이전트를 오가며 작업할 때, 각 브랜치가 무슨 작업인지와 완료 여부를 한눈에 추적하는 선택 기능입니다. ctx 핸드오프 문서와 분리된 전용 Redis 해시 branch({project}/{branch})에 가벼운 JSON 메타데이터만 저장합니다.'
      : 'An opt-in workflow for tracking what each working branch is for and whether it is active or done across multiple AI agents. Metadata is stored as lightweight JSON in a dedicated Redis hash named branch ({project}/{branch}), completely separate from ctx handoff documents.'}</p>
    <p>{ko
      ? '기존 ctxbin 사용자에게 영향을 주지 않도록 기본 ctxbin agents install에는 브랜치 추적 규칙이 포함되지 않습니다. 필요할 때만 --ext branch로 ctxbin-branch 확장 스킬을 설치하세요.'
      : 'To keep core ctxbin unobtrusive, default ctxbin agents install does not include branch-tracking rules. Opt in explicitly with --ext branch to install the ctxbin-branch extension skill.'}</p>

    <CodeBlock language="bash" code={installSnippet(ko)} />
    <p>{ko
      ? '글로벌 설치는 첫 푸시 때 브랜치를 등록하라는 한 줄 안내를 각 클라이언트의 전역 지침 파일에도 추가합니다. 설치 후 새 세션부터 적용되며, 원하지 않으면 --no-instructions를 사용하세요.'
      : 'A global install also adds a one-line reminder to each client\'s global instruction file so agents register the branch on their first push. It takes effect in new sessions; pass --no-instructions to skip it.'}</p>

    <h2>{ko ? '주요 명령어' : 'Commands'}</h2>
    <CodeBlock language="bash" code={usageSnippet(ko)} />

    <table>
      <thead><tr><th>{ko ? '명령어' : 'Command'}</th><th>{ko ? '설명' : 'Description'}</th></tr></thead>
      <tbody>
        <tr><td><code>branch set [key] --desc &lt;text&gt; [--by &lt;actor&gt;] [--status active|done]</code></td><td>{ko ? '브랜치 설명·상태를 등록하거나 갱신합니다. 기존 createdAt과 doneAt은 보존합니다.' : 'Register or update branch summary/status while preserving existing createdAt and doneAt.'}</td></tr>
        <tr><td><code>branch done [key] [--desc &lt;text&gt;] [--by &lt;actor&gt;]</code></td><td>{ko ? '브랜치를 done으로 표시합니다. 미등록 브랜치라도 --desc와 함께 바로 done으로 등록할 수 있습니다.' : 'Mark a branch as done. Works even for previously unregistered branches when --desc is supplied.'}</td></tr>
        <tr><td><code>branch load [key] [--json]</code></td><td>{ko ? '단일 브랜치의 상태·설명·작성자·시각 정보를 조회합니다.' : 'Load status, description, actor, and timestamps for a single branch.'}</td></tr>
        <tr><td><code>branch list [--project &lt;name&gt;] [--all] [--status active|done] [--json]</code></td><td>{ko ? '현재 프로젝트(또는 --all 전체)의 브랜치를 [active]와 [done]으로 묶어 출력합니다. ctx 본문을 내려받지 않고 HKEYS ctx로 [ctx] 연결 여부만 표시합니다.' : 'List tracked branches for the current project (or --all) grouped into [active] and [done]. Checks [ctx] presence via HKEYS ctx without downloading ctx bodies.'}</td></tr>
        <tr><td><code>branch delete [key] [--with-ctx]</code></td><td>{ko ? '추적 레코드를 명시적으로 삭제합니다. --with-ctx를 함께 주면 같은 키의 ctx도 삭제합니다.' : 'Explicitly delete a tracked branch record. Pass --with-ctx to also delete the matching ctx entry.'}</td></tr>
      </tbody>
    </table>

    <h2>{ko ? '키에 쓰이는 브랜치 이름' : 'Branch name used in the key'}</h2>
    <p>{ko
      ? '클라우드 에이전트는 의미 없는 로컬 브랜치에서 작업한 뒤 다른 이름으로 푸시하기도 합니다. 그래서 key를 생략하면 set, done, load, delete는 푸시한 원격 브랜치 이름을 씁니다. 예를 들어 로컬 work에서 git push origin HEAD:feat/scroll을 실행했다면 키는 <project>/feat/scroll입니다.'
      : 'Cloud agents may work on a placeholder local branch and push it under another name. When key is omitted, set, done, load, and delete therefore use the pushed remote name: after git push origin HEAD:feat/scroll from local work, the key is <project>/feat/scroll.'}</p>
    <ul>
      <li>{ko ? '이 클론에서 푸시한 기록이 없거나 원격 이름이 하나로 정해지지 않으면 로컬 브랜치 이름을 씁니다.' : 'The local name is used when nothing was pushed from this clone or the remote name is ambiguous.'}</li>
      <li>{ko ? '저장된 키는 CTXBIN_OK 메시지에서 확인할 수 있습니다. 다르면 <project>/<branch>를 직접 지정하세요.' : 'The CTXBIN_OK message prints the saved key. Pass <project>/<branch> explicitly if it is not the one you want.'}</li>
      <li>{ko ? 'ctx 키는 항상 로컬 브랜치 이름을 씁니다. 두 이름이 다르면 [ctx] 표시가 나타나지 않고 --with-ctx도 그 ctx를 삭제하지 않습니다.' : 'ctx keys always use the local branch name. When the two names differ, the [ctx] badge is not shown and --with-ctx does not delete that ctx entry.'}</li>
    </ul>

    <h2>{ko ? '출력 예시' : 'Example output'}</h2>
    <CodeBlock language="text" code={listSample} />

    <h2>{ko ? '안전 원칙: 절대 자동 삭제하지 않음' : 'Safety rule: never auto-delete'}</h2>
    <ul>
      <li>{ko ? 'branch done은 상태만 done으로 바꿀 뿐, 로컬/원격 git 브랜치, branch 키, ctx 키를 절대 자동으로 삭제하지 않습니다.' : 'branch done only transitions status to done — it never deletes git branches, branch records, or ctx documents automatically.'}</li>
      <li>{ko ? '완료된 브랜치는 branch list --status done으로 한 번에 모아 확인한 뒤, 사용자가 직접 git 브랜치와 branch delete [--with-ctx]로 정리합니다.' : 'Review completed branches together with branch list --status done, then explicitly clean up the git branch and run branch delete [--with-ctx].'}</li>
      <li>{ko ? 'git 저장소 안에서 key를 생략하면 package.json 이름(스코프 패키지 @scope/pkg 포함) 또는 폴더명과 브랜치 이름으로 키를 추론하며, detached HEAD는 오류로 거부합니다.' : 'Inside git, omitting key infers {project}/{branch} (including scoped npm packages like @scope/pkg/feat/x) and rejects detached HEAD.'}</li>
    </ul>

    <h2>{ko ? 'ctxbin-branch 에이전트 워크플로 규칙' : 'ctxbin-branch agent workflow rules'}</h2>
    <p>{ko ? 'Git 훅 대신 스킬과 지침 파일로 동작하므로 로컬과 클라우드(Claude Code, Codex, Antigravity) 환경에서 동일하게 작동하며, 매 푸시마다 원격 조회를 하지 않습니다:' : 'Branch tracking is driven by the skill and the instruction reminder (no Git hooks), so it works identically in local and cloud agent environments without querying Redis on every push:'}</p>
    <ol>
      <li>{ko ? '현재 세션에서 작업 브랜치(main/master/develop 제외)를 처음 푸시한 직후, 이 세션에서 아직 branch set을 호출하지 않았다면 1회 실행합니다(사전에 branch load로 확인하지 않음). 커밋만 했을 때는 실행하지 않습니다.' : 'Right after your first successful push of a working branch (excluding main/master/develop) in the current session — if you have not already called branch set in this session — run branch set once without pre-checking via branch load. A commit alone does not trigger it.'}</li>
      <li>{ko ? '같은 세션의 이후 커밋과 푸시에서는 branch load나 branch set을 반복 호출하지 않습니다(사용자가 설명 수정을 요청한 경우에만 갱신).' : 'On later commits and pushes in the same session, do not call branch load or branch set again unless the user asks to update the description.'}</li>
      <li>{ko ? '사용자가 작업 완료를 요청하거나 최종 완료 커밋으로 마무리할 때 branch done을 실행합니다. 브랜치나 데이터는 자동 삭제하지 않습니다.' : 'Run branch done when the user asks to mark work complete or wraps up the branch, without auto-deleting any git branch or store key.'}</li>
      <li>{ko ? '사용자가 브랜치 목록을 요청하면 branch list를 조회해 보여주고, 사용자가 명시적으로 선택한 완료 항목만 삭제합니다.' : 'Use branch list when asked to review branches, and delete records only after the user explicitly chooses which completed items to remove.'}</li>
    </ol>

    <p>{ko ? '설치 옵션은 ' : 'See '}<span onClick={() => navigateTo('/commands/agents-install')} class="text-indigo-600 hover:underline cursor-pointer">agents install</span>{ko ? ', Redis 해시 스키마는 ' : ' for installation flags and '}<span onClick={() => navigateTo('/reference/storage')} class="text-indigo-600 hover:underline cursor-pointer">{ko ? '저장소 모델' : 'Storage Model'}</span>{ko ? '에서 확인할 수 있습니다.' : ' for the Redis hash schema.'}</p>
  </div>
);

export const BranchCommands = mount(() => () => page(false));
export const BranchCommandsKo = mount(() => () => page(true));
