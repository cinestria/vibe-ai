<script lang="ts">
	// [WHY 2026-12-06] 로컬 에이전트 — 스튜디오에서 지시하면 gpu1 로컬 모델(Basalt Qwen4)이 Claude Code(`bin/llm-local`)로
	//   실행마다 새 git 워크트리(local/<id>)에서 일하고, 끝나면 서버가 커밋·푸시한다(사용자: 「클로드에서 작업하는것 처럼」).
	//   서버 = `#lib/server/local-agent`(설계·결정 셋은 거기 머리말). 로컬 스튜디오(vite dev) 전용.
	//   🔑 푸시: 턴이 끝나면 local/<id> 브랜치만 푸시. main 병합·푸시 = 버튼 → 다이얼로그에서 «병합 전 검사» 한 번 → 통과하면 진행
	//     (2026-12-07 사용자 「자동 main 병합 모드는 빼고 버튼 → 다이얼로그 검사 → 성공하면 병합 푸시」 · main 푸시 = 배포 경로).
	//   🔑 검사기(guard.py)가 «확인»으로 판정한 명령은 여기 승인 카드로 온다 — 누를 때까지 에이전트가 멈춰 기다린다(10분 넘기면 거부).
	//   🔑 검사 = main 병합 직전 다이얼로그에서 한 번(bin/llm-local-check). 턴마다 도는 «턴 끝 확인 + 모델 되돌림»은 지웠다
	//     (2026-12-07 사용자 「사람이랑 AI 가 작업할 땐 거의 못 쓴다 — 삭제」). 실행마다 전용 시험 DB(LOCAL_PG_URL).
	//   사건 = 서버 NDJSON(user · init · text · think · tool · tool_result · approval · approval_done · commit · push · merged · result · status · log · error
	//     · check_start · check · hold · deploy_proposal · deploy_start · deploy_log · deploy_done · deploy_reject · usage · queued · unqueued · queue_cleared).
	//   🔑 배포(2026-12-07 사용자 「준비는 Qwen, 실행은 화면 배포 버튼」): 모델은 ```deploy 로 제안만, 카드의 «배포»를 사람이 누르면
	//     서버가 bin/deploy-* 를 DEPLOY_REF=<병합 sha> 로 돌린다(게이트 = 스크립트 안의 predeploy-check). 실자금 대상은 한 번 더 묻는다.
	//   🔑 오른쪽 터미널 패널(2026-12-07 사용자 「클로드처럼 오른쪽에 터미널 창」): 그 실행 워크트리의 샌드박스 셸 + 병합 전 검사 출력
	//     (check_log). 병합 전 검사 명령은 서버가 바뀐 파일로 고른다(2026-12-09 · local-agent-checks).
	import { onMount, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { page } from '$app/state';
	import { renderLlm } from '#lib/llm-markdown.ts';
	// [WHY 2026-12-12] 코드 블록 «복사» — 띠는 renderLlm 이 그리고(`#lib/code-copy`), 클릭은 .md 한 곳에서 위임으로 받는다(Chat 탭과 같은 것).
	import { handleCodeCopy } from '#lib/code-copy.ts';
	import TopBar from '#lib/components/TopBar.svelte';
	import AgentTerminal from '#lib/components/AgentTerminal.svelte';
	import AgentSidebar, { STATUS_LABEL } from '#lib/components/AgentSidebar.svelte';
	import AgentScheduleView from '#lib/components/AgentScheduleView.svelte';
	import AgentBgPanel from '#lib/components/AgentBgPanel.svelte';
	import AttachThumbs from '#lib/components/AttachThumbs.svelte';
	import AttachButton from '#lib/components/AttachButton.svelte';
	import SlashMenu from '#lib/components/SlashMenu.svelte';
	import { hostName } from '#lib/host-names.svelte.ts';
	import { ImageAttacher, imgSrc } from '#lib/image-attach.svelte.ts';
	import {
		THINKS,
		COMPACTS,
		KOREAN_ONLY,
		LLM_HOSTS,
		hostOptionLabel,
		hostAllowed,
		hostForModel,
		thinkForModel,
		settleModel,
		modelOptionLabel,
		prefs,
		loadPrefs,
		pageModel,
		savePrefs,
		headerSchedPrefs,
		type LlmHostState
	} from '#lib/llm-prefs.svelte.ts';
	import { normalizeProposal, proposalHead, proposalLines } from '#lib/sched-proposal.ts';
	import { foldEvents, foldSummary, indexById, reuseRows, rowKey, type FoldRow } from './fold';
	// [WHY 2026-12-10] 컨텍스트 %·색·«54k» 표기 = 순수 함수(#lib/agent-ctx · 시험 agent-ctx.test.ts) — 헤더 게이지와 사이드바가 같이 쓴다.
	import { ctxPct, ctxTone, fmtK, resolveCtxLimit } from '#lib/agent-ctx.ts';
	import { speedText, type LlmSpeed } from '#lib/llm-speed.ts';
	import { currentActivity, fmtElapsed } from '#lib/agent-activity.ts';
	// [WHY 2026-12-10] 검사 실패 → «Qwen 에게 수정 요청» 지시문 조립 = 순수 함수(#lib/merge-fix-prompt · 시험 붙음).
	import { fixRequestPrompt, fixStepLabel } from '#lib/merge-fix-prompt.ts';

	type Run = {
		id: string;
		target?: string; // 대상 이름(한 데몬이 여러 대상을 맡는다)
		branch: string;
		status: string;
		unmerged?: number; // main 에 없는 이 브랜치 커밋 수(서버가 잰다 · 병합 없이 되는 배포의 버튼 조건)
		title: string;
		created: string;
		head?: string;
		pushed?: boolean;
		merged?: string;
		check?: string;
		pgdb?: string;
		verdict?: 'pass' | 'fail';
		protectedHit?: string[];
		controlHit?: string[];
		reviewedHead?: string;
		lastCtx?: number;
		schedule?: { id: string; title: string; talked?: boolean }; // [WHY 2026-12-17] 예약 작업이 띄운 실행
		auto?: {
			on: boolean;
			cycle: number;
			max: number;
			chainId: string;
			stoppedReason?: string;
		};
	};
	type Ev = { t: string; ts?: number; [k: string]: any };

	let runs = $state<Run[]>([]);
	// [WHY 2026-12-17] 사용자 «예약을 클릭하면 다이얼로그가 아니라 클로드 처럼» — 본문에 예약 상세(AgentScheduleView). 열려 있으면 대화 칸 대신 그린다.
	//   실행을 열거나(open) 새 작업을 누르면 닫힌다 · 주소 ?sched=<id> · schedRev = 사이드바 · 상세가 서로 목록을 다시 받게.
	let sched = $state<string | null>(null);
	let schedRev = $state(0);
	function openSched(id: string) {
		void open(null);
		sched = id;
	}
	// [WHY 2026-12-10] «정리»로 내린(보관된) 실행 — /api/agent/runs?archived=1. 읽기 전용: 입력창·병합·버리기·터미널·diff 는 감추고
	//   대화 기록만 보여 준다(stream 은 기록을 한 번 내보내고 끝난다 — 서버도 조작을 «보관된 실행이다» 로 거부한다).
	let archived = $state<Run[]>([]);
	let cur = $state<string | null>(null);
	// [WHY 2026-12-13] 사용자 «글이 길어져 스크롤이 버벅인다» — 깊은 $state 프록시는 사건 1만 건을 매번 프록시로 훑었다.
	//   사건은 한 번 받으면 바뀌지 않으므로 raw(얕은 상태) — 새 사건은 배열을 바꿔 끼워 알린다(아래 스트림이 조각마다 한 번).
	let events = $state.raw<Ev[]>([]);
	// [WHY 2026-12-13] 사용자 «endless 세션» — 열 때 끝의 창만 받는다(stream?tail=). base = events[0] 의 절대 번호 ·
	//   carry = 창 앞의 상태 사건(마지막 커밋 · 병합 · 대기열 · 백그라운드 …, 서버 #lib/server/agent-log 가 골라 준다).
	//   행은 events 로만 그리고, 상태(헤더 · 병합 · 대기열 · 배지)는 carry + events 로 다시 짓는다. 위로 올리면 이전 기록을 앞에 붙인다(loadOlder).
	const TAIL = 1500;
	let base = $state(0);
	let carry = $state.raw<{ n: number; e: Ev }[]>([]);
	const stateEvents = $derived(carry.length ? carry.map((c) => c.e).concat(events) : events);
	let prompt = $state('');
	let err = $state('');
	// [WHY 2026-12-12] 사용자 «배포 눌렀는데 네트워크 에러 — 자동 재접속 기능은 없나». 데몬이 다시 뜨는 동안(판 올리기·재시작) 사건 흐름이
	//   끊기면 예전엔 빨간 «network error» 로 멈췄다 ⇒ 받은 사건 수(from)부터 다시 잇는다. 그동안은 회색 띠로만 알린다.
	let linkLost = $state('');
	let busy = $state(false);
	// [WHY 2026-12-10] 연속 실행 — 새 작업 입력 옆의 체크박스: 턴이 끝나도 다음 사이클을 새 실행으로 이어 간다(최대 autoMax 사이클).
	let autoOn = $state(false);
	let autoMax = $state(5);
	let autoInf = $state(false); // [WHY 2026-12-12] 사용자 «사이클 제한없이 무한모드» — 켜면 max 0
	let diff = $state<{ stat: string; diff: string; pending: string } | null>(null);
	let diffOpen = $state(false);
	let scroller: HTMLDivElement | undefined = $state();
	let scrollBody: HTMLDivElement | undefined = $state();
	// [WHY 2026-12-12] 사용자 «스크롤이 맨 끝이면 계속 따라 내려가고, 아니면 따라가지 않게» — 맨 끝(8px 안)에 있을 때만 붙는다.
	//   스크롤할 때마다 붙음을 다시 재고, 내용 높이가 바뀌면(사건 · 진행 줄 · 펼침) 붙어 있을 때만 끝으로 내린다.
	let stick = true;
	let lastTop = 0;
	// 스크롤 사건은 다음 프레임에 오므로 그사이 사건이 더 쌓이면 «끝이 아니다»로 읽힌다 — 위로 올린 스크롤만 붙음을 푼다.
	function onScroll() {
		if (!scroller) return;
		const t = scroller.scrollTop;
		if (atBottom()) stick = true;
		else if (t < lastTop - 2) stick = false;
		lastTop = t;
	}
	// [WHY 2026-12-12] 사용자 «펼쳐 놔도 명령·생각이 새로 생기면 다시 접힌다» — 그룹 펼침을 사람이 고른 값으로 기억한다
	//   (키 = 그룹 첫 사건 번호 · 그룹이 자라도 같다). 기억이 없으면 예전 자동값(마지막 그룹이 실행 중이면 펼침).
	const foldOpen = new SvelteMap<number, boolean>();
	let ctrl: AbortController | null = null;
	// [WHY 2026-12-09] 헤더 모델 목록 = Chat 과 같은 출처(Basalt /api/llm/status). 못 닿으면 저장된 모델만 보인다.
	let llmModels = $state<{ name: string; ctx: number | null; vision: boolean; hosts?: string[] }[]>([]);
	const modelOptions = $derived(
		llmModels.length
			? llmModels
			: prefs.model
				? [{ name: prefs.model, ctx: null, vision: false }]
				: []
	);

	// [WHY 2026-12-12] 사용자 «vibe-ai 세션을 열어놓고 다른 대상으로 이동이 가능 … 헤더에 이게 vibe-ai 세션이라는 걸 표시» — 목록은 고른 대상(쿠키)의
	//   것뿐인데 실행은 id(?run=)로 어느 대상에서든 열린다. 목록에 없는 실행은 GET /api/agent/runs/<id> 로 따로 받아 둔다(그 실행의 대상 포함).
	let foreign = $state<(Run & { archived?: boolean }) | null>(null);
	async function loadForeign(id: string) {
		const j = await fetch(`/api/agent/runs/${encodeURIComponent(id)}`)
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (cur === id) foreign = j?.run ?? null;
	}
	const run = $derived(
		runs.find((r) => r.id === cur) ?? archived.find((a) => a.id === cur) ?? (foreign?.id === cur ? foreign : null)
	);
	// 고른 대상(사이드바 🎯) — 열린 실행의 대상과 다르면 헤더가 그 실행의 대상을 눈에 띄게 보인다.
	const pickedTarget = $derived<string | null>(page.data.current ?? page.data.target?.name ?? null);
	// [WHY 2026-12-10] 지금 열려 있는 실행이 보관됐는가 — 버튼 감춤·«읽기 전용» 띠의 판정.
	const isArchived = $derived(
		!!cur && (archived.some((a) => a.id === cur) || (foreign?.id === cur && !!foreign.archived))
	);
	const status = $derived(
		[...stateEvents].reverse().find((e) => e.t === 'status' && e.v !== 'created' && e.v !== 'no-change')
			?.v ??
			run?.status ??
			''
	);
	const running = $derived(status === 'running');
	// 내용이 그대로면 앞 맵을 돌려준다(./fold indexById) — 새 맵이 생길 때마다 모든 행이 다시 그려지지 않게.
	let decidedPrev: Map<unknown, Ev> | undefined;
	let resultsPrev: Map<unknown, Ev> | undefined;
	const decided = $derived((decidedPrev = indexById(decidedPrev, events, 'approval_done')));
	const results = $derived((resultsPrev = indexById(resultsPrev, events, 'tool_result')));
	const head = $derived([...stateEvents].reverse().find((e) => e.t === 'commit')?.sha ?? run?.head);
	const merged = $derived([...stateEvents].reverse().find((e) => e.t === 'merged')?.sha ?? run?.merged);
	// [WHY 2026-12-10] 사용자 «각 작업마다 컨텍스트가 얼마나 찼는지 Claude 앱처럼 보여 줘» — 마지막 usage 사건(입력+캐시 읽기+캐시 생성)이 지금 쓴 양.
	//   한도 = 이 실행이 쓰는 모델(init 사건의 모델 → 저장된 모델) — 헤더 모델 셀렉트 «128K 컨텍스트» 라벨과 같은 출처(Basalt /api/llm/status),
	//   못 찾으면 131072. 계산·색 판정은 #lib/agent-ctx(순수 함수 · vitest). 헤더 게이지는 events 의 usage, 사이드바 목록은 run.lastCtx(서버 메타).
	const lastUsage = $derived([...stateEvents].reverse().find((e) => e.t === 'usage'));
	const runModel = $derived([...stateEvents].reverse().find((e) => e.t === 'init')?.model ?? null);
	// [WHY 2026-12-10] 사용자 «작업 호스트가 자동이면 지금 세션이 어느 머신에서 도는지 알 수 없다» — 서버가 턴 시작마다 남기는
	//   log 줄 «🖥 LLM 호스트: <host> (자동|지정)» 의 마지막 값 = 이 실행이 실제로 쓴 머신. 표시 = 상태 줄 연결 표시 + «자동» 옵션 라벨.
	const runHost = $derived(
		[...stateEvents].reverse().map((e) => (e.t === 'log' && typeof e.v === 'string' ? /LLM 호스트: (\S+)/.exec(e.v)?.[1] : null)).find(Boolean) ?? null
	);
	// [WHY 2026-12-10] 맥 예비 실행은 같은 모델 이름(init 사건)인데 한도가 64K 다 ⇒ 이 실행이 쓴 호스트(runHost)로 판정한다.
	// [WHY 2026-12-10] 모델을 고른 적이 없으면(prefs.model '') 헤더 셀렉트가 보여 주는 첫 모델이 실제로 쓰인다 — 그 한도로(예전엔
	//   128K 기본값으로 떨어져 사이드바가 1M 실행을 «ctx 279%» 로 그렸다).
	const ctxLimit = $derived(resolveCtxLimit(llmModels, [runModel, prefs.model, llmModels[0]?.name], runHost));
	const ctxTokens = $derived<number | null>(lastUsage?.ctx ?? run?.lastCtx ?? null);
	const ctxPctNow = $derived(ctxPct(ctxTokens, ctxLimit));
	const ctxToneNow = $derived(ctxTone(ctxPctNow));
	// [WHY 2026-12-10] «대기 중인 지시» 카드 — 사건에서 다시 짓는다(서버 RunMeta.queue 와 같은 순서): queued 는 뒤에 붙고(번호=자리),
	//   unqueued 는 그 번호를 제거, queue_cleared 는 전부 비우고, user(시작)는 맨 앞을 소비한다 — 제거·소비 뒤에는 번호를 다시긴다.
	type QueuedCard = { n: number; v: string };
	const queuedCards = $derived.by(() => {
		const cards: QueuedCard[] = [];
		const renumber = () => cards.forEach((c, i) => (c.n = i + 1));
		for (const e of stateEvents) {
			if (e.t === 'queued')
				cards.push({ n: Number(e.n) || cards.length + 1, v: String(e.v ?? '') });
			else if (e.t === 'unqueued') {
				const i = cards.findIndex((c) => c.n === e.n);
				if (i >= 0) cards.splice(i, 1);
				renumber();
			} else if (e.t === 'queue_cleared') cards.length = 0;
			else if (e.t === 'user' && cards.length) {
				cards.shift();
				renumber();
			}
		}
		return cards;
	});
	// [WHY 2026-12-10] «백그라운드 N» 배지 — 사건에서 다시 짓는다(bg_started 뒤에 bg_done/bg_stopped 이 상태를 덮는다).
	//   정본 목록은 패널이 서버에서 받는다(RunMeta.bgJobs — 서버 재시작 뒤 확인까지). 배지는 «돌고 있는 수»가 기준이다.
	const bgJobsView = $derived.by(() => {
		const m = new Map<string, { id: string; label: string; status: string }>();
		for (const e of stateEvents) {
			if (e.t === 'bg_started') m.set(String(e.id), { id: String(e.id), label: String(e.label ?? ''), status: 'running' });
			else if (e.t === 'bg_done') {
				const j = m.get(String(e.id));
				if (j) j.status = e.ok ? 'done' : 'failed';
			} else if (e.t === 'bg_stopped') {
				const j = m.get(String(e.id));
				if (j) j.status = 'stopped';
			}
		}
		return [...m.values()];
	});
	const bgRunning = $derived(bgJobsView.filter((j) => j.status === 'running').length);
	let bgPanelOpen = $state(false);
	// [WHY 2026-12-10] 사용자 «연속된 도구 호출을 Claude 앱처럼 접어» — think·tool 연속 구간을 한 행으로 묶는다(순수 함수 ./fold · 시험 fold.test.ts).
	//   [WHY 2026-12-13] 앞 결과와 같은 행은 같은 객체로(reuseRows) · 키 = 첫 사건 번호 ⇒ 새 사건에 바뀐 행만 다시 그린다.
	let rowsPrev: FoldRow<Ev>[] = [];
	const rows = $derived((rowsPrev = reuseRows(rowsPrev, foldEvents(events, base))));
	const lastRowKey = $derived(rows.length ? rowKey(rows[rows.length - 1]) : -1);
	// [WHY 2026-12-13] 생각·도구 출력은 펼쳤을 때만 그린다(긴 실행 = 숨은 글 360만 자가 DOM 에 있었다). 키 = 사건 번호.
	const detailOpen = new SvelteSet<number>();
	function toggleDetail(i: number, ev: Event) {
		if ((ev.currentTarget as HTMLDetailsElement).open) detailOpen.add(i);
		else detailOpen.delete(i);
	}
	// 배포 제안별 최신 상태·로그(사건에서 다시 짓는다 — 서버 기록과 같은 출처)
	const deployState = $derived.by(() => {
		const m = new Map<string, { state: string; code?: number; cmd?: string; log: string[] }>();
		for (const e of stateEvents) {
			if (!String(e.t).startsWith('deploy_')) continue;
			// [WHY 2026-12-14] 거부 = 한 사건에 여러 id(뒤에 매달린 순서 제안까지 · 서버 rejectChain)
			if (e.t === 'deploy_reject') {
				for (const id of e.ids ?? []) m.set(id, { ...(m.get(id) ?? { log: [] }), state: 'rejected' });
				continue;
			}
			const d = m.get(e.id) ?? { state: 'proposed', log: [] };
			if (e.t === 'deploy_start') Object.assign(d, { state: 'running', cmd: e.cmd });
			else if (e.t === 'deploy_log') d.log.push(e.v);
			else if (e.t === 'deploy_done')
				Object.assign(d, { state: e.ok ? 'ok' : e.lost ? 'lost' : 'fail', code: e.code });
			m.set(e.id, d);
		}
		return m;
	});
	// [WHY 2026-12-17] 사용자 «만들어 주고 코드도 같은 방식으로» — 모델의 예약 제안(답 끝 ```schedule)별 상태. 반영 · 거부 = sched_proposal_done.
	const schedPropState = $derived.by(() => {
		const m = new Map<string, { state: string; sched?: string }>();
		for (const e of stateEvents) if (e.t === 'sched_proposal_done') m.set(e.id, { state: e.state, sched: e.sched });
		return m;
	});
	async function schedAction(e: Ev, action: 'sched_apply' | 'sched_reject') {
		if (!cur) return;
		const p = normalizeProposal(e.p);
		if (!p) return;
		if (action === 'sched_apply' && p.op === 'delete' && !confirm(`예약 «${p.title}» 을(를) 지운다 — 되돌릴 수 없다(이미 띄운 작업은 남는다).`)) return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${cur}/action`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				// 만들기의 실행 설정 = 지금 Code 헤더 값(예약 창의 «새 예약»과 같다)
				body: JSON.stringify({ action, sched: e.id, ...(action === 'sched_apply' && p.op === 'create' ? { prefs: headerSchedPrefs(false) } : {}) })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			schedRev++;
		} catch (x) {
			err = String((x as Error).message ?? x);
		} finally {
			busy = false;
		}
	}
	const deployingNow = $derived([...deployState.values()].some((d) => d.state === 'running'));
	// [WHY 2026-12-12] 배포 카드의 «올릴 판»과 잠금 사유 — 서버 pickRef(local-agent-deploy.ts)와 같은 순서다. 여기는 표시용이고
	//   서버가 누르는 순간 다시 잰다. 잠기는 사유는 셋뿐: 검사 실패 · 앞 배포 미완 · main 에 없는 커밋.
	function deployGate(e: Ev): { ref?: string; kind?: string; why?: string } {
		if (run?.verdict === 'fail') return { why: '병합 전 검사 실패 — 배포 안 함' };
		const before = e.after ? deployState.get(e.after) : undefined;
		if (before && before.state !== 'ok') return { why: '앞 배포가 끝난 뒤에 열린다' };
		if ((run?.unmerged ?? 0) > 0) return { why: `main 에 없는 커밋 ${run?.unmerged}개 — 먼저 «main 에 병합»` };
		if (merged) return { ref: merged, kind: '이 실행의 병합 sha' };
		if (e.pin) return { ref: e.pin, kind: '제안 때의 main · 병합할 것 없음' };
		return { why: '올릴 판을 정하지 못했다 — 배포를 다시 제안받는다' };
	}
	const shipsLine = (x: { from: string; to: string; commits: number; guarded: number }) =>
		x.commits === 0
			? `지금 도는 판 ${x.from.slice(0, 9)} 과 같다 — 새로 실리는 커밋 없음`
			: `지금 도는 판 ${x.from.slice(0, 9)} → ${x.to.slice(0, 9)} · 같이 실리는 커밋 ${x.commits}개${x.guarded ? ` · 그중 보호 경로 ${x.guarded}개` : ''}`;
	// 병합 전 검사 출력(터미널 패널의 «검사 출력» 탭) — 검사마다 머리줄 · 줄들 · 판정
	const checkLines = $derived.by(() => {
		const out: { k: 'h' | 'l' | 'ok' | 'bad'; v: string }[] = [];
		for (const e of stateEvents) {
			if (e.t === 'check_start') out.push({ k: 'h', v: `── 병합 전 검사 · $ ${e.cmd}` });
			else if (e.t === 'check_log') out.push({ k: 'l', v: e.v });
			else if (e.t === 'check')
				out.push({
					k: e.ok ? 'ok' : 'bad',
					v: e.ok ? `✅ 통과 · ${((e.ms ?? 0) / 1000).toFixed(0)}초` : `❌ 실패(코드 ${e.code})`
				});
		}
		return out;
	});
	const checkRunning = $derived.by(() => {
		const last = [...stateEvents].reverse().find((e) => e.t === 'check_start' || e.t === 'check');
		return last?.t === 'check_start';
	});
	const TERM_KEY = 'local-agent:term';
	let termOpen = $state(false);
	let termWidth = $state(560);
	function toggleTerm() {
		termOpen = !termOpen;
		localStorage.setItem(TERM_KEY, JSON.stringify({ open: termOpen, width: termWidth }));
	}
	function dragSplit(ev: PointerEvent) {
		const x0 = ev.clientX;
		const w0 = termWidth;
		const move = (e: PointerEvent) =>
			(termWidth = Math.max(320, Math.min(window.innerWidth - 520, w0 + (x0 - e.clientX))));
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			localStorage.setItem(TERM_KEY, JSON.stringify({ open: termOpen, width: termWidth }));
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	// [WHY 2026-12-14] 사용자 «배포할때 거부 기능이 없네?» — 제안을 닫는다. 뒤에 매달린 순서 제안(after)은 앞이 성공해야 열리므로 같이 닫힌다.
	async function rejectDeploy(e: Ev) {
		if (!cur) return;
		const tail = events.some((x) => x.t === 'deploy_proposal' && x.after === e.id) ? '\n뒤에 이어지는 배포 제안도 같이 닫힙니다.' : '';
		if (!confirm(`배포 제안을 거부합니다: bin/${e.script} ${(e.args ?? []).join(' ')}`.trim() + tail)) return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${cur}/action`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'deploy_reject', deploy: e.id })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
		} catch (x) {
			err = String((x as Error).message ?? x);
		} finally {
			busy = false;
		}
	}

	async function deploy(e: Ev) {
		if (!cur) return;
		const target = `bin/${e.script} ${(e.args ?? []).join(' ')}`.trim();
		// [WHY 2026-12-12] 올릴 판·잠금 사유는 deployGate 한 곳 — 확인 창도 카드와 같은 말을 한다.
		const g = deployGate(e);
		if (!g.ref) return;
		const ships = e.ships && e.ships.to === g.ref ? `\n${shipsLine(e.ships)}` : '';
		const msg =
			`${e.money ? '🔴 실자금 배포입니다: ' : '배포: '}${target}\n올릴 판 ${shortSha(g.ref)} (${g.kind})${ships}` +
			(e.script === 'deploy-agentd' ? '\n그 데몬이 잠깐 꺼졌다 다시 뜹니다(도는 모델 턴은 이어 붙습니다).' : '') +
			`\n배포 스크립트의 predeploy-check 가 먼저 돕니다. ${e.money ? '정말 배포할까요?' : '계속할까요?'}`;
		if (!confirm(msg)) return;
		if (e.money && !confirm('마지막 확인 — 실자금 집행기 배포를 시작합니다.')) return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${cur}/action`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'deploy', deploy: e.id })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
		} catch (x) {
			err = String((x as Error).message ?? x);
		} finally {
			busy = false;
		}
	}

	async function loadRuns() {
		const r = await fetch('/api/agent/runs');
		const j = await r.json();
		if (!r.ok) {
			err = j.error ?? `목록 ${r.status}`;
			return;
		}
		runs = j.runs;
		// 열린 실행이 이 목록(고른 대상)에 없으면 따로 다시 받는다 — 상태 · 커밋 · 병합 표시가 낡지 않게.
		if (cur && !runs.some((x) => x.id === cur) && !archived.some((x) => x.id === cur)) void loadForeign(cur);
	}

	// [WHY 2026-12-10] 보관 목록(사이드바 «보관됨» 탭) — 작업 목록과 같은 태도(실패면 err 에 사유).
	async function loadArchived() {
		const r = await fetch('/api/agent/runs?archived=1');
		const j = await r.json();
		if (!r.ok) {
			err = j.error ?? `보관 목록 ${r.status}`;
			return;
		}
		archived = j.runs;
	}

	async function open(id: string | null) {
		sched = null;
		ctrl?.abort();
		cur = id;
		events = [];
		base = 0;
		carry = [];
		olderErr = '';
		diff = null;
		diffOpen = false;
		err = '';
		stick = true; // 실행을 열면 맨 끝부터
		lastTop = 0;
		foldOpen.clear();
		detailOpen.clear();
		if (!id) return;
		if (!runs.some((x) => x.id === id) && !archived.some((x) => x.id === id)) void loadForeign(id);
		linkLost = '';
		ctrl = new AbortController();
		const my = ctrl;
		// [WHY 2026-12-10] 사용자 «오토모드 아래 것(지난 사이클)을 누르면 위 것으로 리디렉트». 스트림은 from=0 으로 지난 기록을 처음부터 다시
		//   흘려 보내는데, 그 안의 «auto_next» 까지 «방금 일어난 일»로 읽어 따라갔다 ⇒ 연 뒤에 생긴(실시간) auto_next 만 따라간다.
		const openedAt = Date.now();
		let tries = 0;
		stream: for (;;) {
		try {
			const r = await fetch(`/api/agent/runs/${id}/stream?from=${base + events.length}&tail=${TAIL}`, { signal: my.signal });
			// 4xx = 그 실행이 없다(지워짐) — 다시 잇지 않는다. 5xx·끊김 = 데몬이 다시 뜨는 중 — 아래에서 다시 잇는다.
			if (r.status >= 400 && r.status < 500) {
				err = (await r.json().catch(() => null))?.error ?? `스트림 ${r.status}`;
				return;
			}
			if (!r.ok || !r.body) throw new Error(`스트림 ${r.status}`);
			if (tries) {
				tries = 0;
				linkLost = '';
				void loadRuns().catch(() => {});
			}
			const reader = r.body.getReader();
			const dec = new TextDecoder();
			let buf = '';
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buf += dec.decode(value, { stream: true });
				// [WHY 2026-12-13] events 가 raw 라 push 로는 화면이 모른다 — 한 조각의 사건을 모아 배열째 한 번 바꿔 끼운다
				//   (처음 열 때 기록 1만 건도 조각 수만큼만 다시 그린다). 중간에 끊기면 못 붙인 것은 from=events.length 로 다시 받는다.
				const batch: Ev[] = [];
				const cbatch: { n: number; e: Ev }[] = [];
				let i: number;
				while ((i = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					if (!line.trim()) continue;
					const e = JSON.parse(line) as Ev;
					if (e.t === 'ping') continue;
					if (cur !== id) break stream; // 화면이 다른 곳으로 이미 갔다(연속 실행 따라가기·직접 이동) — 이 스트림은 여기까지
					// 창 머리(from=0 으로 열 때만 온다) — 창 시작 번호 · 그 앞 상태 사건. 옛 데몬은 보내지 않는다(base 0 그대로).
					if (e.t === 'window') {
						base = Number(e.base) || 0;
						carry = [];
						continue;
					}
					if (e.t === 'carry') {
						cbatch.push({ n: Number(e.n), e: e.e as Ev });
						continue;
					}
					batch.push(e);
					if (['status', 'commit', 'push', 'merged', 'auto_stopped'].includes(e.t)) loadRuns();
					// [WHY 2026-12-10] 사이드바 % = run.lastCtx — 서버가 메타에 저장하지만 목록 fetch 없이 화면 목록에도 즉시 갱신한다
					if (e.t === 'usage' && cur && typeof e.ctx === 'number') {
						const rr = runs.find((x) => x.id === cur);
						if (rr) rr.lastCtx = e.ctx;
					}
					// [WHY 2026-12-10] 연속 실행 — 다음 사이클이 떴으면 화면이 따라간다. 단 이 사슬 실행을 보고 있을 때만
					//   (그 사이에 다른 실행을 열어 봤으면 cur !== id 라 따라잡지 않는다).
					if (e.t === 'auto_next' && typeof e.id === 'string' && cur === id && typeof e.ts === 'number' && e.ts >= openedAt - 2000) {
						void open(e.id);
						break stream;
					}
				}
				if (cbatch.length) carry = carry.concat(cbatch);
				if (batch.length) {
					events = events.concat(batch);
					// 사건이 올 때마다 — 붙어 있으면 끝으로(그림이 그려지지 않는 뒤쪽 탭에서는 ResizeObserver 가 늦으므로 함께 둔다)
					if (stick) tick().then(scrollDown);
				}
			}
		} catch {
			/* 끊김 — 아래에서 다시 잇는다 */
		}
		// 산 실행의 흐름은 서버가 먼저 닫지 않는다 ⇒ 여기 왔으면 끊긴 것. 보관된 실행(한 번 내보내고 끝)·다른 화면이면 그만.
		if (my.signal.aborted || cur !== id || isArchived) return;
		tries++;
		linkLost = `데몬 연결이 끊겼다 — 재접속 중…${tries > 1 ? ` (${tries}번째)` : ''}`;
		await new Promise((res) => setTimeout(res, Math.min(1000 * 2 ** (tries - 1), 5000)));
		if (my.signal.aborted || cur !== id) return;
		}
	}

	// [WHY 2026-12-13] 이전 기록 — 맨 위 표지(olderEl)가 보이면(사람이 위로 올려 읽는 중일 때만) 창 앞의 TAIL 건을 앞에 붙인다.
	//   붙인 만큼 스크롤을 내려 보던 자리를 지킨다. 그만큼 앞의 상태 사건(carry)은 진짜 사건과 겹치므로 버린다.
	let loadingOlder = $state(false);
	let olderErr = $state('');
	let olderEl: HTMLDivElement | undefined = $state();
	async function loadOlder() {
		const id = cur;
		if (!id || base === 0 || loadingOlder) return;
		loadingOlder = true;
		olderErr = '';
		try {
			const r = await fetch(`/api/agent/runs/${id}/events?before=${base}&limit=${TAIL}`);
			const j = await r.json().catch(() => ({}));
			if (!r.ok || !Array.isArray(j.events)) throw new Error(j.error ?? `이전 기록 ${r.status}`);
			if (cur !== id) return;
			const h0 = scroller?.scrollHeight ?? 0;
			const t0 = scroller?.scrollTop ?? 0;
			events = (j.events as Ev[]).concat(events);
			base = Number(j.from) || 0;
			carry = carry.filter((c) => c.n < base);
			await tick();
			if (scroller) scroller.scrollTop = t0 + (scroller.scrollHeight - h0);
			lastTop = scroller?.scrollTop ?? 0;
		} catch (x) {
			olderErr = String((x as Error).message ?? x);
		} finally {
			loadingOlder = false;
		}
	}
	$effect(() => {
		if (!olderEl || !scroller) return;
		const io = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && !stick && void loadOlder(), {
			root: scroller,
			rootMargin: '800px 0px 0px 0px'
		});
		io.observe(olderEl);
		return () => io.disconnect();
	});

	function atBottom() {
		return !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 8;
	}
	function scrollDown() {
		scroller?.scrollTo({ top: scroller.scrollHeight });
	}
	$effect(() => {
		if (!scrollBody) return;
		const ro = new ResizeObserver(() => stick && scrollDown());
		ro.observe(scrollBody);
		return () => ro.disconnect();
	});

	// [WHY 2026-12-09] 그림 붙여넣기·놓기·📎 = Chat(/llm) 과 같은 공용 첨부(`#lib/image-attach.svelte`) — 사용자 «Code 에도, 공통 UI 로».
	//   서버가 그림을 실행 워크트리의 .cache/agent-attach/ 에 두고 지시 끝에 경로를 붙인다 — 모델은 Read 도구로 본다(Basalt 가 그림을 읽는 것 실측).
	let promptEl: HTMLTextAreaElement | undefined = $state();
	let slashMenu: SlashMenu | undefined = $state();
	const att = new ImageAttacher({ max: 8, after: () => promptEl?.focus() });

	async function send() {
		const p = prompt.trim();
		// [WHY 2026-12-10] 일하는 중에도 보낸다 — 서버가 대기열에 쌓고(queued 사건 → «대기 중인 지시» 카드) 턴이 끝나면 이어서 시작한다.
		if ((!p && !att.refs.length) || busy || att.busy) return;
		busy = true;
		err = '';
		// [WHY 2026-12-12] 사용자 «엔터를 치면 입력창에 잠시 머물다 대화창으로 간다». 글은 보내는 순간 비우고(실패하면 되돌린다),
		//   새 실행이면 목록을 기다리지 않고 바로 연다(서버도 준비를 뒤로 미뤄 id 를 바로 준다 — local-agent startRunWith).
		const sent = prompt;
		const refs = att.refs.length ? [...att.refs] : undefined;
		prompt = '';
		try {
			const r = await fetch('/api/agent/runs', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				// [WHY 2026-12-09] 헤더의 모델·생각·인터넷·한국어 고정 = 공용 설정(#lib/llm-prefs) — 서버가 bin/llm-local 환경변수로 넘긴다.
				body: JSON.stringify({
					prompt: p,
					images: refs,
					runId: cur ?? undefined,
					model: prefs.model || undefined,
					think: prefs.think,
					compact: prefs.compact,
					web: prefs.webOn,
					korean: prefs.koreanOnly,
					host: prefs.llmHost,
					// [WHY 2026-12-10] 연속 실행 = 새 작업 시작에만(Svelte 에서도 cur 있으면 체크박스 비활성 · 서버도 runId+auto 거부)
					...(!cur && autoOn
						? { auto: { max: autoInf ? 0 : Number.isFinite(autoMax) ? Math.min(50, Math.max(1, Math.round(autoMax))) : 5 } }
						: {})
				})
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			att.clear();
			if (j.id !== cur) open(j.id);
			void loadRuns();
		} catch (e) {
			if (!prompt) prompt = sent; // 보내지 못했다 — 쓴 글을 돌려준다(그 사이 새로 쓴 글이 있으면 그대로)
			err = String((e as Error).message ?? e);
		} finally {
			busy = false;
		}
	}

	// [WHY 2026-12-10] «연속 실행 재개» — 헤더 설정을 같이 보낸다(다음 사이클 턴이 그 값으로 돈다).
	async function resumeAuto() {
		if (!cur) return;
		const r = await fetch(`/api/agent/runs/${cur}/action`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				action: 'auto_resume',
				prefs: { model: prefs.model || undefined, think: prefs.think, compact: prefs.compact, web: prefs.webOn, korean: prefs.koreanOnly, host: prefs.llmHost }
			})
		});
		const d = await r.json().catch(() => ({}));
		if (!r.ok) alert(d.error ?? '연속 실행을 재개하지 못했다');
		loadRuns();
	}
	async function act(action: 'stop' | 'auto_stop' | 'auto_max' | 'push' | 'discard' | 'control_reviewed', extra: Record<string, unknown> = {}) {
		if (!cur) return;
		if (
			action === 'discard' &&
			!confirm(
				'이 실행의 워크트리와 로컬 브랜치를 지웁니다(원격에 푸시한 브랜치는 남습니다). 계속할까요?'
			)
		)
			return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${cur}/action`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action, ...extra })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
			await loadRuns();
		} catch (e) {
			err = String((e as Error).message ?? e);
		} finally {
			busy = false;
		}
	}

	// [WHY 2026-12-10] «대기 중인 지시» 카드의 취소 — 서버가 queue 에서 제거하고 unqueued 사건(카드가 사라짐)을 낸다.
	async function unqueue(n: number) {
		if (!cur) return;
		busy = true;
		err = '';
		try {
			const r = await fetch(`/api/agent/runs/${cur}/action`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'unqueue', n })
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `${r.status}`);
		} catch (e) {
			err = String((e as Error).message ?? e);
		} finally {
			busy = false;
		}
	}

	// ── 병합 다이얼로그: 검사 한 번 → 통과하면 main 병합·푸시(서버 checkAndMerge · 진행은 사건으로 흐른다) ──
	// [WHY 2026-12-09] 검사 명령 칸·«터미널 마지막 명령»은 지웠다(사용자 «시스템이 자동으로 검사») — 서버가 바뀐 파일로 고르고
	//   (`/check-plan` · `#lib/server/local-agent-checks`), 다이얼로그는 그 목록만 보여 준다.
	type Plan = {
		steps: { label: string; cmd: string; files: number }[];
		unchecked: string[];
		files: number;
	};
	let mergeOpen = $state(false);
	let plan = $state<Plan | null>(null);
	let planErr = $state('');
	let mergeErr = $state('');
	let mergeBox: HTMLPreElement | undefined = $state();
	const lastIdx = (t: string) => stateEvents.findLastIndex((e) => e.t === t);
	const mergeView = $derived.by(() => {
		const i = lastIdx('merge_check');
		if (i < 0) return null;
		const evs = stateEvents.slice(i);
		const done = evs.find((e) => e.t === 'merge_done');
		const p = evs.find((e) => e.t === 'merge_plan');
		return {
			steps: (p?.steps ?? []) as { label: string; files: number }[],
			lines: evs.filter((e) => e.t === 'check_log').map((e) => e.v as string),
			check: evs.find((e) => e.t === 'check'),
			done
		};
	});
	const merging = $derived(!!mergeView && !mergeView.done);
	// [WHY 2026-12-10] 검사 실패 = 이번 merge_check 의 check 사건이 통과 못 함 — 다시 검사를 누르면 새 merge_check 가 나와
	//   잘라냄이 갱신되니 실패 상태는 저절로 풀린다. 이 상태에서 다이얼로그 주 버튼 = «Qwen 에게 수정 요청».
	const checkFailed = $derived(!!mergeView?.check && !mergeView.check.ok);
	// 마지막 커밋 뒤에 병합이 있었으면 이미 main 에 들어갔다
	const upToDate = $derived(lastIdx('merged') > lastIdx('commit') && lastIdx('merged') >= 0);
	async function openMerge() {
		mergeErr = '';
		planErr = '';
		plan = null;
		mergeOpen = true;
		if (!cur) return;
		const r = await fetch(`/api/agent/runs/${cur}/check-plan`);
		const j = await r.json().catch(() => ({}));
		if (r.ok) plan = j;
		else planErr = j.error ?? `${r.status}`;
	}
	async function startMerge() {
		if (!cur) return;
		mergeErr = '';
		const r = await fetch(`/api/agent/runs/${cur}/action`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ action: 'merge' })
		});
		const j = await r.json().catch(() => ({}));
		if (!r.ok) mergeErr = j.error ?? `${r.status}`;
	}
	// [WHY 2026-12-10] «Qwen 에게 수정 요청» — 다이얼로그를 닫고 같은 실행에 이어서 지시를 보낸다(기존 send 경로 · 일하는 중이면
	//   서버가 대기열에 쌓는다). 지시문 = 실패 단계(출력의 마지막 ▶ 줄) · 명령(계획에서 같은 라벨 단계의 명령, 못 구하면 검사 명령 전체) · 출력 꼬리.
	async function requestFix() {
		if (!cur || busy || !mergeView?.check) return;
		const lines = mergeView.lines;
		const step = fixStepLabel(lines);
		const full = [...stateEvents].reverse().find((e) => e.t === 'check_start')?.cmd ?? '';
		const cmd = plan?.steps.find((s) => s.label === step)?.cmd ?? full;
		mergeOpen = false;
		prompt = fixRequestPrompt({ step, cmd, lines });
		await send();
	}
	$effect(() => {
		void mergeView?.lines.length;
		if (mergeBox) tick().then(() => mergeBox && (mergeBox.scrollTop = mergeBox.scrollHeight));
	});
	$effect(() => {
		if (mergeView?.done?.ok) loadRuns();
	});

	async function approve(id: string, decision: 'allow' | 'deny') {
		const r = await fetch(`/api/agent/approval/${id}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ decision })
		}).catch(() => null);
		if (!r) err = '데몬에 닿지 못했다 — 다시 뜨는 중이면 잠시 뒤 다시 누른다';
		else if (!r.ok) err = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `승인 실패(${r.status})`;
	}

	async function showDiff() {
		if (!cur) return;
		const r = await fetch(`/api/agent/runs/${cur}/diff`);
		const j = await r.json();
		if (!r.ok) err = j.error;
		else {
			diff = j;
			diffOpen = true;
		}
	}
	// [WHY 2026-12-12] 병합 창도 Esc 로 닫는다(닫기 버튼을 뺐다) — 검사·병합 중에는 창 밖 클릭과 같이 막는다.
	$effect(() => {
		if (!mergeOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !merging) mergeOpen = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
	// diff 다이얼로그는 Esc 로도 닫는다
	$effect(() => {
		if (!diffOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') diffOpen = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	function toolLine(e: Ev): string {
		const i = e.input ?? {};
		if (e.name === 'Bash') return i.command ?? '';
		if (i.file_path) return i.file_path + (i.offset ? ` @${i.offset}` : '');
		if (i.pattern)
			return `${i.pattern}${i.path ? ` · ${i.path}` : ''}${i.glob ? ` · ${i.glob}` : ''}`;
		if (i.description) return i.description;
		return JSON.stringify(i).slice(0, 200);
	}
	const shortSha = (s?: string) => (s ? s.slice(0, 9) : '');

	// [WHY 2026-12-09] 작업 호스트 상자에 호스트별 상태(올라감 · 대기 · 닿지 않음)를 붙인다 — /api/llm/status 의 hosts(조회는 아무것도 올리지 않는다).
	// [WHY 2026-12-10] 맥 예비(hosts/mac-llm)는 올라감/내려감만 있다 — 같은 응답의 macUp(조회는 /health 2초, 띄우지 않는다).
	let llmHosts = $state<LlmHostState[]>([]);
	let macUp = $state<boolean | null>(null);
	// [WHY 2026-12-18] 미스트랄 5 나노가 지금 떠 있나(null = 이 머신 묶음에 없음) — 모델 선택지 «올라감»/«내려감»
	let nanoUp = $state<boolean | null>(null);
	async function loadHosts() {
		try {
			const r = await fetch('/api/llm/status');
			const j = r.ok ? await r.json() : null;
			if (j?.hosts) llmHosts = j.hosts;
			if (typeof j?.macUp === 'boolean') macUp = j.macUp;
			if (j && 'nanoUp' in j) nanoUp = j.nanoUp;
			return j;
		} catch {
			return null;
		}
	}
	// [WHY 2026-12-10] 사용자 «로컬 에이전트 헤더의 호스트 표시를 바꿔라» — 셀렉트 옆 «→ 호스트» 힌트는 없애고 두 곳에 싣는다.
	//   ① «자동» 옵션 라벨: 이 실행이 실제로 쓴 호스트(runHost)가 있으면 «자동(gpu1)» 처럼 — auto 를 고를 때만(지정 호스트면 그 이름 그대로).
	const autoOptionText = $derived(prefs.llmHost === 'auto' && runHost ? `자동(${hostName(runHost)})` : '자동');
	//   ② 상태 줄의 연결 표시(Chat 탭 chatStatus 와 같은 모양): 점 + «{호스트} 연결됨»/«닿지 않음» · 턴이 아직 없으면 «호스트 미정».
	//   상태는 호스트 셀렉트와 같은 출처(llmHosts reachable · mac = macUp) — 새 요청 없이 15초 갱신을 따라간다.
	const hostConn = $derived<'wait' | 'ok' | 'bad'>(
		!runHost ? 'wait' : runHost === 'mac' ? (macUp ? 'ok' : 'bad') : (llmHosts.find((x) => x.host === runHost)?.reachable ? 'ok' : 'bad')
	);
	const hostConnText = $derived(
		!runHost
			? '호스트 미정'
			: runHost === 'mac'
				? `맥(예비) ${macUp ? '연결됨' : '닿지 않음'}`
				: `${hostName(runHost)} ${hostConn === 'ok' ? '연결됨' : '닿지 않음'}`
	);

	// [WHY 2026-12-10] 사용자 «헤더에 현재 속도가 나오게» — 이 실행이 도는 호스트(gpu1·gpu2)의 Basalt 실시간 속도를 2초마다.
	//   턴이 도는 중이고 화면이 보일 때만 부른다(쉬는 실행은 마지막 값을 «최근 t/s» 로 둔다). 맥 예비(llama-server)는 지표가 없어 표시 안 함.
	let speed = $state<LlmSpeed | null>(null);
	async function loadSpeed() {
		if (!runHost || runHost === 'mac' || document.visibilityState !== 'visible') return;
		try {
			const r = await fetch(`/api/agent/speed?host=${runHost}`);
			if (r.ok) speed = ((await r.json()) as { speed: LlmSpeed | null }).speed;
		} catch {
			/* 다음 주기에 */
		}
	}
	// [WHY 2026-12-10] 사용자 «일하는 중인데 멈춰 있고 105 t/s 그대로 — 인터렉티브하게». 지금 하는 일(명령 실행 중 · 모델 차례)과
	//   그 경과를 1초마다 다시 그린다 — 명령이면 «⏳ Bash 1:23 (sleep 남은 0:37)», 모델 차례면 Basalt 실시간 속도 또는 «🤔 생각 중 0:05».
	let now = $state(Date.now());
	$effect(() => {
		if (run?.status !== 'running') return;
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
	const activity = $derived(run?.status === 'running' ? currentActivity(events) : null);
	const activityText = $derived.by(() => {
		const a = activity;
		if (!a) return '';
		const el = a.since ? fmtElapsed(now - a.since) : '';
		if (a.kind === 'tool') {
			const left = a.sleepSec != null && a.since ? a.sleepSec * 1000 - (now - a.since) : null;
			return `⏳ ${a.name} ${el}${left != null && left > 0 ? ` · sleep 남은 ${fmtElapsed(left)}` : ''}`;
		}
		if (speed?.state === 'generating' && speed.tokS) return `⚡ ${Math.round(speed.tokS)} t/s · ${el}`;
		if (speed?.state === 'prefill') return `📥 ${speedText(speed).replace('📥 ', '')} · ${el}`;
		return `🤔 생각 중 ${el}`;
	});
	$effect(() => {
		if (run?.status !== 'running' || !runHost || runHost === 'mac') return;
		void loadSpeed();
		const t = setInterval(loadSpeed, 2000);
		return () => clearInterval(t);
	});

	onMount(() => {
		loadPrefs('code');
		const hostTimer = setInterval(
			() => document.visibilityState === 'visible' && loadHosts(),
			15_000
		);
		// [WHY 2026-12-09] 모델 목록을 Chat 과 같은 곳에서 가져온다 — 실패하면 저장된 모델만 남긴다(셀렉트는 비활성).
		loadHosts()
			.then((j) => {
				if (!j?.models?.length) return;
				llmModels = j.models;
				Object.assign(prefs, settleModel(prefs, llmModels, pageModel('code'))); // [WHY 2026-12-20] Code 기본 = Qwen4(#lib/llm-prefs pageModel)
				savePrefs();
			})
			.catch(() => {
				/* Basalt 가 꺼져 있어도 실행 자체는 된다(서버가 터널을 다시 튬) — 목록만 나중에 */
			});
		try {
			const t = JSON.parse(localStorage.getItem(TERM_KEY) ?? 'null');
			if (t) [termOpen, termWidth] = [!!t.open, Number(t.width) || 560];
		} catch {
			/* 깨진 값 = 기본 */
		}
		// [WHY 2026-12-09] ?run= 은 목록을 받기 «전에» 읽는다 — 아래 URL 동기화 $effect 가 cur=null 로 먼저 돌아 파라미터를 지웠다(실측: 링크로 열면 빈 화면).
		// [WHY 2026-12-10] 보관 목록도 같이 받는다 — ?run= 이 보관 실행을 가리킬 수 있다(사이드바 «보관됨» 탭).
		const q = new URL(location.href).searchParams.get('run');
		const qs = new URL(location.href).searchParams.get('sched');
		Promise.all([loadRuns(), loadArchived()]).then(() => {
			if (q) open(q);
			else if (qs) openSched(qs);
		});
		return () => {
			ctrl?.abort();
			clearInterval(hostTimer);
		};
	});
	$effect(() => {
		const u = new URL(location.href);
		if (cur) u.searchParams.set('run', cur);
		else u.searchParams.delete('run');
		if (sched) u.searchParams.set('sched', sched);
		else u.searchParams.delete('sched');
		history.replaceState(history.state, '', u);
	});
</script>

<div class="agent">
	<!-- [WHY 2026-12-12] 대상 저장소 고름은 layout load(+layout.server.ts)가 싣는다(page.data 에 layout 값이 섞여 온다) —
		사이드바 맨 위 TargetPicker 로 넘긴다(예전 머리줄 오른쪽 끝이 «너무 멀어서 인지가 힘들다»). -->
	<AgentSidebar
		{runs}
		{archived}
		{cur}
		{ctxLimit}
		targetData={{
			targets: page.data.targets,
			current: page.data.current,
			target: page.data.target,
			targetError: page.data.targetError
		}}
		onopen={open}
		curSched={sched}
		{schedRev}
		onopensched={openSched}
		oncleaned={(done) => {
			if (cur && done.includes(cur)) open(null);
			// [WHY 2026-12-10] 정리로 내린 실행은 «보관됨» 탭으로 간다 — 양쪽 목록을 다시 받는다.
			loadRuns();
			loadArchived();
		}}
	/>

	<!-- [WHY 2026-12-09] 사용자 «컨텐츠 헤더가 컨텐츠 + 터미널 위에 있는 헤더로» — .right = 헤더 + (.panes: 대화 칸 · 터미널 칸).
		헤더는 예전엔 대화 칸 안에 있어서 터미널 자기 머리줄과 나란히 나눠 쓰인 것처럼 보였다. -->
	<div class="right">
		<!-- [WHY 2026-12-09] snippet 은 컴포넌트 태그보다 먼저 두는다 — svelte2tsx 가 생성 순서 그대로 내보내
			«used before its declaration» 로 잡았다(스니펫은 이 컴포넌트 스코프 어디에나 산다). -->
		{#snippet runStatus()}
			<!-- [WHY 2026-12-10] 사용자 «로컬 에이전트 헤더의 호스트 표시를 바꿔라» — 연결 표시(Chat 탭 chatStatus 와 같은 모양): 점 + 호스트 상태.
				셀렉트 옆 «→ 호스트» 힌트 자리는 이쪽과 «자동» 라벨로 옮겼다. 상태 출처 = hostConn/loadHosts(llmHosts · macUp). -->
			<span class="hostconn" title="이 실행의 마지막 턴이 실제로 돈 머신(서버 로그 «LLM 호스트»)의 상태">
				<span class="dot {hostConn}"></span>
				{hostConnText}
			</span>
			{#if run}
				{#if run.target}
					<!-- [WHY 2026-12-12] 이 실행의 대상 — 사이드바에서 다른 대상을 골라도 이어서 지시 · 병합 · «/» 목록은 이 대상의 것이다. -->
					<span
						class="run-target"
						class:other={!!pickedTarget && run.target !== pickedTarget}
						title={pickedTarget && run.target !== pickedTarget
							? `이 실행은 ${run.target} 대상이다 — 사이드바에서 고른 ${pickedTarget} 와 다르다. 이어서 지시 · 병합 · «/» 목록은 ${run.target} 의 것`
							: `이 실행의 대상 저장소`}>🎯 {run.target}</span
					>
				{/if}
				{#if run.schedule}
					<!-- [WHY 2026-12-17] 예약이 띄운 실행 — 누르면 그 예약 상세로(작업 탭에는 사람이 이어서 지시한 뒤에만 보인다). -->
					<button class="sched-badge" onclick={() => openSched(run!.schedule!.id)} title="예약 작업 «{run.schedule.title}» 이(가) 띄운 실행 — 누르면 예약 상세"
						>⏰ {run.schedule.title}</button
					>
				{/if}
				<code class="branch">{run.branch}</code>
				<span class="pill {status}">{STATUS_LABEL[status] ?? status}</span>
				<!-- [WHY 2026-12-10] «백그라운드 N» 배지(돌고 있는 수) — 누르면 패널(작업마다 상태·경과·출력 꼬리·중지). -->
				{#if bgRunning > 0 || bgPanelOpen}
					<button
						class="bg-badge"
						onclick={() => (bgPanelOpen = !bgPanelOpen)}
						title="백그라운드 작업 — bin/agent-bg 로 걸어 둔 일. 끝나면 이어서 깨어난다"
						>🌙 백그라운드 {bgRunning}</button
					>
				{/if}
				<!-- [WHY 2026-12-10] 연속 실행 사슬 상태 — 켜짐 «🔁 연속 실행 3/5» · 멈춤(꺼짐)은 사유까지 보여 준다. -->
				{#if run.auto}
					{#if run.auto.on}
						<span class="auto-badge">🔁 연속 실행 {run.auto.cycle}/{run.auto.max === 0 ? '∞' : run.auto.max}</span>
					{:else}
						<span class="auto-badge off"
							>🔁 연속 실행 멈춤{run.auto.stoppedReason ? ` · ${run.auto.stoppedReason}` : ''}</span
						>
					{/if}
				{/if}
				{#if head}<span class="sha">커밋 {shortSha(head)}</span>{/if}
				{#if merged}<span class="sha ok">main {shortSha(merged)}</span>{/if}
				<!-- [WHY 2026-12-10] 사용자 «각 작업마다 컨텍스트가 얼마나 찼는지 Claude 앱처럼 보여 줘» — 작은 막대 + «컨텍스트 42% · 54k/128k»
					(80% 넘으면 주황 · 95% 넘으면 빨강 · usage 아직 없으면 «컨텍스트 —»). 한도 = 이 실행 모델(셀렉트 라벨과 같은 출처). -->
				{#if runHost && runHost !== 'mac' && (speed || run?.status === 'running')}
					<!-- [WHY 2026-12-10] 사용자 «헤더에 현재 속도» — ⚡ 생성 t/s · 📥 프롬프트 읽기 t/s · 쉬면 최근 평균(호스트 전체 기준) -->
					<span
						class="speed"
						class:live={activity?.kind === 'model' && (speed?.state === 'generating' || speed?.state === 'prefill')}
						class:waiting={activity?.kind === 'tool'}
						title={speed
							? `${runHost} Basalt — ${speed.phase ?? speed.state}${speed.active > 1 ? ` · 동시 요청 ${speed.active}개(호스트 전체 속도)` : ''}${speed.recentTokS ? ` · 최근 ${speed.recentN}건 평균 생성 ${Math.round(speed.recentTokS)} t/s` : ''}`
							: '속도를 아직 못 읽었다'}>{activityText || speedText(speed)}</span
					>
				{/if}
				<span
					class="ctxmeter {ctxToneNow}"
					title="마지막 요청이 실로 쓴 컨텍스트(입력+캐시 읽기+캐시 생성) / 이 실행 모델의 한도"
				>
					<span class="ctxbar"><span style:width="{Math.min(100, ctxPctNow ?? 0)}%"></span></span>
					{ctxPctNow == null
						? '컨텍스트 —'
						: `컨텍스트 ${Math.round(ctxPctNow)}% · ${fmtK(ctxTokens ?? 0)}/${fmtK(ctxLimit)}`}
				</span>
			{:else}
				<span
					>{prefs.model === 'mistral-5-nano' ? '미스트랄 5 나노' : 'Qwen4'}({hostName('gpu1')} · {hostName('gpu2')})가 새 워크트리에서 작업 → 서버가 커밋·푸시 · 메모리 읽기 전용 · 확인
					명령은 승인 카드</span
				>
			{/if}
		{/snippet}
		{#snippet runControls()}
			<!-- [WHY 2026-12-09] 사용자 «코드 헤더도 Chat 헤더처럼 동일하게 모델 선택과 생각 수준 선택, 그리고 수식, 인터넷, 그림,
				한국어 고정 체크박스가 나와야 돼» — 설정은 공용(#lib/llm-prefs, Chat 과 같은 저장소). 모델·생각·인터넷·한국어는
				다음 지시부터 적용된다(돌아가는 런의 환경변수는 이미 정해짐). 그림은 Chat 전용 도구라 여기선 값만 나눈다. -->
			<!-- [WHY 2026-12-09] 사용자 «gpu2에서 작업할건지 gpu1에서 작업할건지도 · 자동선택도». 자동 = 노는 올라간 호스트 → 잡 예산 여유
				≥ 50GB 인 꺼진 호스트(서버 pickLlm). 지정하면 그곳만 쓰고, 꺼져 있는데 잡 예산 여유가 모자라면 다른 곳으로 넘기지 않고 거절한다. -->
			<select
				bind:value={prefs.llmHost}
				onchange={() => savePrefs()}
				aria-label="작업 호스트"
				title="Qwen4 를 돌릴 머신 — 다음 지시부터 적용. 자동 = 놀고 있거나 잡 예산 여유가 큰 쪽"
			>
				{#each LLM_HOSTS as h (h.v)}<option value={h.v} disabled={!hostAllowed(h.v, prefs.model, modelOptions)}
						>{hostOptionLabel(h.v, h.v === 'auto' ? autoOptionText : hostName(h.label), llmHosts, macUp)}</option
					>{/each}
			</select>
			<!-- [WHY 2026-12-18] 사용자 «Qwen4 말고 미스트랄5 나노 선택» — 나노는 gpu2 전용: 고르면 작업 호스트가 gpu1 · 맥이면 자동으로 돌린다. -->
			<!-- [WHY 2026-12-19] 생각 수준이 앞 모델의 기본값 그대로면 새 모델의 기본값으로(나노 low · Qwen high — #lib/llm-hosts thinkForModel). -->
			<select
				value={prefs.model}
				onchange={(e) => {
					const next = e.currentTarget.value;
					prefs.think = thinkForModel(prefs.think, prefs.model, next);
					prefs.model = next;
					prefs.llmHost = hostForModel(prefs.llmHost, prefs.model, modelOptions) as typeof prefs.llmHost;
					savePrefs();
				}}
				disabled={!modelOptions.length}
				aria-label="모델"
				title="에이전트 모델 — 다음 지시부터 적용"
			>
				{#each modelOptions as m (m.name)}
					<option value={m.name}>{modelOptionLabel(m, hostName, nanoUp)}</option>
				{/each}
			</select>
			<select
				bind:value={prefs.think}
				onchange={() => savePrefs()}
				aria-label="생각 모드"
				title="생각 수준 — 다음 지시부터 적용"
			>
				{#each THINKS as t (t.v)}<option value={t.v}>{t.label}</option>{/each}
			</select>
			<!-- [WHY 2026-12-10] 사용자 «컨텍스트 자동압축 UI · 128k~1M» — 이 토큰 수에 닿으면 Claude Code 가 대화를 요약한다(다음 지시부터). -->
			<select
				bind:value={prefs.compact}
				onchange={() => savePrefs()}
				aria-label="자동 압축 기준"
				title="컨텍스트가 이만큼 차면 대화를 요약해 줄인다(/compact 자동) — 다음 지시부터 적용. 낮을수록 빠르고, 높을수록 앞 내용을 오래 기억"
			>
				{#each COMPACTS as c (c.v)}<option value={c.v}>{c.label}</option>{/each}
			</select>
			<label class="chk"
				><input type="checkbox" bind:checked={prefs.mathOn} onchange={() => savePrefs()} /> 수식</label
			>
			<label class="chk" title="에이전트의 WebFetch/WebSearch 허용 — 다음 지시부터 적용"
				><input type="checkbox" bind:checked={prefs.webOn} onchange={() => savePrefs()} /> 인터넷</label
			>
			<label
				class="chk"
				title="Code 에이전트는 그림을 그리지 못한다 — 그리기는 Chat 에서({hostName('gpu1')} Qwen-Image)"
				><input type="checkbox" bind:checked={prefs.paintOn} onchange={() => savePrefs()} /> 그림</label
			>
			<label class="chk" title={KOREAN_ONLY}
				><input type="checkbox" bind:checked={prefs.koreanOnly} onchange={() => savePrefs()} /> 한국어
				고정</label
			>
			<!-- [WHY 2026-12-10] 보관된 실행 — diff 보기·터미널·중지·병합·버리기 버튼을 감춘다(읽기 전용 · 서버도 «보관된 실행이다» 로 거부한다). -->
			{#if run && !isArchived}
				<button onclick={showDiff}>diff 보기</button>
				<button
					class:on={termOpen}
					onclick={toggleTerm}
					title="이 실행 워크트리의 샌드박스 셸 · 병합 전 검사 출력">터미널</button
				>
				{#if run.auto?.on}
					<!-- [WHY 2026-12-10] «연속 실행 멈춤» — 지금 턴은 끝까지 돌리고 «다음 사이클»부터 사슬 전체를 끈다(중지와 달리 턴을 죽이지 않는다). -->
					<button
						class="auto-stop"
						onclick={() => act('auto_stop')}
						disabled={busy}
						title="지금 턴은 끝까지 돌고 «다음 사이클»부터 멈춥니다 — 같은 사슬의 실행 전부"
						>연속 실행 멈춤</button
					>
					{#if run.auto.max !== 0}
						<!-- [WHY 2026-12-12] 사용자 «무한모드» — 도는 사슬을 무한으로(커밋 없는 턴 연속 3번이면 스스로 멈춤). -->
						<button
							class="auto-stop"
							onclick={() => act('auto_max', { max: 0 })}
							disabled={busy}
							title="최대 사이클 제한을 없앱니다 — «연속 실행 멈춤»으로 끄고, 커밋 없이 끝난 턴이 연속 3번이면 스스로 멈춥니다"
							>무한으로</button
						>
					{/if}
				{:else if run.auto && run.status !== 'running' && (run.auto.max === 0 || run.auto.cycle < run.auto.max)}
					<!-- [WHY 2026-12-10] «연속 실행 재개» — 멈춘 사슬을 이 실행(같은 세션)에서 다시 켠다 · 턴이 도는 중엔 안 보인다 -->
					<button
						class="auto-stop"
						onclick={resumeAuto}
						title="멈춘 연속 실행을 이 실행에서 다시 켭니다 — 다음 사이클을 같은 세션으로 바로 이어 갑니다"
						>연속 실행 재개</button
					>
				{/if}
				{#if running}<button onclick={() => act('stop')} disabled={busy}>중지</button>{/if}
				{#if head && !running && (!upToDate || merging)}
					<button class="primary" onclick={openMerge} disabled={busy}
						>{merging ? '검사·병합 중…' : 'main 에 병합·푸시…'}</button
					>
				{/if}
				{#if !running && run.status !== 'discarded'}<button
						class="danger"
						onclick={() => act('discard')}
						disabled={busy}>버리기</button
					>{/if}
			{/if}
		{/snippet}
		<!-- [WHY 2026-12-10] 사건 한 건의 본문 — 이벤트 행(단독 사건)의 렌더. 각 루프는 묶인 행만 보고(./fold 순수 함수) 본문은 여기로 위임한다. -->
		<!-- [WHY 2026-12-13] 생각 · 도구 한 건 — 단독 행과 «실행됨 명령» 그룹 안이 같이 쓴다. 본문(<pre>)은 펼쳤을 때만 그린다(detailOpen · 키 = 사건 번호). -->
		{#snippet thinkDetail(e: Ev, i: number)}
			<details class="think" open={detailOpen.has(i)} ontoggle={(ev) => toggleDetail(i, ev)}>
				<summary>생각</summary>
				{#if detailOpen.has(i)}<pre>{e.v}</pre>{/if}
			</details>
		{/snippet}
		{#snippet toolDetail(e: Ev, i: number)}
			{@const res = results.get(e.id)}
			<details class="tool" class:bad={res && !res.ok} open={detailOpen.has(i)} ontoggle={(ev) => toggleDetail(i, ev)}>
				<summary
					><b>{e.name}</b> <code>{toolLine(e)}</code>{#if !res}<span class="spin">…</span
						>{/if}</summary
				>
				{#if res && detailOpen.has(i)}<pre>{res.out}</pre>{/if}
			</details>
		{/snippet}
		{#snippet eventBody(e: Ev, i: number)}
			{#if e.t === 'user'}
				<div class="user">
					{#if e.images?.length}
						<div class="uimgs">
							{#each e.images as ref, k (k)}<a href={imgSrc(ref)} target="_blank" rel="noopener"
									><img src={imgSrc(ref)} alt="첨부 이미지 {k + 1}" /></a
								>{/each}
						</div>
					{/if}
					{e.v}
				</div>
			{:else if e.t === 'pre'}
				<!-- [WHY 2026-12-17] 사용자 «지금 실행 프롬프트와 daily-watch 실행 결과가 같은 입력으로 되어 있는데 따로 분리를» — 예약의 «먼저 돌린 명령» 출력은
					지시 말풍선과 따로 접힌 블록으로(기본 접힘). 모델은 같은 출력을 지시 끝에 «데이터»로 받았다(#lib/agent-schedule.ts prePrompt). -->
				<details class="pre-out" class:bad={e.timedOut || (e.code !== 0 && e.code !== null)}>
					<summary
						>📎 {e.why === 'rerun' ? '다시 돌린 명령' : '먼저 돌린 명령'} <code>{e.cmd}</code> · {e.timedOut ? '시간 초과' : `종료 ${e.code}`} · {Math.round(Number(e.ms) / 1000)}초 ·
						{String(e.v ?? '').split('\n').length}줄 <span class="hint">— 샌드박스 밖에서 실행 · 모델에게 데이터로 전달</span></summary
					>
					<pre>{e.v}</pre>
					{#if e.log}<div class="hint">전체 출력: <code>{e.log}</code></div>{/if}
					<!-- [WHY 2026-12-17] 명령이 남긴 그림(HOST_CMD_OUT) — 모델은 작업 폴더 .cache/host-cmd/ 로 옮긴 것을 Read 로 본다. 화면엔 이름만. -->
					{#if Array.isArray(e.imgNames) && e.imgNames.length}<div class="hint">🖼 그림 {e.imgNames.length}장(모델에게 작업 폴더 경로로 전달): {e.imgNames.join(' · ')}</div>{/if}
					{#if Array.isArray(e.dropped) && e.dropped.length}<div class="hint">검사에서 뺀 파일: {e.dropped.join(' · ')}</div>{/if}
				</details>
			{:else if e.t === 'text'}
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions — 코드 블록 «복사» 버튼 클릭을 위임으로 받는 자리(버튼 자체는 키보드로 눌린다) -->
				<div class="md" onclick={handleCodeCopy}>{@html renderLlm(e.v, prefs.mathOn)}</div>
			{:else if e.t === 'think'}
				{@render thinkDetail(e, i)}
			{:else if e.t === 'tool'}
				{@render toolDetail(e, i)}
			{:else if e.t === 'approval'}
				{@const d = decided.get(e.id)}
				<div class="approval" class:done={d}>
					<div class="ap-head">⚠ 확인 필요 <span class="hint">{e.stage}</span></div>
					<pre>{e.cmd}</pre>
					<div class="hint">{e.reason}</div>
					{#if d}
						<div class="ap-res {d.decision}">
							{d.decision === 'allow' ? '허용함' : '거부함'}{d.note ? ` · ${d.note}` : ''}
						</div>
					{:else}
						<div class="ap-btns">
							<button class="primary" onclick={() => approve(e.id, 'allow')}>허용</button>
							<button class="danger" onclick={() => approve(e.id, 'deny')}>거부</button>
						</div>
					{/if}
				</div>
			{:else if e.t === 'commit'}
				<div class="sys">
					✅ 커밋{e.by === 'studio' ? '(스튜디오가 대신)' : e.by === 'model' ? '(모델)' : ''}
					<code>{shortSha(e.sha)}</code>
					{e.subject} · 파일 {e.files?.length}개
				</div>
			{:else if e.t === 'push'}
				<div class="sys">⬆ 푸시 <code>{e.ref}</code></div>
			{:else if e.t === 'merged'}
				<div class="sys ok">🔀 main 병합·푸시 <code>{shortSha(e.sha)}</code></div>
			{:else if e.t === 'auto_next'}
				<!-- [WHY 2026-12-10] 연속 실행 — 다음 사이클(새 실행)로 넘어갔다는 카드. 이 실행을 보고 있었다면 화면이 저절로 따라간다. -->
				<div class="auto-card">
					🔁 다음 사이클 →
					<button class="link" onclick={() => open(String(e.id))}>{String(e.id)}</button>
				</div>
			{:else if e.t === 'auto_cycle'}
				<!-- [WHY 2026-12-10] 연속 실행 — 같은 세션에서 다음 사이클로 넘어간 자리(사용자 «클로드처럼 한 세션에서 계속»). -->
				<div class="auto-card">🔁 연속 실행 사이클 {e.cycle}/{e.max === 0 ? '∞' : e.max} — 같은 세션에서 이어 감</div>
			{:else if e.t === 'auto_from'}
				<div class="sys">
					← 이전 사이클
					<button class="link" onclick={() => open(String(e.id))}>{String(e.id)}</button>
					({e.cycle}/{e.max})
				</div>
			{:else if e.t === 'auto_stopped'}
				<div class="sys">⏸ 연속 실행 멈춤 — 지금 턴만 끝나고 다음 사이클로 이어가지 않는다</div>
			{:else if e.t === 'bg_started'}
				<!-- [WHY 2026-12-10] «백그라운드 작업» — 모델이 bin/agent-bg 로 걸어 둔 일(턴을 붙잡지 않는다). -->
				<div class="sys">
					🌙 백그라운드 작업 걸음 <code>{e.label}</code>
					<code class="bgcmd">{String(e.cmd ?? '').slice(0, 120)}{String(e.cmd ?? '').length > 120 ? '…' : ''}</code>
					<span class="hint">끝나면 이어서 깨어난다 — 패널은 헤더 «백그라운드»</span>
				</div>
			{:else if e.t === 'bg_done'}
				<div class="sys {e.ok ? 'ok' : 'bad'}">
					{e.ok ? '✅' : '❌'} 백그라운드 작업 끝남 <code>{e.label}</code> · 종료 코드 {e.code} · {fmtElapsed(e.ms ?? 0)}
				</div>
			{:else if e.t === 'bg_stopped'}
				<div class="sys">⏹ 백그라운드 작업 중지 <code>{e.label}</code> — 프로세스 그룹째 죽임</div>
			{:else if e.t === 'status' && e.v === 'no-change'}
				<div class="sys">바뀐 파일 없음 — 커밋하지 않음</div>
			{:else if e.t === 'result'}
				<div class="sys">
					{e.ok ? '턴 끝' : '턴 실패'} · {e.turns}턴 · {((e.ms ?? 0) / 1000).toFixed(0)}초
				</div>
			{:else if e.t === 'check_start'}
				<div class="sys">🔀 병합 전 검사 <code>{e.cmd}</code></div>
			{:else if e.t === 'check'}
				<details class="tool" class:bad={!e.ok} open={!e.ok}>
					<summary
						><b>{e.ok ? '✅ 검사 통과' : `❌ 검사 실패(코드 ${e.code})`}</b> · {(
							(e.ms ?? 0) / 1000
						).toFixed(0)}초</summary
					>
					<pre>{e.tail}</pre>
				</details>
			{:else if e.t === 'deploy_proposal'}
				{@const ds = deployState.get(e.id) ?? { state: 'proposed', log: [] }}
				{@const g = deployGate(e)}
				<div class="approval" class:done={ds.state === 'ok'} class:rejected={ds.state === 'rejected'}>
					<div class="ap-head">
						🚀 배포 제안 {#if e.money}<b class="money">실자금</b>{/if}
						<span class="hint">모델이 제안 · 실행은 이 버튼</span>
					</div>
					<pre>bin/{e.script} {(e.args ?? []).join(' ')}</pre>
					{#if ds.cmd}<div class="hint">실행: <code>{ds.cmd}</code></div
						>{:else if g.ref && ds.state !== 'rejected'}<div class="hint">
							올릴 판 <code>{shortSha(g.ref)}</code> · {g.kind}{#if e.ships && e.ships.to === g.ref}<br />{shipsLine(e.ships)}{/if}
						</div>{/if}
					<!-- [WHY 2026-12-10] 보관된 실행 — 배포 버튼 감춤(읽기 전용 · 서버 action 라우트도 거부한다). 로그·판정은 그대로 보여 준다. -->
					{#if !isArchived && (ds.state === 'proposed' || ds.state === 'fail' || ds.state === 'lost')}
						<div class="ap-btns">
							<button
								class="primary"
								class:danger={e.money}
								onclick={() => deploy(e)}
								disabled={busy || running || deployingNow || !g.ref}
								>{ds.state === 'proposed' ? '배포' : '다시 배포'}</button
							>
							<button onclick={() => rejectDeploy(e)} disabled={busy}>거부</button>
							{#if g.why}<span class="hint">{g.why}</span>{/if}
						</div>
					{/if}
					{#if ds.state === 'rejected'}
						<div class="ap-res deny">🚫 거부함 — 배포하지 않는다</div>
					{:else if ds.state !== 'proposed'}
						<div class="ap-res {ds.state === 'ok' ? 'allow' : ds.state === 'fail' ? 'deny' : ''}">
							{ds.state === 'running'
								? '배포 중…'
								: ds.state === 'ok'
									? '배포 끝(코드 0)'
									: ds.state === 'lost'
										? '결과 모름 — 데몬이 다시 뜨면서 이 배포를 따라가지 못했다(예전 판). 북 상태로 확인하고 필요하면 다시 누른다'
										: `배포 실패(코드 ${ds.code})`}
						</div>
						<details open={ds.state !== 'ok'}>
							<summary>배포 로그 {ds.log.length}줄</summary>
							<pre>{ds.log.slice(-400).join('\n')}</pre>
						</details>
					{/if}
				</div>
			{:else if e.t === 'sched_proposal'}
				{@const p = normalizeProposal(e.p)}
				{@const ss = schedPropState.get(e.id)}
				{#if p}
					<!-- [WHY 2026-12-17] 모델의 예약 제안 카드 — 반영은 사람의 버튼(배포 제안과 같은 모양 · 서버가 저장한 제안 그대로 반영) -->
					<div class="approval" class:done={ss?.state === 'applied'} class:rejected={ss?.state === 'rejected'}>
						<div class="ap-head">{proposalHead(p)} <span class="hint">모델이 제안 · 반영은 이 버튼</span></div>
						{#each proposalLines(p) as l (l)}<div class="hint">{l}</div>{/each}
						{#if p.op === 'create' || (p.op === 'update' && p.patch.prompt !== undefined)}
							<details>
								<summary>{p.op === 'create' ? '때마다 보낼 지시' : '새 지시'}</summary>
								<pre>{p.op === 'create' ? p.prompt : p.patch.prompt}</pre>
							</details>
						{/if}
						{#if ss?.state === 'applied'}
							<div class="ap-res allow">
								✓ {p.op === 'create' ? '예약 만듦' : p.op === 'update' ? '예약 바꿈' : '예약 지움'}
								{#if p.op !== 'delete' && ss.sched}· <button class="linkish" onclick={() => openSched(ss.sched!)}>예약 열기</button>{/if}
							</div>
						{:else if ss?.state === 'rejected'}
							<div class="ap-res deny">🚫 거부함 — 반영하지 않는다</div>
						{:else if !isArchived}
							<div class="ap-btns">
								<button class="primary" class:danger={p.op === 'delete'} onclick={() => schedAction(e, 'sched_apply')} disabled={busy}
									>{p.op === 'create' ? '예약 만들기' : p.op === 'update' ? '바꾸기' : '지우기'}</button
								>
								<button onclick={() => schedAction(e, 'sched_reject')} disabled={busy}>거부</button>
								{#if p.op === 'create'}<span class="hint">실행 설정 = 지금 헤더 값(모델 · 생각 …)</span>{/if}
							</div>
						{/if}
					</div>
				{/if}
			{:else if e.t === 'hold'}
				<div class="err">⏸ {e.v}</div>
			{:else if e.t === 'error'}
				<div class="err">{e.v}</div>
			{:else if e.t === 'log' && /^[✅🛡🔌🚀❌🐘⚠↩]/u.test(e.v)}
				<div class="log">{e.v}</div>
			{/if}
		{/snippet}
		{#if sched}
			<AgentScheduleView
				id={sched}
				rev={schedRev}
				onopenrun={(id) => open(id)}
				onchanged={() => schedRev++}
				onclosed={() => (sched = null)}
			/>
		{:else}
		<TopBar title="⌨️ 로컬 에이전트" status={runStatus} controls={runControls} />

		<!-- [WHY 2026-12-10] «백그라운드 N» 배지가 여는 패널 — 헤더 아래, 대화·터미널 칸 위. -->
		{#if bgPanelOpen && cur && run && !isArchived}
			<AgentBgPanel runId={cur} />
		{/if}

		<div class="panes">
			<main class="main">
				<!-- [WHY 2026-12-10] «정리»로 내린 실행 — 맨 위에 읽기 전용 띠(입력창·병합·버리기·터미널·diff 는 감춤). -->
				{#if isArchived}
					<div class="archived-band">
						🗄 보관된 실행이다 — 읽기 전용(워크트리는 지워졌다 · 대화 기록만 본다)
					</div>
				{/if}
				{#if err}<div class="err">{err}</div>{/if}
				{#if linkLost}<div class="link-lost">{linkLost}</div>{/if}

				<div class="scroll" bind:this={scroller} onscroll={onScroll}>
					<div class="scroll-body" bind:this={scrollBody}>
					{#if base > 0}
						<div class="older" bind:this={olderEl}>
							{#if olderErr}<span class="older-err">{olderErr}</span>{/if}
							<button class="link" onclick={loadOlder} disabled={loadingOlder}
								>{loadingOlder ? '이전 기록 받는 중…' : `↑ 이전 기록 ${base.toLocaleString()}건 — 위로 올리면 이어 받는다`}</button
							>
						</div>
					{/if}
					{#each rows as row (rowKey(row))}
						{#if row.kind === 'group'}
							{@const sum = foldSummary(row.items, results)}
							{@const fk = row.items[0].i}
							{@const auto = fk === lastRowKey && sum.pending}
							<!-- [WHY 2026-12-10] 사용자 «연속된 도구 호출을 Claude 앱처럼 접어 보여 줘» — think·tool 연속 구간을 «실행됨 명령 N개» 한 행으로(./fold).
						기본 접힘(› 화살표) · 실행 중(아직 결과 없는 도구)인 마지막 그룹만 펼친 채로 진행을 보여 준다 · 실패 도구가 있으면 빨간 요약.
						approval 확인 카드는 경계라 그룹 안에 들어가지 않는다. -->
							<details
								class="fold"
								class:bad={sum.bad}
								open={foldOpen.get(fk) ?? auto}
							>
								<!-- 사람이 누른 것만 기억한다 — 브라우저 기본 토글은 막고 기억값으로 open 을 그린다(자동 펼침·접힘과 섞이지 않게) -->
								<summary
									onclick={(ev) => {
										ev.preventDefault();
										foldOpen.set(fk, !(foldOpen.get(fk) ?? auto));
									}}>{sum.label}</summary
								>
								<!-- [WHY 2026-12-13] 접힌 그룹은 안을 그리지 않는다(요약 한 줄만) — 펼칠 때 그린다 -->
								{#if foldOpen.get(fk) ?? auto}
									{#each row.items as it (it.i)}
										{#if it.e.t === 'think'}
											{@render thinkDetail(it.e, it.i)}
										{:else}
											{@render toolDetail(it.e, it.i)}
										{/if}
									{/each}
								{/if}
							</details>
						{:else}
							{@render eventBody(row.e, row.i)}
						{/if}
					{/each}
					{#if running}<div class="sys working">
							<span class="spin">●</span>
							{#if activity?.kind === 'tool'}
								{activityText} — <code>{activity.summary.slice(0, 140)}{activity.summary.length > 140 ? '…' : ''}</code>
							{:else if activity}
								{activityText}{speed?.phase && speed.state !== 'idle' ? ` · ${speed.phase}` : ''}
							{:else}
								일하는 중…
							{/if}
						</div>{/if}
					</div>
				</div>

				<!-- [WHY 2026-12-10] «대기 중인 지시» — 일하는 중에 보낸 이어서 지시(서버 RunMeta.queue · queued 사건). 입력창 위의 흐린 카드:
			내용 접기 + 취소(action 'unqueue'). 시작되면(user 사건) 그 카드는 사라지고, stop/discard 하면 전부 지워진다(queue_cleared). -->
				{#if queuedCards.length && !isArchived}
					<div class="queued">
						{#each queuedCards as c (c.n)}
							<details class="qcard">
								<summary>⏳ 대기 중인 지시 {c.n}</summary>
								<pre>{c.v}</pre>
								<div class="qbtns">
									<button class="danger" onclick={() => unqueue(c.n)} disabled={busy}>취소</button>
								</div>
							</details>
						{/each}
					</div>
				{/if}

				<!-- [WHY 2026-12-10] 보관된 실행 — 입력창(이어서 지시) 감춤. -->
				<!-- [WHY 2026-12-12] 사용자 «입력창을 chat 처럼» — Chat 입력창(ChatComposer)과 같은 둥근 카드 한 장: 테두리 없는 글칸(자동 높이) +
					아래 한 줄(왼쪽 ＋ 첨부 · 연속 실행 · 오른쪽 동그란 ↑). 긴 안내 줄은 ↑ 버튼 title 로 옮겼다. 동작(Enter · «/» 목록 · 붙여넣기 · 끌어다 놓기)은 그대로. -->
				{#if !isArchived}
					<footer class="composer">
						<div
							class="card"
							class:drag={att.dragOver}
							role="group"
							ondragover={att.onDragOver}
							ondragleave={att.onDragLeave}
							ondrop={att.onDrop}
						>
						<AttachThumbs {att} />
						<div class="ta">
						<SlashMenu
							bind:this={slashMenu}
							runId={cur}
							text={prompt}
							onpick={(name) => {
								prompt = `/${name} `;
								promptEl?.focus();
							}}
						/>
						<textarea
							bind:this={promptEl}
							bind:value={prompt}
							rows="2"
							placeholder={cur
								? '이어서 지시… (이미지는 ＋ · 붙여넣기 · 끌어다 놓기)'
								: '무엇을 할까요? (예: docs/wiki/… 의 오타를 고쳐줘 · 이미지는 붙여넣기)'}
							onpaste={att.onPaste}
							onkeydown={(e) => {
								if (slashMenu?.handleKey(e)) return; // «/» 목록이 떠 있으면 ↑↓·Enter·Tab·Esc 는 목록 몫
								// [WHY 2026-12-09] 사용자 «엔터를 치면 시작이 되게 하고 커맨드 엔터를 치면 줄바꿈이 되게».
								//   한글 IME 에서 확정용 Enter 는 isComposing 이 막는다 — 확정으로 실행이 뜨면 안 된다.
								if (e.key !== 'Enter' || e.isComposing) return;
								if (e.shiftKey) return; // Shift+Enter = 기본 줄바꿈 그대로
								if (e.metaKey || e.ctrlKey) {
									e.preventDefault();
									const el = promptEl;
									if (!el) return;
									const s = el.selectionStart;
									const t = el.selectionEnd;
									prompt = prompt.slice(0, s) + '\n' + prompt.slice(t);
									requestAnimationFrame(() => {
										el.selectionStart = el.selectionEnd = s + 1;
									});
									return;
								}
								e.preventDefault();
								send();
							}}
						></textarea>
						</div>
						<div class="row">
							<AttachButton {att} disabled={busy || running} round />
							<!-- [WHY 2026-12-10] 연속 실행 — 체크하면 새 작업이 사이클 1 이 되고 같은 세션에서 다음 사이클로 이어 간다(새 작업에만 · 이어서 지시엔 못 켠다). -->
							<label
								class="chk"
								title="턴이 끝나도 다음 사이클을 같은 세션에서 이어 갑니다 — 멈추려면 헤더의 «연속 실행 멈춤». 새 작업 시작에만"
							>
								<input type="checkbox" bind:checked={autoOn} disabled={!!cur} /> 연속 실행
							</label>
							{#if autoOn}
								<input
									class="auto-max"
									type="number"
									min="1"
									max="50"
									bind:value={autoMax}
									disabled={!!cur || autoInf}
									aria-label="연속 실행 최대 사이클"
									title="최대 사이클(1~50)"
								/>
								<label
									class="chk"
									title="사이클 제한 없이 이어 갑니다 — «연속 실행 멈춤» · 중지 · 같은 계보 확인으로 멈추고, 커밋 없이 끝난 턴이 연속 3번이면 스스로 멈춥니다"
								>
									<input type="checkbox" bind:checked={autoInf} disabled={!!cur} /> 무한
								</label>
							{/if}
							<span class="grow"></span>
							{#if cur && running}<span class="hint">일하는 중 — 보내면 대기열에</span>{/if}
							<button
								class="round send"
								onclick={send}
								disabled={busy || att.busy || (!prompt.trim() && !att.refs.length)}
								aria-label={cur ? (running ? '대기열에 넣기' : '이어서 지시') : '시작'}
								title="{cur ? (running ? '대기열에 넣기' : '이어서 지시') : '시작'} — Enter · ⌘(Ctrl)+Enter 는 줄바꿈 · 턴이 끝나면 local/ 브랜치에 커밋·푸시 · main 병합은 위 버튼"
								>↑</button
							>
						</div>
						</div>
					</footer>
				{/if}
			</main>
			{#if termOpen && run && !isArchived}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div class="split" onpointerdown={dragSplit}></div>
				<aside class="termpane" style:width="{termWidth}px">
					<AgentTerminal runId={cur} {checkLines} {checkRunning} />
				</aside>
			{/if}
		</div>
		{/if}
	</div>

	{#if mergeOpen && run}
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="modal-bg grow-up" onclick={() => !merging && (mergeOpen = false)}>
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
			<div class="modal" onclick={(e) => e.stopPropagation()}>
				<h3>main 에 병합·푸시</h3>
				<p class="hint">
					<code>{run.branch}</code> ({shortSha(head ?? '')}) — 바뀐 파일에 맞는 검사를 시스템이 골라
					워크트리에서 한 번 돌리고(Seatbelt · 시험 0개 = 실패), 통과하면 main 에 병합·푸시한다.
					main 푸시 = 병행 세션이 배포에 싣는 경로.
				</p>
				{#if run.controlHit?.length}
					<!-- [WHY 2026-12-11] 울타리 관문 — 실행기·검사기·중계·정책을 바꾼 실행은 사람이 이 head 를 검토 완료로 찍어야 병합된다(local-agent-control.ts). -->
					<div class="err">
						🔏 울타리 파일을 바꾼 실행이다 — Claude 검토 뒤에만 병합: {run.controlHit.slice(0, 8).join(' · ')}
						{#if run.reviewedHead && run.reviewedHead === run.head}
							· ✅ 검토 완료({shortSha(run.reviewedHead)})
						{:else}
							<button
								onclick={() => {
									if (confirm(`이 커밋(${shortSha(run.head ?? '')})의 울타리 변경을 검토했습니까? 커밋이 바뀌면 다시 막힙니다.`)) act('control_reviewed');
								}}>울타리 검토 완료</button
							>
						{/if}
					</div>
				{/if}
				{#if run.protectedHit?.length}
					<div class="err">
						⚠ 보호 경로를 건드린 커밋이 있다 — diff 를 먼저 보라: {run.protectedHit
							.slice(0, 8)
							.join(' · ')}
					</div>
				{/if}
				<div class="checklbl">
					자동 검사{#if plan}
						· 바뀐 파일 {plan.files}개{/if}
				</div>
				{#if planErr}<div class="err">검사 목록을 못 만들었다: {planErr}</div>
				{:else if !plan}<div class="hint">바뀐 파일을 보는 중…</div>
				{:else}
					<ol class="plan">
						{#each plan.steps as st (st.label)}<li title={st.cmd}>
								{st.label} <span class="hint">· 파일 {st.files}개</span>
							</li>{/each}
					</ol>
					{#if plan.unchecked.length}
						<div class="checkhint warn">
							⚠ 자동 검사가 없는 파일 {plan.unchecked.length}개(런타임이 따로 읽는 코드 ·
							문서·스키마 등) — diff 로 직접 보라:
							{plan.unchecked.slice(0, 6).join(' · ')}{plan.unchecked.length > 6 ? ' …' : ''}
						</div>
					{/if}
				{/if}
				{#if mergeErr}<div class="err">{mergeErr}</div>{/if}
				{#if mergeView}
					{#if mergeView.steps.length}<div class="hint">
							검사: {mergeView.steps.map((x) => x.label).join(' → ')}
						</div>{/if}
					<pre class="merge-out" bind:this={mergeBox}>{mergeView.lines.join('\n') ||
							(merging ? '검사 시작…' : '')}</pre>
					{#if mergeView.check}
						<div class={mergeView.check.ok ? 'sys ok' : 'err'}>
							{mergeView.check.ok
								? `✅ 검사 통과 · ${((mergeView.check.ms ?? 0) / 1000).toFixed(0)}초`
								: `❌ 검사 실패(코드 ${mergeView.check.code})`}
						</div>
					{/if}
					{#if mergeView.done}
						<div class={mergeView.done.ok ? 'sys ok' : 'err'}>
							{mergeView.done.ok
								? `🔀 main 병합·푸시 ${shortSha(mergeView.done.sha ?? '')}`
								: mergeView.done.v}
						</div>
					{:else}
						<div class="sys">
							<span class="spin">●</span>
							{mergeView.check ? '병합·푸시 중…' : '검사 중…'}
						</div>
					{/if}
				{/if}
				<div class="row end">
					<!-- [WHY 2026-12-12] 사용자 «닫기 버튼은 삭제 — 창 밖을 누르면 닫히고, 끝난 뒤엔 «완료»와 같다». 닫기 = 창 밖 클릭 · Esc(병합 중엔 안 닫힘). -->
					{#if checkFailed}
						<!-- [WHY 2026-12-10] 사용자 요청: 검사 실패하면 «다시 검사 후 병합» 대신 «Qwen 에게 수정 요청»을 기본으로 —
							주 버튼이 되고 다시 검사는 보조로 내려간다. 수정 요청은 다이얼로그를 닫고 같은 실행에 이어서 지시를 보낸다. -->
						<button class="primary" onclick={requestFix} disabled={merging}
							>Qwen 에게 수정 요청</button
						>
						<button onclick={startMerge} disabled={merging}>다시 검사 후 병합</button>
					{:else if mergeView?.done?.ok}
						<!-- [WHY 2026-12-12] 사용자 «병합까지 끝나면 마우스 포인터 그 자리에 완료 버튼» — 같은 자리(주 버튼)가 «완료»로 바뀌고
							누르면 닫힌다(왼쪽 «닫기»까지 옮겨 가지 않게). 닫힌 뒤 다시 열면 예전처럼 «검사 후 병합·푸시» 자리로 돌아간다. -->
						<!-- svelte-ignore a11y_autofocus -->
						<button class="primary merge-main" onclick={() => (mergeOpen = false)} autofocus>완료</button>
					{:else}
						<button
							class="primary merge-main"
							onclick={startMerge}
							disabled={merging || (!plan && !mergeView) || (upToDate && !merging)}
							>{mergeView?.done && !mergeView.done.ok
								? '다시 검사 후 병합'
								: '검사 후 병합·푸시'}</button
						>
					{/if}
				</div>
			</div>
		</div>
	{/if}
	{#if diffOpen && run && diff}
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="modal-bg" onclick={() => (diffOpen = false)}>
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
			<div class="modal" onclick={(e) => e.stopPropagation()}>
				<h3>diff — {run.branch}</h3>
				{#if diff.pending.trim()}<p class="hint">커밋 안 된 파일:</p>
					<pre>{diff.pending}</pre>{/if}
				<pre class="stat">{diff.stat || '(main 과 차이 없음)'}</pre>
				<pre class="patch">{diff.diff}</pre>
				<div class="row end">
					<button onclick={() => (diffOpen = false)}>닫기</button>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.agent {
		display: flex;
		height: 100%;
		min-height: 0;
		--accent: #2563eb;
		--soft: color-mix(in srgb, var(--text-primary) 6%, transparent);
	}
	/* [WHY 2026-12-09] 사용자 «컨텐츠 헤더가 컨텐츠 + 터미널 위에 있는 헤더로» — .right 는 헤더 + 두 칸 영역(.panes)을 세로로,
		.panes 는 대화 칸과 터미널 칸을 가로로 쌓는다. 헤더(.bar)는 이제 두 칸 폭에 걸쳐 걸린다 — 예전엔 대화 칸 안에만 있어서
		터미널 자기 머리줄과 나란히 나눠 쓰인 것처럼 보였다. */
	.right {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.panes {
		flex: 1;
		display: flex;
		min-height: 0;
	}
	.split {
		width: 5px;
		cursor: col-resize;
		flex-shrink: 0;
		background: var(--border-color);
	}
	.split:hover {
		background: var(--accent);
	}
	/* [WHY 2026-12-07] 좁은 창(1024px 실측)에서 터미널 560px 가 대화 칸을 150px 로 눌렀다 — 터미널이 먼저 줄고 대화 칸은 380px 를 지킨다. */
	.termpane {
		flex-shrink: 1;
		min-width: 280px;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	/* [WHY 2026-12-09] 터미널 토글 켜짐 색 — 헤더는 TopBar 가 그리지만 버튼은 이 페이지 snippet 이 만든다(스코프 해시는 여기 것). */
	button.on {
		background: color-mix(in srgb, var(--accent) 22%, transparent);
	}
	/* [WHY 2026-12-09] 헤더 조작(모델·생각 셀렉트 · 체크박스) 모양 — Chat(/llm) 과 같게. snippet 은 이 페이지 스코프다. */
	select {
		background: var(--bg-secondary);
		color: var(--text-primary);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 5px 8px;
		font: inherit;
		font-size: 0.8rem;
		max-width: 300px;
	}
	.chk {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 0.8rem;
		color: var(--text-secondary);
		cursor: pointer;
		user-select: none;
		white-space: nowrap; /* [WHY 2026-12-12] «연속 실행»(두 낱말)이 좁은 입력줄에서 «연속 실 / 행»으로 쪼개지지 않게 */
		flex-shrink: 0;
	}
	.pill {
		display: inline-block;
		padding: 0 6px;
		border-radius: 999px;
		font-size: 0.7rem;
		background: var(--soft);
	}
	.pill.running {
		background: color-mix(in srgb, #f59e0b 25%, transparent);
	}
	.pill.done {
		background: color-mix(in srgb, #10b981 22%, transparent);
	}
	.pill.error {
		background: color-mix(in srgb, #ef4444 22%, transparent);
	}
	.main {
		flex: 1;
		min-width: 380px;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	/* [WHY 2026-12-09] 헤더 형태(.bar)는 TopBar 컴포넌트가 맡는다 — 여기선 안의 버튼·뱃지 색만 남긴다. */
	.grow {
		flex: 1;
	}
	.branch,
	.sha {
		font-size: 0.8rem;
	}
	.sha.ok {
		color: #10b981;
	}
	.hint {
		color: var(--text-secondary);
		font-size: 0.8rem;
	}
	/* [WHY 2026-12-10] 연결 표시 — Chat 탭(/llm) 상태 줄의 점·모양을 본따 이 페이지 스코프에 둔다(ok=연결됨 · bad=닿지 않음 · wait=미정). */
	.hostconn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		display: inline-block;
	}
	.dot.ok {
		background: #16a34a;
	}
	.dot.bad {
		background: #dc2626;
	}
	.dot.wait {
		background: #d97706;
	}
	button {
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		font-size: 0.85rem;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: white;
	}
	button.danger {
		color: #ef4444;
	}
	/* [WHY 2026-12-10] 연속 실행 — 헤더 사슬 배지(켜짐·멈춤) · «연속 실행 멈춤» 버튼(빨간 테두리) · 다음 사이클 카드의 실행 링크. */
	/* [WHY 2026-12-12] 이 실행의 대상 — 평소엔 옅게, 사이드바에서 고른 대상과 다르면 주황 굵게(그 실행에 지시하면 이 대상에서 돈다). */
	.run-target {
		padding: 0 8px;
		border-radius: 999px;
		font-size: 0.75rem;
		white-space: nowrap;
		color: var(--text-secondary);
		background: var(--bg-secondary);
		border: 1px solid var(--border-color);
	}
	/* [WHY 2026-12-17] «⏰ 예약 제목» — 누르면 예약 상세. 길면 줄인다. */
	.sched-badge {
		max-width: 260px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 0 8px;
		border-radius: 999px;
		font: inherit;
		font-size: 0.75rem;
		color: var(--text-primary);
		background: var(--bg-secondary);
		border: 1px solid var(--border-color);
		cursor: pointer;
	}
	.sched-badge:hover {
		background: var(--soft);
	}
	.run-target.other {
		font-weight: 700;
		color: #f59e0b;
		background: color-mix(in srgb, #f59e0b 15%, transparent);
		border-color: #f59e0b;
	}
	.auto-badge {
		padding: 0 8px;
		border-radius: 999px;
		font-size: 0.75rem;
		background: color-mix(in srgb, #10b981 20%, transparent);
		color: #10b981;
		white-space: nowrap;
	}
	.auto-badge.off {
		background: color-mix(in srgb, #ef4444 15%, transparent);
		color: #ef4444;
	}
	button.auto-stop {
		border-color: #ef4444;
		color: #ef4444;
	}
	.auto-card {
		align-self: flex-start;
		padding: 6px 12px;
		border-radius: 8px;
		background: color-mix(in srgb, #10b981 14%, transparent);
		font-size: 0.85rem;
	}
	button.link {
		padding: 0;
		border: none;
		background: none;
		color: var(--accent);
		text-decoration: underline;
		font-size: inherit;
	}
	input.auto-max {
		width: 58px;
		background: var(--bg-secondary);
		color: var(--text-primary);
		border: 1px solid var(--border-color);
		border-radius: 6px;
		padding: 4px 6px;
		font: inherit;
		font-size: 0.8rem;
	}
	.err {
		margin: 8px 16px;
		padding: 8px 12px;
		border-radius: 8px;
		background: color-mix(in srgb, #ef4444 14%, transparent);
		white-space: pre-wrap;
		font-size: 0.85rem;
	}
	/* [WHY 2026-12-12] 데몬 재접속 중 띠 — 오류가 아니라 기다림이라 회색 */
	.link-lost {
		margin: 8px 16px;
		padding: 6px 12px;
		border-radius: 8px;
		background: var(--soft, color-mix(in srgb, var(--text-primary) 6%, transparent));
		color: var(--text-secondary);
		font-size: 0.85rem;
	}
	/* [WHY 2026-12-10] «보관된 실행 — 읽기 전용» 띠(.err 와 같은 자리·모양, 회색 톤). */
	.archived-band {
		margin: 8px 16px 0;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px dashed var(--border-color);
		background: var(--soft);
		color: var(--text-secondary);
		font-size: 0.85rem;
	}
	.scroll {
		flex: 1;
		overflow-y: auto;
		padding: 16px 24px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	/* [WHY 2026-12-12] 높이 변화를 재는 안쪽 상자(ResizeObserver) — 예전 .scroll 의 세로 쌓기·간격을 그대로 넘겨받는다 */
	.scroll-body {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	/* [WHY 2026-12-13] 사용자 «글이 길어져 스크롤이 버벅인다» — 화면 밖 행은 브라우저가 레이아웃·그리기를 건너뛴다.
	   높이는 한 번 그려진 값을 기억하고(auto), 아직 안 그려진 행은 3em 으로 어림한다. */
	.scroll-body > :global(*) {
		content-visibility: auto;
		contain-intrinsic-block-size: auto 3em;
	}
	.older {
		text-align: center;
		font-size: 0.8rem;
		color: var(--text-secondary);
	}
	.older-err {
		color: #ef4444;
		margin-right: 8px;
	}
	.pre-out {
		align-self: flex-end;
		width: 80%;
		border: 1px solid var(--border-color);
		border-radius: 10px;
		background: var(--bg-secondary);
		font-size: 0.85rem;
	}
	.pre-out.bad {
		border-color: var(--danger, #d33);
	}
	.pre-out summary {
		cursor: pointer;
		padding: 7px 11px;
		color: var(--text-secondary);
	}
	.pre-out pre {
		margin: 0;
		padding: 8px 11px;
		max-height: 60vh;
		overflow: auto;
		white-space: pre-wrap;
		font-size: 0.8rem;
		border-top: 1px solid var(--border-color);
	}
	.pre-out .hint {
		padding: 0 11px 8px;
	}
	.user {
		align-self: flex-end;
		max-width: 80%;
		background: color-mix(in srgb, var(--accent) 14%, transparent);
		padding: 10px 14px;
		border-radius: 12px;
		white-space: pre-wrap;
	}
	.money {
		color: #fff;
		background: #dc2626;
		border-radius: 4px;
		padding: 0 6px;
		font-size: 11px;
	}
	.modal-bg {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 50;
	}
	.modal {
		width: min(860px, 92vw);
		max-height: 86vh;
		overflow: auto;
		background: var(--bg-primary);
		border: 1px solid var(--border-color);
		border-radius: 12px;
		padding: 16px 18px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.modal h3 {
		margin: 0;
	}
	/* [WHY 2026-12-12] 사용자 «병합까지 끝나면 마우스 포인터 그 자리에 완료 버튼». 검사 출력·결과 줄이 붙으며 창이 자라면 가운데 정렬은
	 *  아래로도 늘어 버튼이 밀린다(실측 85px) ⇒ 병합 창은 아래 끝을 고정하고 위로 자란다 + 주 버튼 너비를 고정해 «완료»가 같은 자리. */
	.modal-bg.grow-up {
		align-items: flex-end;
		padding-bottom: 12vh;
	}
	.modal-bg.grow-up .modal {
		max-height: 80vh;
	}
	.modal .merge-main {
		min-width: 9.5em;
	}
	.modal .row {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.modal .row.end {
		justify-content: flex-end;
		margin-top: 6px;
	}
	.plan {
		margin: 4px 0 6px;
		padding-left: 22px;
		font-size: 0.85rem;
		line-height: 1.6;
	}
	.modal .checklbl {
		font-size: 12px;
	}
	.modal .checkhint.warn {
		color: #f59e0b;
		font-size: 11px;
	}
	.merge-out {
		margin: 0;
		max-height: 40vh;
		min-height: 80px;
		overflow: auto;
		background: #0b1220;
		color: #d6deeb;
		padding: 8px 10px;
		border-radius: 8px;
		font:
			12px/1.45 ui-monospace,
			monospace;
		white-space: pre-wrap;
		word-break: break-all;
	}
	.md {
		line-height: 1.6;
	}
	.md :global(ol),
	.md :global(ul) {
		padding-left: 1.4em;
	}
	.md :global(pre) {
		overflow-x: auto;
	}
	/* [WHY 2026-12-12] 코드 블록 띠(언어 이름 · «복사» 버튼) — renderLlm 이 그려 넣고(`#lib/code-copy`), 클릭은 .md 에서 위임으로 받는다.
		이 화면의 마크다운 pre에는 테두리가 없으니 띠는 프레임 없이 코드 위에 얇은 줄로 둔다(Chat 탭의 띠와 모양만 다르고 동작은 같다). */
	.md :global(.llm-code) {
		margin: 0.7em 0;
	}
	.md :global(.llm-code-bar) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 4px;
	}
	.md :global(.llm-code-lang) {
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--text-secondary);
		letter-spacing: 0.03em;
	}
	.md :global(.llm-code-copy) {
		border: 1px solid transparent;
		background: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.72rem;
		padding: 2px 8px;
		border-radius: 6px;
		cursor: pointer;
	}
	.md :global(.llm-code-copy:hover) {
		border-color: var(--border-color);
		color: var(--text-primary);
	}
	.md :global(.llm-code-copy[data-llm-flash='ok']) {
		color: #16a34a;
	}
	.md :global(.llm-code-copy[data-llm-flash='fail']) {
		color: #dc2626;
	}
	.md :global(.llm-code > pre) {
		margin: 0;
	}
	.think summary,
	.tool summary,
	.fold > summary {
		cursor: pointer;
		font-size: 0.82rem;
		color: var(--text-secondary);
	}
	.tool {
		border-left: 3px solid var(--border-color);
		padding-left: 8px;
	}
	.tool.bad {
		border-left-color: #ef4444;
	}
	.tool summary code {
		color: var(--text-primary);
	}
	/* [WHY 2026-12-10] 접힌 도구 그룹(Claude 앱처럼 «실행됨 명령 N개») — .tool 과 어울리게 왼쪽 띠 + 회색 요약, › 화살표는 펼치면 90° 돌고
		실패 도구가 있으면 .bad 처럼 빨간 톤. 기본 마커(▸)는 지우고 › 로 통일한다. */
	.fold {
		border-left: 3px solid var(--border-color);
		padding-left: 8px;
	}
	.fold.bad {
		border-left-color: #ef4444;
	}
	.fold.bad > summary {
		color: #ef4444;
	}
	.fold > summary {
		list-style: none;
	}
	.fold > summary::-webkit-details-marker {
		display: none;
	}
	.fold > summary::before {
		content: '›';
		display: inline-block;
		margin-right: 6px;
		transition: transform 0.15s ease;
	}
	.fold[open] > summary::before {
		transform: rotate(90deg);
	}
	pre {
		white-space: pre-wrap;
		word-break: break-all;
		font-size: 0.78rem;
		background: var(--soft);
		padding: 8px;
		border-radius: 6px;
		max-height: 360px;
		overflow: auto;
	}
	.approval {
		border: 1px solid #f59e0b;
		border-radius: 10px;
		padding: 10px 12px;
		background: color-mix(in srgb, #f59e0b 8%, transparent);
	}
	.approval.done,
	.approval.rejected {
		border-color: var(--border-color);
		background: none;
	}
	.approval.rejected pre {
		text-decoration: line-through;
		opacity: 0.6;
	}
	.ap-head {
		font-weight: 600;
		margin-bottom: 6px;
	}
	.ap-btns {
		display: flex;
		gap: 8px;
		margin-top: 8px;
	}
	.linkish {
		background: none;
		border: none;
		padding: 0;
		color: var(--accent, #2563eb);
		cursor: pointer;
		font: inherit;
		text-decoration: underline;
	}
	.ap-res.allow {
		color: #10b981;
	}
	.ap-res.deny {
		color: #ef4444;
	}
	.sys {
		font-size: 0.82rem;
		color: var(--text-secondary);
	}
	.sys.ok {
		color: #10b981;
	}
	/* [WHY 2026-12-10] «백그라운드 작업» 카드 — 실패(종료 코드 != 0)는 빨간 쪽, 명령 조각은 회색 모노. */
	.sys.bad {
		color: #ef4444;
	}
	.bgcmd {
		color: var(--text-secondary);
		font-size: 0.75rem;
	}
	.bg-badge {
		padding: 0 8px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, #6366f1 45%, transparent);
		background: color-mix(in srgb, #6366f1 18%, transparent);
		color: #818cf8;
		font-size: 0.75rem;
		white-space: nowrap;
		cursor: pointer;
	}
	.log {
		font-size: 0.75rem;
		color: var(--text-secondary);
	}
	.spin {
		animation: blink 1s infinite;
	}
	@keyframes blink {
		50% {
			opacity: 0.3;
		}
	}
	.modal .patch {
		max-height: 600px;
	}
	/* [WHY 2026-12-12] 사용자 «입력창을 chat 처럼» — Chat(ChatComposer)과 같은 둥근 카드 한 장 · 얇은 테두리 · 옅은 그림자.
		포커스 때 테두리만 살짝 진해지고 · 끌어다 놓기 위에서는 accent 테두리. */
	.composer {
		padding: 8px 16px 14px;
	}
	.composer .card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		background: var(--bg-primary);
		border: 1px solid var(--border-color);
		border-radius: 24px;
		padding: 10px 14px;
		box-shadow: 0 1px 6px rgba(0, 0, 0, 0.05);
	}
	.composer .card:focus-within {
		border-color: color-mix(in srgb, var(--text-secondary) 45%, var(--border-color));
	}
	.composer .card.drag {
		border-color: var(--accent, #2563eb);
		background: color-mix(in srgb, var(--accent, #2563eb) 6%, var(--bg-primary));
	}
	.composer .ta {
		position: relative;
	}
	.uimgs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-bottom: 6px;
	}
	.uimgs img {
		display: block;
		max-height: 160px;
		max-width: 240px;
		border-radius: 8px;
	}
	/* 글칸 — 카드 너비 꽉 · 테두리·배경 없음 · 내용에 따라 늘어나고 약 10줄 뒤엔 스크롤. */
	.composer textarea {
		width: 100%;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--text-primary);
		font: inherit;
		font-size: 0.95rem;
		line-height: 1.5;
		resize: none;
		min-height: 1.5em;
		max-height: 14.25rem;
		padding: 2px 0;
		field-sizing: content;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		margin-top: 8px;
		font-size: 0.85rem;
	}
	.composer .row {
		gap: 12px;
		margin-top: 0;
	}
	.composer .round.send {
		width: 34px;
		height: 34px;
		padding: 0;
		border: 0;
		border-radius: 50%;
		display: grid;
		place-items: center;
		flex-shrink: 0;
		background: var(--text-primary);
		color: var(--bg-primary);
		font: inherit;
		font-size: 1.05rem;
		line-height: 1;
		cursor: pointer;
	}
	.composer .round.send:hover:not(:disabled) {
		opacity: 0.85;
	}
	.composer .round.send:disabled {
		opacity: 0.4;
		cursor: default;
	}
	/* [WHY 2026-12-10] 컨텍스트 미터(헤더 branch·커밋 옆) — 작은 막대 + «컨텍스트 42% · 54k/128k». 80%↑ 주황 · 95%↑ 빨강(판정 = #lib/agent-ctx). */
	.ctxmeter {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.75rem;
		color: var(--text-secondary);
		white-space: nowrap;
	}
	.ctxmeter.warn {
		color: #f59e0b;
	}
	.ctxmeter.bad {
		color: #ef4444;
	}
	.speed {
		font-variant-numeric: tabular-nums;
		color: var(--text-muted, #888);
		white-space: nowrap;
	}
	.speed.waiting {
		color: var(--warn, #b7791f);
	}
	.sys.working code {
		font-size: 0.85em;
		opacity: 0.8;
	}
	.speed.live {
		color: var(--accent, #2f7d4f);
		font-weight: 600;
	}
	.ctxbar {
		width: 56px;
		height: 6px;
		border-radius: 999px;
		background: var(--soft);
		overflow: hidden;
		flex: none;
	}
	.ctxbar > span {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: #10b981;
	}
	.ctxmeter.warn .ctxbar > span {
		background: #f59e0b;
	}
	.ctxmeter.bad .ctxbar > span {
		background: #ef4444;
	}
	/* «대기 중인 지시» 카드(입력창 위) — 흐린 색 + 내용 접기 + 취소 */
	.queued {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 16px 0;
	}
	.qcard {
		border: 1px dashed var(--border-color);
		border-radius: 10px;
		padding: 6px 10px;
		opacity: 0.75;
	}
	.qcard > summary {
		cursor: pointer;
		font-size: 0.82rem;
		color: var(--text-secondary);
		list-style: none;
		user-select: none;
	}
	.qcard > summary::-webkit-details-marker {
		display: none;
	}
	.qcard pre {
		margin: 6px 0;
		max-height: 120px;
	}
	.qbtns {
		display: flex;
		justify-content: flex-end;
	}
</style>
