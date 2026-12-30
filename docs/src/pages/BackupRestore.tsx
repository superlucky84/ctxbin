import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

const usageSnippet = (ko: boolean) => `# ${ko ? '기본: skill + agent만 백업 (v1 포맷)' : 'Default: skills and agents only (v1 format)'}
npx ctxbin backup --file ./backups/ctxbin.json

# ${ko ? '전체 저장소 통백업: skill + agent + branch + ctx (v2 포맷)' : 'Full store snapshot: skill + agent + branch + ctx (v2 format)'}
npx ctxbin backup --all --file ./backups/ctxbin-full.json

# ${ko ? '작업 상태만 선택 백업: branch + ctx (v2 포맷)' : 'Selected resources only: branch + ctx (v2 format)'}
npx ctxbin backup --include branch --include ctx --file ./backups/work-state.json

# ${ko ? '복구 미리보기 및 선택/전체 복구 (v1·v2 자동 인식)' : 'Preview and selective/full restore (supports v1 and v2)'}
npx ctxbin restore --file ./backups/ctxbin-full.json --dry-run
npx ctxbin restore --file ./backups/ctxbin-full.json --only skill --only agent
npx ctxbin restore --file ./backups/ctxbin-full.json`;

const page = (ko: boolean) => (
  <div class="page-sheet">
    <h1>{ko ? '원격 데이터 백업과 복구' : 'Backup / Restore'}</h1>
    <p>{ko ? '원격 ctxbin 데이터가 사라졌거나 새 Upstash 저장소로 이전할 때 복구하도록 원본 Redis 값을 로컬 JSON 파일에 보관합니다. 기본값은 skill·agent(v1)이며, --all 또는 --include로 branch·ctx까지 함께(v2) 백업할 수 있습니다. Claude·Codex·Antigravity 로컬 설치와 별개이며 자격 증명은 절대 기록하지 않습니다.' : 'Keep original remote ctxbin values in a local JSON file for recovery or store migration. Defaults to skills and agents (v1), and supports --all or --include to include branch and ctx (v2). Separate from Claude/Codex/Antigravity installation; credentials are never stored.'}</p>
    <CodeBlock language="bash" code={usageSnippet(ko)} />
    <h2>{ko ? '백업에 포함되는 내용' : 'What the backup contains'}</h2>
    <ul>
      <li>{ko ? '선택된 해시(기본 skill·agent, --all 전체 4개, 또는 --include 지정 해시)의 모든 키와 저장값을 변환 없이 보관합니다. savedAt/by, YAML frontmatter, branch JSON, 일반 Markdown과 오래된 형식도 그대로 유지합니다.' : 'All keys and raw stored values from the selected hashes (default skill/agent, --all for all four, or --include subset) without conversion—including savedAt/by, YAML frontmatter, branch JSON, plain Markdown, and legacy formats.'}</li>
      <li>{ko ? 'Skillpack은 저장된 번들과 보조 파일을 포함합니다. Skillref는 저장된 GitHub 참조만 보관하며 외부 파일을 내려받지 않습니다.' : 'Skillpacks include stored bundles/assets. Skillrefs retain stored GitHub references only; external files are not downloaded.'}</li>
      <li>{ko ? '파일 형식·버전(1 또는 2)·생성 시각·원격 주소 해시·체크섬을 기록합니다. 설정된 URL이나 토큰은 기록하지 않습니다.' : 'Format/version (1 or 2), creation time, source URL digest, and checksum. The configured URL and token are not stored.'}</li>
    </ul>
    <h2>{ko ? '옵션과 복구 규칙' : 'Options and recovery rules'}</h2>
    <table>
      <thead><tr><th>{ko ? '명령어' : 'Command'}</th><th>{ko ? '지원 옵션' : 'Allowed options'}</th></tr></thead>
      <tbody>
        <tr><td><code>backup</code></td><td><code>--file</code> ({ko ? '필수' : 'required'}), <code>--force</code>, <code>--all</code>, <code>--include &lt;skill|agent|branch|ctx&gt;</code> ({ko ? '반복 가능, --all과 동시 사용 불가' : 'repeatable; mutually exclusive with --all'})</td></tr>
        <tr><td><code>restore</code></td><td><code>--file</code> ({ko ? '필수' : 'required'}), <code>--dry-run</code>, <code>--force</code>, <code>--only &lt;skill|agent|branch|ctx&gt;</code> ({ko ? '반복 가능' : 'repeatable'})</td></tr>
      </tbody>
    </table>
    <p>{ko ? '기본 backup은 기존처럼 skill·agent만 v1 포맷으로 저장하므로, 자주 바뀌는 작업 상태(branch·ctx)와 정적 자산(skill·agent)을 분리하거나 --all로 통백업하는 방식을 모두 선택할 수 있습니다. 따옴표로 감싼 ~/ 경로도 홈으로 확장합니다.' : 'Default backup stays v1 (skill + agent only) so you can keep static assets separate from ephemeral work state (branch/ctx), or capture a single full-store snapshot with --all. Quoted leading ~/ paths expand to the user home.'}</p>
    <p>{ko ? '기존 파일을 교체하려면 backup --force가 필요합니다. 캡처와 임시 파일 쓰기가 성공한 뒤 완성된 파일을 교체하며, 새 파일은 비공개 권한으로 생성합니다.' : 'Replacing an existing backup requires backup --force. Publish the complete file after capture/staging succeed; new files use private permissions.'}</p>
    <p>{ko ? '--force여도 유효한 다른 저장소 백업이나 데이터가 있던 리소스를 빈 결과 또는 누락된 스냅샷으로 교체할 수 없습니다. 이런 스냅샷은 새 파일명으로 보관하세요. 하드링크 미지원 드라이브에서는 오류의 안내에 따라 다른 경로를 선택하거나 대상을 확인하고 --force로 완성된 파일을 rename하여 저장합니다. UTF-8 BOM을 허용하며 새 항목 정렬은 로케일과 무관합니다.' : 'Even force cannot replace a valid other-store backup or empty/omit a previously populated resource; use a new filename. On drives without hard links, choose another directory or check the destination and use explicit force for staged rename. Leading UTF-8 BOMs are accepted and new entry ordering is locale-independent.'}</p>
    <p>{ko ? '복구는 원격 접근 전에 형식·체크섬과 --only 리소스 존재 여부를 검증합니다. 없는 키는 생성하고 같은 값은 그대로 두며, 다른 기존 값에는 restore --force가 필요합니다. --only로 원하는 리소스만 골라 복구하면 최신 branch·ctx를 덮어쓸 위험 없이 skill·agent만 안전하게 복원할 수 있습니다.' : 'Restore validates schema, checksum, and any --only resources before remote access. Create missing keys, skip identical values, and require restore --force for conflicts. Passing --only lets you recover specific resources (such as skill/agent) without touching newer branch/ctx entries.'}</p>
    <p>{ko ? '새 저장소로도 복구할 수 있습니다. 대상은 현재 자격 증명으로 정하며 원본 주소 해시는 대상 제한으로 쓰지 않습니다. savedAt/by를 새로 넣지 않고 원본 값을 복원합니다.' : 'Recovery into a new store is supported. Current credentials choose the target; the source digest does not restrict it. Restore original values without fresh savedAt/by metadata.'}</p>
    <h2>{ko ? '실패와 출력' : 'Failures and output'}</h2>
    <p>{ko ? '변경할 키를 다시 확인하고 일반적인 적용 실패에는 이전 값을 복원하거나 새 값을 제거합니다. 복구가 완료되지 않으면 오류에 항목을 표시하며 로컬 백업은 유지합니다. 중단·망 장애·동시 수정에 대한 원자성은 보장하지 않으므로 캡처·복구 중에는 수정을 피하고 오류 뒤에는 상태를 확인하세요.' : 'Recheck changed keys and attempt rollback on ordinary failures. Incomplete rollback reports affected names; the backup remains. Capture/recovery is not transaction-atomic against interruptions, outages, or concurrent edits. Avoid editing during recovery and inspect state after errors.'}</p>
    <p>{ko ? '미완료 롤백도 최초 오류 코드를 유지하며 CTXBIN_ERR 접두어는 한 번만 출력합니다. 롤백의 첫 NETWORK 실패 뒤에는 요청을 멈추고 나머지 미해결 항목을 모두 표시합니다.' : 'Incomplete rollback preserves the original error code with one CTXBIN_ERR prefix. After its first NETWORK failure, rollback stops requests and reports every remaining unresolved attempted key.'}</p>
    <p>{ko ? '기본 v1 백업 출력은 backup·경로·스킬 수·에이전트 수이며, v2(--all / --include) 백업 출력은 backup·경로·<리소스>=<개수> 형식입니다. 복구 출력은 작업·리소스·이름이며 미리보기에는 dry-run이 붙습니다.' : 'Default v1 backup output is backup/path/skill-count/agent-count; v2 (--all / --include) output is backup/path/<resource>=<count>...; restore output is action/resource/name (prefixed with dry-run in preview).'}</p>
    <CodeBlock language="text" code={'backup\t"/Users/example/backups/ctxbin.json"\t8\t3\nbackup\t"/Users/example/backups/ctxbin-full.json"\tskill=8\tagent=3\tbranch=4\tctx=5\ndry-run\tcreate\tbranch\t"ctxbin/feat/viewer"\ndry-run\treplace\tagent\t"reviewer"'} />
    <p>{ko ? '실제 클라이언트 설치에는 ' : 'For native client installation, use '}<span onClick={() => navigateTo('/commands/sync')} class="text-indigo-600 hover:underline cursor-pointer">sync</span>.</p>
  </div>
);

export const BackupRestore = mount(() => () => page(false));
export const BackupRestoreKo = mount(() => () => page(true));
