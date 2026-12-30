import { mount } from 'lithent';
import { CodeBlock } from '@/components/CodeBlock';
import { navigateTo } from '@/store';

const usageSnippet = (ko: boolean) => `# ${ko ? '기본 포트(4317, 사용 중이면 자동 폴백)로 로컬 웹 뷰어 실행 및 브라우저 자동 오픈' : 'Launch the local web viewer (default port 4317 with automatic fallback) and open your browser'}
npx ctxbin viewer

# ${ko ? '브라우저 자동 오픈 없이 지정 포트로 실행' : 'Bind a specific port without opening a browser'}
npx ctxbin viewer --port 4317 --no-open

# ${ko ? '특정 프로젝트로 초기 필터 지정 (git 저장소 안에서는 현재 프로젝트 자동 선택)' : 'Set initial project filter (defaults to the current git project inside a repo)'}
npx ctxbin viewer --project my-project

# ${ko ? '읽기 전용 모드 (모든 수정·삭제 API 403 차단 및 UI 편집 버튼 숨김)' : 'Read-only mode (blocks all write APIs with 403 and hides mutation controls)'}
npx ctxbin viewer --readonly`;

const page = (ko: boolean) => (
  <div class="page-sheet">
    <h1>{ko ? 'viewer 명령어 (로컬 웹 UI)' : 'viewer Command (Local Web UI)'}</h1>
    <p>{ko
      ? 'Upstash Redis에 저장된 branch, ctx, skill, agent 데이터를 브라우저에서 한눈에 조회하고 관리할 수 있는 초경량 로컬 웹 대시보드입니다. Node 내장 HTTP 서버와 빌드 타임 번들링된 Lithent UI로 동작하며 추가 런타임 의존성이 없습니다.'
      : 'A lightweight local web dashboard to browse and manage stored branch and ctx entries—and inspect skill and agent entries—right in your browser. Built with Node\'s built-in HTTP server and a build-time bundled Lithent UI with zero added runtime dependencies.'}</p>

    <h2>{ko ? '사용법' : 'Usage'}</h2>
    <CodeBlock language="bash" code={usageSnippet(ko)} />

    <table>
      <thead><tr><th>{ko ? '옵션' : 'Option'}</th><th>{ko ? '설명' : 'Description'}</th></tr></thead>
      <tbody>
        <tr><td><code>--port &lt;port&gt;</code></td><td>{ko ? '바인딩할 로컬 포트(0..65535). 생략하면 4317을 사용하고, 이미 사용 중이면 빈 포트로 자동 폴백합니다. 명시한 포트가 사용 중이면 즉시 실패합니다.' : 'Local port to bind (0..65535). Defaults to 4317 with automatic fallback to a free ephemeral port when omitted; fails fast if an explicit port is busy.'}</td></tr>
        <tr><td><code>--no-open</code></td><td>{ko ? '시스템 기본 브라우저를 자동으로 열지 않고 접속 URL만 출력합니다.' : 'Print the listening URL without opening the system browser.'}</td></tr>
        <tr><td><code>--project &lt;name&gt;</code></td><td>{ko ? 'Branches·Contexts 탭의 초기 프로젝트 필터를 지정합니다. git 저장소 안에서 생략하면 현재 저장소 프로젝트가 기본 선택됩니다.' : 'Initial project filter for Branches and Contexts tabs. Defaults to the current git repository project when run inside git.'}</td></tr>
        <tr><td><code>--readonly</code></td><td>{ko ? '모든 쓰기 요청(POST/PUT/DELETE)을 HTTP 403으로 차단하고 UI의 생성·편집·삭제 버튼을 숨깁니다.' : 'Disable all write endpoints (HTTP 403) and hide create, edit, done/reopen, and delete controls in the UI.'}</td></tr>
      </tbody>
    </table>

    <h2>{ko ? '제공 탭 및 기능' : 'Tabs & Capabilities'}</h2>
    <table>
      <thead><tr><th>{ko ? '탭' : 'Tab'}</th><th>{ko ? '모드' : 'Mode'}</th><th>{ko ? '주요 기능' : 'Capabilities'}</th></tr></thead>
      <tbody>
        <tr>
          <td><strong>Branches</strong> (<code>branch</code>)</td>
          <td>{ko ? '조회 + 관리' : 'Read & Manage'}</td>
          <td>{ko ? '프로젝트·상태(active/done)·검색 필터, [ctx] 배지 클릭 시 연결된 컨텍스트로 이동, Copy resume 프롬프트 복사, 현재 Git 저장소 한정 수동 Check git(원격 origin에 없는 브랜치에 gone? 배지 표시), 브랜치 생성·설명 수정·Mark Done/Reopen, 삭제 확인 모달(withCtx 기본 해제).' : 'Project, status (active/done), and search filters; click [ctx] to jump to the linked context; Copy resume prompt; opt-in Check git for the current local git repo (flags branches missing from origin with gone?); create, edit description, Mark Done / Reopen, and delete with confirmation (withCtx unchecked by default).'}</td>
        </tr>
        <tr>
          <td><strong>Contexts</strong> (<code>ctx</code>)</td>
          <td>{ko ? '조회 + 관리' : 'Read & Manage'}</td>
          <td>{ko ? 'HKEYS ctx 지연 목록 + 선택 시 HGET, 대응 branch 상태 배지(active/done/unlinked) 및 필터, Open branch → 이동, 미연결 키에서 + Track branch 바로 등록, Copy resume 프롬프트 복사, ctxbin-meta@1 메타데이터 분리, XSS-safe 마크다운 Preview/Raw 토글, 생성·편집·삭제.' : 'Lazy HKEYS ctx list + on-demand HGET; bidirectional branch status badges (active/done/unlinked) and filter; Open branch → navigation; inline + Track branch for unlinked keys; Copy resume prompt; separated ctxbin-meta@1 metadata; XSS-safe Markdown Preview / Raw toggle; create, edit, and delete.'}</td>
        </tr>
        <tr>
          <td><strong>Skills</strong> (<code>skill</code>)</td>
          <td>{ko ? '읽기 전용' : 'Read-only'}</td>
          <td>{ko ? '저장 타입(markdown / skillref / skillpack) 자동 감지. 마크다운 Preview/Raw, skillref GitHub 저장소·경로·커밋 카드, skillpack 아카이브 용량 및 파일 목록 조회 + CLI 로드 명령 복사.' : 'Detects stored type (markdown / skillref / skillpack). Renders Markdown Preview/Raw, structured GitHub cards for skillref, and archive size + file list for skillpack with copyable CLI load commands.'}</td>
        </tr>
        <tr>
          <td><strong>Agents</strong> (<code>agent</code>)</td>
          <td>{ko ? '읽기 전용' : 'Read-only'}</td>
          <td>{ko ? 'HKEYS agent 지연 목록, 메타데이터 배너, 마크다운 Preview/Raw 토글 및 복사.' : 'Lazy HKEYS agent list, metadata banner, Markdown Preview / Raw toggle, and copy.'}</td>
        </tr>
      </tbody>
    </table>

    <h2>{ko ? '로컬 보안 모델' : 'Local Security Model'}</h2>
    <ul>
      <li>{ko ? '127.0.0.1 루프백 인터페이스에만 바인딩하며 외부 네트워크에 노출되지 않습니다.' : 'Binds strictly to 127.0.0.1 (never 0.0.0.0 or external network interfaces).'}</li>
      <li>{ko ? 'Upstash 토큰(CTXBIN_STORE_TOKEN)은 로컬 Node 서버 내부에서만 사용되며 브라우저 HTML, JS 번들, API 응답으로 절대 전달되지 않습니다.' : 'Upstash credentials (CTXBIN_STORE_TOKEN) stay strictly server-side and are never exposed to the browser, HTML, JS bundle, or API responses.'}</li>
      <li>{ko ? '모든 /api/* 요청은 Host·Origin 헤더와 세션별 랜덤 X-Ctxbin-Token 헤더를 검증해 CSRF와 DNS 리바인딩을 차단합니다.' : 'Every /api/* request validates Host, Origin, and a per-session random X-Ctxbin-Token header to block CSRF and DNS rebinding.'}</li>
      <li>{ko ? '마크다운 프리뷰는 innerHTML 없이 Lithent 가상 DOM으로 직접 렌더링하며 http/https 외 스킴 링크와 원본 HTML 실행을 차단합니다.' : 'Markdown preview renders directly into Lithent virtual DOM nodes without innerHTML, blocking raw HTML execution and non-http(s) links.'}</li>
      <li>{ko ? '브랜치 완료나 삭제는 Redis 레코드에만 적용되며 로컬·원격 git 브랜치는 절대 삭제하지 않습니다.' : 'Branch done/delete actions only touch Redis records and never delete local or remote git branches.'}</li>
    </ul>

    <p>{ko ? '관련 명령어: ' : 'Related: '}<span onClick={() => navigateTo('/commands/branch')} class="text-indigo-600 hover:underline cursor-pointer">{ko ? 'branch 명령어' : 'branch commands'}</span>{ko ? ', ' : ', '}<span onClick={() => navigateTo('/commands/ctx')} class="text-indigo-600 hover:underline cursor-pointer">{ko ? 'ctx 명령어' : 'ctx commands'}</span>{ko ? ', ' : ', '}<span onClick={() => navigateTo('/reference/storage')} class="text-indigo-600 hover:underline cursor-pointer">{ko ? '저장소 모델' : 'Storage Model'}</span>.</p>
  </div>
);

export const ViewerCommand = mount(() => () => page(false));
export const ViewerCommandKo = mount(() => () => page(true));
