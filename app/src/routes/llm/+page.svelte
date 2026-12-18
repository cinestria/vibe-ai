<script lang="ts">
	// [WHY 2026-12-06] gpu1 LLM — gpu1 의 로컬 모델(Basalt · Qwen4-35B-A3B NVFP4)과 대화하는 화면(사용자 요청).
	//   서버(`/api/llm/*`)가 ssh 터널을 열어 gpu1 의 Basalt 에 닿는다 ⇒ 로컬 스튜디오(vite dev)에서만 동작, 배포본은 503 사유를 그대로 띄운다.
	//   응답 = 서버가 Basalt SSE 를 풀어 보낸 NDJSON 사건(think · text · tool · tool_done · stat · error).
	//   🔑 «인터넷» 체크(사용자): 모델에게 web_search(gpu1 SearXNG) · fetch_url 도구를 준다 — 실행은 서버(`#lib/server/llm-tools`),
	//     화면은 부른 도구를 답 위에 접어서 보여 준다. 다음 턴엔 답 본문만 다시 보낸다(도구 결과 원문은 그 턴에서 끝난다).
	//   🔑 이미지 입력(사용자): 📎 버튼 · 붙여넣기 · 끌어다 놓기 → 긴 변 1600px JPEG 로 줄여 data URL 로 싣는다(원본 그대로면 수 MB).
	//   🔑 대화의 원본 = 맥 디스크 `$VIBE_AI_DATA/llm-chats/<id>.json`(`/api/llm/chats`). 왼쪽 세션 사이드바가 그 목록이고,
	//     Claude 세션은 `bin/llm-chats` 로 읽는다(사용자: 「니가 바로 확인할수 있게」 · 「사이드바로 세션」).
	//     localStorage 는 설정 + 지금 대화의 캐시일 뿐 — 페이지를 열 때 디스크에 없는 대화면 올린다(예전 브라우저 전용 대화 구제).
	//   🔑 모델은 첫 요청에 gpu1 메모리에 ~20GB 올라가(~20초) 5분 쉬면 내려간다 — 그 사이엔 같은 호스트의 배치 잡과 메모리를 나눠 쓴다.
	//   ⚠ 모델 출력은 마크다운으로 그리되 원시 HTML 은 글자로 바꾼다(`#lib/llm-markdown`).
	//   체크박스(사용자): «수식» = LaTeX 를 KaTeX 로 · «한국어 고정» = 시스템 프롬프트로 다른 언어 섞임 억제(기록 파일에 system 으로 남는다).
	//   🔑 «그림» 체크(사용자: 「ChatGPT 처럼」): generate_image 도구(gpu1 Qwen-Image)를 준다 — 모델이 한국어 요청을 영어 묘사문으로
	//     바꿔 부르고, 그린 그림은 답 안에 뜬다. 다음 턴엔 assistant 의 `gen`(파일 이름 · 프롬프트)을 돌려줘 «이거 고쳐줘»가 번호로 이어진다.
	//   ⚠ 전역 CSS 가 `* { padding: 0 }` 이다 — 마크다운 목록(ol/ul)은 여기서 들여쓰기를 되살려야 번호가 왼쪽 밖으로 잘리지 않는다.
	import { onMount, tick } from 'svelte';
	import 'katex/dist/katex.min.css';
	import { renderLlm } from '#lib/llm-markdown.ts';
	// [WHY 2026-12-12] 코드 블록 «복사» — 띠는 renderLlm 이 그리고(`#lib/code-copy`), 클릭은 .md 한 곳에서 위임으로 받는다.
	import { handleCodeCopy } from '#lib/code-copy.ts';
	import AnswerCopy from '#lib/components/AnswerCopy.svelte';
	// [WHY 2026-12-12] «다시 만들기» — 판정(언제 뜨나 · 뭘 자르나)은 순수 함수(#lib/llm-regen · 시험 있음), 버튼은 컴포넌트.
	import { canRegenerate, withoutLastReply } from '#lib/llm-regen.ts';
	import RegenButton from '#lib/components/RegenButton.svelte';
	// [WHY 2026-12-12] «고치기» — 판정·자르기는 순수 함수(#lib/llm-edit · 시험 있음), 편집 상자는 컴포넌트.
	import { canEditQuestion, withEditedQuestion } from '#lib/llm-edit.ts';
	import EditQuestion from '#lib/components/EditQuestion.svelte';
	// [WHY 2026-12-12] 대화 검색 칸(디바운스 안에는 컴포넌트) — 훑는 일은 서버(/api/llm/chats?q= · #lib/server/llm-chat-search).
	import ChatSearch from '#lib/components/ChatSearch.svelte';
	import TopBar from '#lib/components/TopBar.svelte';
	// [WHY 2026-12-12] 메시지 입력창 — 하나의 둥근 카드(Open WebUI 모양 · ChatComposer). 첨부·붙여넣기·끌어다 놓기는 예전과 같고, 보내기/중지 판단만 여기서 넘긴다.
	import ChatComposer from '#lib/components/ChatComposer.svelte';
	import { hostName } from '#lib/host-names.svelte.ts';
	import { ImageAttacher, imgSrc } from '#lib/image-attach.svelte.ts';
	import ImageViewer from '#lib/components/ImageViewer.svelte';
	import { STORE, THINKS, KOREAN_ONLY, LLM_HOSTS, hostOptionLabel, hostAllowed, hostForModel, thinkForModel, modelOptionLabel, prefs, loadPrefs, savePrefs, headerSchedPrefs } from '#lib/llm-prefs.svelte.ts';
	// [WHY 2026-12-17] 사용자 «Chat 탭에도 만들어줘»(Code 탭의 예약 작업) — 사이드바 «예약» 탭 · 본문 상세 · 만들기 창은 Code 와 같은 컴포넌트(kind='chat').
	//   예약이 만든 대화는 «대화» 목록에 없다가 사람이 이어서 물으면 오른다(#lib/llm-chat-fold inChatList) — 서버 = #lib/server/llm-schedule.
	import AgentScheduleView from '#lib/components/AgentScheduleView.svelte';
	import AgentScheduleDialog from '#lib/components/AgentScheduleDialog.svelte';
	import { describeNext, describeWhen, type Schedule } from '#lib/agent-schedule.ts';
	import { normalizeProposal, proposalHead, proposalLines, type SchedProposal } from '#lib/sched-proposal.ts';
	import { inChatList } from '#lib/llm-chat-fold.ts';

	// 첫 토큰 = 보낸 순간부터 모델이 낸 첫 토큰(생각 포함)까지 · 첫 답변 = 답 본문 첫 글자까지(생각 모드면 둘이 크게 다르다).
	//   브라우저에서 잰 값이라 터널 왕복이 들어 있다.
	type Stat = { tokens: number; tps: number; totalSec: number; loadSec: number; ttftSec?: number; firstAnswerSec?: number };
	// [WHY 2026-12-17] shots = youtube_frames 가 뽑은 화면(저장소 이름 `upload:<name>` · 이름표) — 도구 줄 아래 썸네일 · 누르면 ImageViewer
	// [WHY 2026-12-17] proposal = schedule_chat 가 낸 예약 제안(카드) · saved = 카드를 눌러 만든 예약 id
	type Proposal = SchedProposal;
	type ToolStep = { id: string; name: string; args: unknown; ok?: boolean; summary?: string; shots?: { ref: string; label: string }[]; proposal?: Proposal; saved?: string };
	type GenImg = { name: string; prompt: string; width?: number; height?: number; seed?: number; gen_ms?: number; load_ms?: number };
	type Msg = { role: 'user' | 'assistant'; content: string; images?: string[]; gen?: GenImg[]; thinking?: string; tools?: ToolStep[]; stat?: Stat; error?: string };
	type Status = {
		runtime: string;
		loaded: boolean;
		loading: boolean;
		images: boolean;
		// [WHY 2026-12-18] hosts = 그 모델이 도는 호스트(미스트랄 5 나노 = gpu2) — 없으면 Basalt 모델(어느 호스트든)
		models: { name: string; ctx: number | null; vision: boolean; hosts?: string[] }[];
		// [WHY 2026-12-09] LLM 여러 호스트(gpu1 · gpu2 …) — 호스트마다 올라감·부하. 요청은 서버가 고른다(`#lib/server/llm-backend` pickLlm).
		hosts?: { host: string; reachable: boolean; loaded: boolean; loading: boolean; running: number; queued: number }[];
		// [WHY 2026-12-10] 맥 예비(hosts/mac-llm)는 올라감/내려감만 — 호스트 셀렉트 «맥 · 느린 예비 · 64K» 라벨이 쓴다.
		macUp?: boolean;
		// [WHY 2026-12-18] 미스트랄 5 나노가 지금 떠 있나(null = 이 머신 묶음에 없음) — 모델 선택지 «올라감»/«내려감»
		nanoUp?: boolean | null;
	};
	type Session = { id: string; title: string; model: string; turns: number; createdAt: string; updatedAt: string; hits?: string[]; schedule?: { id: string; title: string } };

	let status = $state<Status | null>(null);
	let statusErr = $state('');
	let connecting = $state(true);
	// [WHY 2026-12-09] 사용자 «생성할 때 몇초 걸렸는지도» — 그리는 동안 초를 세고, 끝나면 그림 아래 «생성 N초(+모델 로딩)».
	let gone = $state<Record<string, boolean>>({}); // 이미지 생성 탭에서 지운 그림
	let paintT0 = 0;
	let nowMs = $state(Date.now());
	const paintSec = () => Math.max(0, Math.round((nowMs - paintT0) / 1000));
	let system = $derived(prefs.koreanOnly ? KOREAN_ONLY : '');
	let msgs = $state<Msg[]>([]);
	let input = $state('');
	// [WHY 2026-12-12] «고치기» — 고치는 중인 user 메시지 자리(판정·자르기는 #lib/llm-edit). 대화가 통째로 바뀌면(새 대화·세션 열기) null 로 되돌린다.
	let editIdx = $state<number | null>(null);
	let busy = $state(false);
	let ctrl: AbortController | null = null;
	let chatId = $state('');
	let logState = $state<'' | 'ok' | 'fail'>('');
	let logErr = $state('');
	let sessions = $state<Session[]>([]);
	let sessionsErr = $state('');
	// [WHY 2026-12-12] 대화 검색 — 검색 칸(ChatSearch)이 다듬긴 글자 · 빈 값 = 전체 목록. seq = 늦은 응답 가드(다음 검색이 앞의 것을 덮어 쓴다).
	let sessQ = $state('');
	let sessSeq = 0;
	// [WHY 2026-12-17] Chat 예약 — sideTab = 사이드바 탭 · sched = 본문에 연 예약(있으면 대화 칼럼 대신 상세) · chatSched = 지금 대화를 만든 예약
	let sideTab = $state<'chats' | 'sched'>('chats');
	let schedules = $state<Schedule[]>([]);
	let schedRunning = $state<string[]>([]); // 답을 받는 중인 대화 id(서버가 쓰는 중 — 열어 둔 화면은 몇 초마다 다시 읽는다)
	let schedErr = $state('');
	let sched = $state<string | null>(null);
	let schedRev = $state(0);
	let newSched = $state(false);
	let draftFrom = $state<ToolStep | null>(null); // «고쳐서 만들기» — 이 카드의 제안으로 만들기 창을 연다
	let cardErr = $state<Record<string, string>>({});
	let chatSched = $state<{ id: string; title: string } | null>(null);
	// 검색 중이면 다 보인다(찾으면 나와야 한다) · 아니면 예약이 만든 대화는 이어서 물은 것만
	let visibleSessions = $derived(sessQ ? sessions : sessions.filter(inChatList));
	// 열린 대화가 목록에 없는 예약 대화면 그 예약 행을 칠한다
	let curSchedRow = $derived(sched ?? (chatSched && !visibleSessions.some((x) => x.id === chatId) ? chatSched.id : null));
	let listEl: HTMLDivElement | undefined = $state();
	let inputEl: HTMLTextAreaElement | undefined = $state();

	const ctxK = (n: number | null) => (n ? `${Math.round(n / 1024)}K` : '?');
	const sec = (s: number) => (s < 10 ? `${s.toFixed(1)}초` : `${Math.round(s)}초`);
	let loadedNow = $derived(status?.loaded ?? false);
	let visionOn = $derived(!!status?.images && (status?.models.find((m) => m.name === prefs.model)?.vision ?? false));

	// [WHY 2026-12-09] 그림 첨부(줄이기 · 올리기 · 붙여넣기 · 놓기) = 공용 `#lib/image-attach.svelte` — Code(/agent) 와 같은 것.
	const att = new ImageAttacher({ enabled: () => visionOn, max: 8, after: () => inputEl?.focus() });

	function ago(iso: string): string {
		const s = (Date.now() - Date.parse(iso)) / 1000;
		if (!Number.isFinite(s)) return '';
		if (s < 60) return '방금';
		if (s < 3600) return `${Math.floor(s / 60)}분 전`;
		if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
		if (s < 86400 * 7) return `${Math.floor(s / 86400)}일 전`;
		return iso.slice(0, 10);
	}
	function dayGroup(iso: string): string {
		const d = new Date(iso);
		const today = new Date();
		const diff = Math.floor((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
		return diff <= 0 ? '오늘' : diff === 1 ? '어제' : diff < 7 ? '이번 주' : '이전';
	}
	let grouped = $derived.by(() => {
		const out: { label: string; items: Session[] }[] = [];
		for (const s of visibleSessions) {
			const g = dayGroup(s.updatedAt);
			if (out.at(-1)?.label !== g) out.push({ label: g, items: [] });
			out.at(-1)!.items.push(s);
		}
		return out;
	});

	async function loadStatus() {
		connecting = true;
		statusErr = '';
		try {
			const r = await fetch('/api/llm/status');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			status = j;
			if (!prefs.model || !j.models.some((m: { name: string }) => m.name === prefs.model)) prefs.model = j.models[0]?.name ?? '';
		} catch (e) {
			statusErr = String((e as Error).message ?? e);
		} finally {
			connecting = false;
		}
	}

	// [WHY 2026-12-06] 「Failed to fetch」 = 브라우저가 스튜디오 서버에 아예 닿지 못했다(응답 없음 · 서버 꺼짐/재시작 중).
	//   원문만 띄우면 무슨 뜻인지 모른다(사용자 질문) ⇒ 뜻을 붙이고, 다음에 성공하면 지운다(한 번 실패가 계속 붙어 있지 않게).
	function errText(e: unknown): string {
		const m = String((e as Error)?.message ?? e);
		return /failed to fetch|load failed|networkerror/i.test(m) ? `스튜디오 서버 응답 없음(${m}) — 개발 서버가 꺼졌거나 재시작 중` : m;
	}

	async function loadSessions() {
		const seq = ++sessSeq;
		try {
			// [WHY 2026-12-12] 검색 중이면 q 로 거른다(서버가 디스크 대화를 훑음) — 빈 값이면 예전대로 전체 목록.
			const r = await fetch(sessQ ? `/api/llm/chats?q=${encodeURIComponent(sessQ)}` : '/api/llm/chats');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			if (seq !== sessSeq) return; // 이미 다음 검색이 나섰다 — 늦은 응답은 목록에 넣지 않는다
			sessions = j.chats;
			sessionsErr = '';
		} catch (e) {
			if (seq !== sessSeq) return;
			sessionsErr = errText(e);
		}
	}

	// 검색 칸(ChatSearch)이 디바운스 뒤 부른다 — 다듬긴 글자로 목록을 거르고 다시 온다.
	function onSearch(q: string) {
		sessQ = q;
		loadSessions();
	}

	async function loadSchedules() {
		try {
			const r = await fetch('/api/agent/chat-schedules');
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			schedules = j.schedules;
			schedRunning = j.running ?? [];
			schedErr = '';
		} catch (e) {
			schedErr = errText(e);
		}
	}

	function openSched(id: string) {
		if (busy) return;
		sched = id;
		sideTab = 'sched';
		schedRev++;
	}

	// [WHY 2026-12-17] 사용자 «스스로 예약은 못거네? 걸수 있게» — 모델의 예약 제안(schedule_chat) 카드. 저장은 사람이 누를 때만
	//   (#lib/server/llm-schedule-tool 머리말 — 웹 글에 섞인 지시로 예약이 몰래 쌓이지 않게). 실행 설정 = 누르는 순간의 헤더 값.
	//   [WHY 2026-12-17] 사용자 «모델이 스스로 예약 수정도» — 고치기 · 끄기 · 지우기 제안(schedule_change)도 같은 카드. op 없는 옛 제안 = 만들기.
	async function applyProposal(tc: ToolStep) {
		const p = tc.proposal ? normalizeProposal(tc.proposal) : null;
		if (!p || tc.saved) return;
		if (p.op === 'delete' && !confirm(`예약 «${p.title}» 을(를) 지운다 — 되돌릴 수 없다(이미 만든 대화는 남는다).`)) return;
		cardErr[tc.id] = '';
		try {
			const base = '/api/agent/chat-schedules';
			const r =
				p.op === 'create'
					? await fetch(base, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ title: p.title, prompt: p.prompt, when: p.when, enabled: true, prefs: headerSchedPrefs(true) })
						})
					: p.op === 'update'
						? await fetch(`${base}/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p.patch) })
						: await fetch(`${base}/${p.id}`, { method: 'DELETE' });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			markSaved(tc, p.op === 'create' ? j.schedule.id : p.id);
			if (p.op !== 'create' && sched === p.id) schedRev++;
		} catch (e) {
			cardErr[tc.id] = errText(e);
		}
	}
	function markSaved(tc: ToolStep, id: string) {
		tc.saved = id;
		loadSchedules();
		if (!busy) {
			save();
			logChat();
		}
	}

	/** 예약 기록에서 대화 열기 — 본문을 대화 칼럼으로 되돌린다. */
	async function openFromSched(id: string) {
		sched = null;
		await loadSessions();
		await openSession(id);
	}

	function save() {
		// [WHY 2026-12-09] 설정(모델·생각·체크박스)은 공용 모듈이 같은 저장소에 쓴다 — Code(/agent) 탭과 값을 나눈다.
		savePrefs({ msgs, chatId });
	}

	onMount(() => {
		loadPrefs();
		try {
			const s = JSON.parse(localStorage.getItem(STORE) ?? 'null');
			if (s) {
				msgs = Array.isArray(s.msgs) ? s.msgs : [];
				chatId = typeof s.chatId === 'string' ? s.chatId : '';
			}
		} catch {
			/* 깨진 저장분은 버린다 */
		}
		// 새 id 는 바로 저장한다 — 안 그러면 페이지를 열 때마다 같은 대화가 새 파일로 또 올라간다.
		if (!chatId) {
			chatId = crypto.randomUUID();
			save();
		}
		(async () => {
			await loadSessions();
			// 디스크에 있으면 디스크가 원본(다른 브라우저에서 이어 쓴 내용) · 없으면 이 브라우저 것을 올린다.
			if (sessions.some((x) => x.id === chatId)) await openSession(chatId, false);
			else if (msgs.length) await logChat();
		})();
		loadStatus();
		loadSchedules();
		scrollDown();
		const t = setInterval(() => document.visibilityState === 'visible' && !busy && status && refreshLoaded(), 15000);
		// [WHY 2026-12-17] 예약이 답을 쓰는 중인 대화를 열어 두었으면 몇 초마다 다시 읽는다(서버가 3초마다 중간 답을 저장한다)
		const ts = setInterval(async () => {
			if (document.visibilityState !== 'visible' || busy || !schedRunning.length) return;
			const watching = !sched && schedRunning.includes(chatId);
			await loadSchedules();
			if (watching) await openSession(chatId, false);
			if (watching && !schedRunning.includes(chatId)) loadSessions();
		}, 4000);
		const tick = setInterval(() => busy && (nowMs = Date.now()), 500);
		return () => {
			clearInterval(t);
			clearInterval(ts);
			clearInterval(tick);
		};
	});

	async function refreshLoaded() {
		try {
			const r = await fetch('/api/llm/status');
			if (r.ok) status = await r.json();
		} catch {
			/* 상태 갱신 실패는 조용히 — 다음 전송이 사유를 띄운다 */
		}
	}

	async function logChat() {
		if (!msgs.length) return;
		try {
			const r = await fetch('/api/llm/chats', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: chatId, model: prefs.model, think: prefs.think, system, msgs, host: prefs.llmHost })
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			logState = 'ok';
			logErr = '';
			loadSessions();
		} catch (e) {
			logState = 'fail';
			logErr = String((e as Error).message ?? e);
		}
	}

	async function openSession(id: string, focus = true) {
		if (busy) return;
		try {
			const r = await fetch(`/api/llm/chats?id=${id}`);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
			chatId = id;
			msgs = Array.isArray(j.msgs) ? j.msgs : [];
			chatSched = j.schedule && typeof j.schedule.id === 'string' ? j.schedule : null;
			sched = null;
			editIdx = null; // 대화가 통째로 바뀌어 고치는 중인 메시지가 없다
			logState = 'ok';
			sessionsErr = '';
			save();
			scrollDown();
			if (focus) inputEl?.focus();
		} catch (e) {
			sessionsErr = errText(e);
		}
	}

	async function removeSession(s: Session) {
		if (busy || !confirm(`이 대화를 지울까요? 맥 디스크의 기록 파일도 지워지고 되돌릴 수 없습니다.\n\n${s.title}`)) return;
		const r = await fetch(`/api/llm/chats?id=${s.id}`, { method: 'DELETE' });
		if (!r.ok) {
			const j = await r.json().catch(() => ({}));
			sessionsErr = j.error ?? `HTTP ${r.status}`;
			return;
		}
		if (s.id === chatId) newChat();
		loadSessions();
	}

	async function scrollDown() {
		await tick();
		listEl?.scrollTo({ top: listEl.scrollHeight });
	}

	async function send() {
		const text = input.trim();
		if ((!text && !att.refs.length) || busy || !prefs.model || att.busy) return;
		const images = att.take();
		input = '';
		msgs.push({ role: 'user', content: text, ...(images.length ? { images } : {}) });
		await ask();
	}

	// [WHY 2026-12-12] «다시 만들기» — 마지막 답을 지우고 직전 user 메시지까지의 대화를 보내기와 같은 길로 다시 요청한다(사용자: Chat 다듬기 2/4).
	//   지운 답은 ask() 가 끝난 뒤 다음 logChat 과 함께 디스크 기록에서도 빠진 모양으로 저장된다(/api/llm/chats 는 msgs 전체를 통째로 받음).
	function regenerate() {
		if (!canRegenerate(msgs, busy)) return;
		msgs = withoutLastReply(msgs);
		void ask();
	}

	// [WHY 2026-12-12] «고치기» — user 메시지를 그 자리에서 고치는 상자로 바꾼다(판정 = #lib/llm-edit · busy 중에는 버튼이 안 뜬다).
	function startEdit(i: number) {
		if (!canEditQuestion(msgs, i, busy)) return;
		editIdx = i;
	}

	function cancelEdit() {
		editIdx = null;
	}

	// 고친 질문 보내기 — 그 메시지 뒤의 대화를 모두 자르고 보내기와 같은 길로 다시 요청한다(자르기·판정 = #lib/llm-edit).
	//   그림 첨부는 그대로 실린다(메시지의 images 는 건드리지 않음) · 디스크 기록도 ask() 뒤 logChat 이 잘린 모양으로 저장한다.
	async function resendEdit(i: number, text: string) {
		if (!canEditQuestion(msgs, i, busy)) return;
		msgs = withEditedQuestion(msgs, i, text);
		cancelEdit();
		await ask();
	}

	// 빈 답을 걸고 지금 화면 설정(작업 호스트 · 모델 · 생각 · 인터넷 · 그림 · 수식 · 한국어 고정)대로 마지막 user 메시지까지 요청한다 — send · regenerate · resendEdit 공용.
	async function ask() {
		msgs.push({ role: 'assistant', content: '', thinking: '' });
		const cur = msgs[msgs.length - 1];
		busy = true;
		ctrl = new AbortController();
		scrollDown();
		const t0 = performance.now();
		let ttft: number | undefined;
		let firstAnswer: number | undefined;
		try {
			const r = await fetch('/api/llm/chat', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					model: prefs.model,
					think: prefs.think,
					web: prefs.webOn,
					paint: prefs.paintOn,
					sched: true, // [WHY 2026-12-17] 예약 제안 도구(schedule_chat) — 화면에서 온 요청에만(사람이 카드를 누른다)
					host: prefs.llmHost,
					session: chatId || undefined,
					messages: [
						...(system ? [{ role: 'system', content: system }] : []),
						...msgs
							.slice(0, -1)
							.filter((m) => !m.error)
							.map(({ role, content, images, gen }) => ({
								role,
								content,
								...(images?.length ? { images } : {}),
								...(gen?.length ? { gen: gen.map(({ name, prompt }) => ({ name, prompt })) } : {})
							}))
					]
				}),
				signal: ctrl.signal
			});
			if (!r.ok || !r.body) {
				const j = await r.json().catch(() => ({}));
				throw new Error(j.error ?? `HTTP ${r.status}`);
			}
			const reader = r.body.getReader();
			const dec = new TextDecoder();
			let buf = '';
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buf += dec.decode(value, { stream: true });
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, nl).trim();
					buf = buf.slice(nl + 1);
					// NDJSON 사건(`/api/llm/chat` 머리 주석): think · text · tool · tool_done · stat · error
					if (!line) continue;
					const ev = JSON.parse(line);
					const now = (performance.now() - t0) / 1000;
					if (ev.t === 'error') throw new Error(ev.v);
					if ((ev.t === 'think' || ev.t === 'text') && ttft === undefined) ttft = now;
					if (ev.t === 'think') cur.thinking = (cur.thinking ?? '') + ev.v;
					else if (ev.t === 'text') {
						if (firstAnswer === undefined) firstAnswer = now;
						cur.content += ev.v;
					} else if (ev.t === 'tool') {
						// 도구 앞에 낸 말(«찾아보겠습니다»)과 뒤의 답이 한 문단으로 붙지 않게
						if (cur.content && !cur.content.endsWith('\n')) cur.content += '\n\n';
						// [WHY 2026-12-09] `(cur.tools ??= []).push()` 는 안 된다 — `??=` 식의 값은 넣은 «원본 배열»이고 $state 프록시가 아니라서
						//   push 가 화면·기록에 안 잡혔다(실측: 도구 줄·그린 그림이 안 보이고 기록 파일에도 빠짐). 넣은 뒤 프록시로 다시 읽어 push 한다.
						if (!cur.tools) cur.tools = [];
						cur.tools.push({ id: ev.id, name: ev.name, args: ev.args });
						if (ev.name === 'generate_image') paintT0 = Date.now();
					} else if (ev.t === 'image') {
						if (!cur.gen) cur.gen = [];
						cur.gen.push(ev.image);
					} else if (ev.t === 'tool_done') {
						const tc = cur.tools?.find((x) => x.id === ev.id);
						if (tc) {
							tc.ok = ev.ok;
							tc.summary = ev.summary;
							if (Array.isArray(ev.shots) && ev.shots.length) tc.shots = ev.shots;
							if (ev.proposal) tc.proposal = ev.proposal;
						}
					} else if (ev.t === 'stat') {
						cur.stat = { tokens: ev.tokens, tps: ev.tps, totalSec: now, loadSec: 0, ttftSec: ttft, firstAnswerSec: firstAnswer };
					}
				}
				scrollDown();
			}
		} catch (e) {
			if ((e as Error).name === 'AbortError') cur.error = '중지됨';
			else cur.error = String((e as Error).message ?? e);
		} finally {
			busy = false;
			ctrl = null;
			save();
			logChat();
			scrollDown();
			refreshLoaded();
			inputEl?.focus();
		}
	}

	function toolLine(tc: ToolStep): string {
		const a = (tc.args && typeof tc.args === 'object' ? tc.args : {}) as Record<string, unknown>;
		if (tc.name === 'web_search') return `🔎 ${String(a.query ?? '')}${a.category === 'news' ? ' · 뉴스' : ''}${a.time_range ? ` · ${a.time_range}` : ''}`;
		if (tc.name === 'fetch_url') return `📄 ${String(a.url ?? '')}`;
		// [WHY 2026-12-17] 유튜브 도구(#lib/server/llm-youtube-tool) — 대본 · 화면(시각을 주면 크게 본 화면)
		if (tc.name === 'youtube_transcript') return `🎬 대본 ${String(a.url ?? '')}`;
		if (tc.name === 'youtube_frames')
			return `🎞 화면 ${String(a.url ?? '')}${Array.isArray(a.times) && a.times.length ? ` · ${a.times.join(' · ')}` : ' · 한눈에 보기'}`;
		if (tc.name === 'schedule_chat') return `⏰ 예약 제안 ${String(a.title ?? '')}`;
		if (tc.name === 'schedule_list') return '⏰ 예약 목록 읽기';
		if (tc.name === 'schedule_change') return `⏰ 예약 ${a.op === 'delete' ? '지우기' : '고치기'} 제안 ${String(a.id ?? '')}`;
		if (tc.name === 'generate_image') {
			const refs = Array.isArray(a.reference_images) && a.reference_images.length ? ` · 그림 ${a.reference_images.join(',')} 편집` : '';
			return `🎨 ${String(a.prompt ?? '').slice(0, 120)}${refs}`;
		}
		return `🔧 ${tc.name}`;
	}

	// [WHY 2026-12-17] 화면 썸네일 → 그림 창(ImageViewer) — 한 답의 화면들을 한 묶음으로 넘겨 ‹ › 로 오간다
	let viewerShots = $state<{ src: string; label: string }[]>([]);
	let viewerIdx = $state(-1);
	function openViewer(shots: { ref: string; label: string }[], k: number) {
		viewerShots = shots.map((x) => ({ src: imgSrc(x.ref), label: x.label }));
		viewerIdx = k;
	}

	function stop() {
		ctrl?.abort();
	}

	function newChat() {
		if (busy) return;
		sched = null;
		chatSched = null;
		msgs = [];
		editIdx = null;
		att.clear();
		chatId = crypto.randomUUID();
		logState = '';
		save();
		inputEl?.focus();
	}
</script>

<svelte:head><title>{hostName('gpu1')} LLM · vibe-ai</title></svelte:head>

<div class="llm">
	<aside class="side">
			<button class="new" onclick={newChat} disabled={busy}>＋ 새 대화</button>
		<!-- [WHY 2026-12-17] 사용자 «Chat 탭에도» — 대화 · 예약 두 탭(Code 사이드바의 작업 · 예약과 같은 모양). -->
		<div class="tabs">
			<button class="tab" class:on={sideTab === 'chats'} onclick={() => (sideTab = 'chats')}>대화</button>
			<button class="tab" class:on={sideTab === 'sched'} onclick={() => ((sideTab = 'sched'), loadSchedules())} title="정해진 때에 새 대화를 만드는 예약">예약 {schedules.length}</button>
		</div>
		{#if sideTab === 'sched'}
			<div class="sessions">
				<button class="new-sched" onclick={() => (newSched = true)} disabled={busy}>＋ 새 예약</button>
				{#if schedErr}<div class="err small">{schedErr}</div>{/if}
				{#each schedules as x (x.id)}
					<div class="sess" class:cur={x.id === curSchedRow} class:dim={!x.enabled}>
						<button class="sess-open" onclick={() => openSched(x.id)} disabled={busy} title={x.prompt.slice(0, 400)}>
							<span class="sess-title">⏰ {x.title}</span>
							<span class="sess-meta">{describeWhen(x.when)}{x.enabled && x.nextAt ? ` · 다음 ${describeNext(x.nextAt)}` : x.enabled ? '' : ' · 꺼짐'}</span>
						</button>
					</div>
				{:else}
					{#if !schedErr}<div class="none">아직 예약이 없습니다 — «＋ 새 예약»으로 «매일 아침 9시에 이 질문» 같은 대화를 걸어 둡니다</div>{/if}
				{/each}
			</div>
		{:else}
		<!-- [WHY 2026-12-12] 대화 검색 칸 — 디바운스는 컴포넌트가, 다듬긴 글자로 아래 목록을 거른다(loadSessions · q). -->
		<div class="search">
			<ChatSearch onsearch={onSearch} />
		</div>
		<div class="sessions">
			{#if sessionsErr}<div class="err small">{sessionsErr}</div>{/if}
			{#each grouped as g (g.label)}
				<div class="group">{g.label}</div>
				{#each g.items as s (s.id)}
					<div class="sess" class:cur={s.id === chatId}>
						<button class="sess-open" onclick={() => openSession(s.id)} disabled={busy} title={s.title}>
							<span class="sess-title">{s.title}</span>
							<span class="sess-meta">{ago(s.updatedAt)} · {s.turns}턴</span>
							{#if s.hits?.length}
								<!-- [WHY 2026-12-12] 검색 결과 미리보기 — 일치한 곳 앞뒤 한 줄(서버 llm-chat-search) · 흐리게. -->
								<span class="sess-hits">{#each s.hits as h (h)}<span class="hit">{h}</span>{/each}</span>
							{/if}
						</button>
						<button class="sess-del" onclick={() => removeSession(s)} disabled={busy} aria-label="대화 삭제" title="삭제">✕</button>
					</div>
				{/each}
			{:else}
				{#if !sessionsErr}<div class="none">아직 대화가 없습니다</div>{/if}
			{/each}
		</div>
		{/if}
		<div class="side-foot">기록 · <code>$VIBE_AI_DATA/llm-chats</code></div>
	</aside>

	{#if sched}
		<AgentScheduleView
			kind="chat"
			id={sched}
			rev={schedRev}
			onopenrun={openFromSched}
			onchanged={loadSchedules}
			onclosed={() => ((sched = null), loadSchedules())}
		/>
	{:else}
	<section class="chat">
		<!-- [WHY 2026-12-09] snippet 은 컴포넌트 태그보다 먼저 두는다 — svelte2tsx 가 생성 순서 그대로 내보내
			«used before its declaration» 로 잡았다(스니펫은 이 컴포넌트 스코프 어디에나 산다). -->
		{#snippet chatStatus()}
			{#if connecting && !status}
				<span class="dot wait"></span> {hostName('gpu1')} 연결 중… (ssh 터널 · 몇 초)
			{:else if statusErr}
				<span class="dot bad"></span> <span class="err">{statusErr}</span>
				<button class="btn sm" onclick={loadStatus}>다시 연결</button>
			{:else if status}
				<span class="dot ok"></span> Basalt
				<span class="sep">·</span>
				{#each status.hosts ?? [] as h (h.host)}
					<span class="sep">·</span>
					<span class:hot={h.loaded} class:err={!h.reachable} title="실행 {h.running} · 대기 {h.queued}"
						>{hostName(h.host)} {!h.reachable ? '닿지 않음' : h.loaded ? `올라감${h.running + h.queued ? ` (${h.running + h.queued})` : ''}` : h.loading ? '올리는 중…' : '대기'}</span
					>
				{:else}
					{#if loadedNow}<span class="hot">메모리에 올라감</span>{:else if status.loading}<span>올리는 중…</span>{:else}<span>대기 · 첫 응답에 로딩 ~20초</span>{/if}
				{/each}
				{#if visionOn}<span class="sep">·</span><span title="📎 · 붙여넣기 · 끌어다 놓기">이미지 입력</span>{/if}
			{/if}
			{#if chatSched}
				<span class="sep">·</span>
				<button class="sched-badge" onclick={() => openSched(chatSched!.id)} disabled={busy} title="예약 «{chatSched.title}» 이(가) 만든 대화 — 누르면 그 예약으로"
					>⏰ {chatSched.title}{schedRunning.includes(chatId) ? ' · 답하는 중' : ''}</button
				>
			{/if}
			{#if logState === 'ok'}<span class="sep">·</span><span title="$VIBE_AI_DATA/llm-chats/{chatId}.json">기록됨</span>
			{:else if logState === 'fail'}<span class="sep">·</span><span class="err" title={logErr}>기록 안 됨</span>{/if}
		{/snippet}
		{#snippet chatControls()}
			<!-- [WHY 2026-12-09] 사용자 «Chat 에도 넣어줘» — Code 와 같은 작업 호스트 상자(공용 prefs.llmHost). 자동 = 서버 배분기, 지정 = 그곳만
				(꺼져 있는데 잡 예산 여유 < 50GB 면 거절). 상태는 15초마다 갱신되는 /api/llm/status 의 hosts. -->
			<select bind:value={prefs.llmHost} onchange={save} disabled={busy} aria-label="작업 호스트" title="Qwen4 를 돌릴 머신 — 다음 전송부터 적용. 자동 = 놀고 있거나 잡 예산 여유가 큰 쪽. 맥 = 느린 예비(hosts/mac-llm · 자동이 고르지 않는다)">
				{#each LLM_HOSTS as h (h.v)}<option value={h.v} disabled={!hostAllowed(h.v, prefs.model, status?.models ?? [])}>{hostOptionLabel(h.v, hostName(h.label), status?.hosts ?? [], status?.macUp)}</option>{/each}
			</select>
			<!-- [WHY 2026-12-18] 사용자 «Qwen4 말고 미스트랄5 나노 선택» — 나노는 gpu2 전용: 고르면 작업 호스트가 gpu1 · 맥이면 자동으로 돌린다. -->
			<select value={prefs.model} onchange={(e) => { const next = e.currentTarget.value; prefs.think = thinkForModel(prefs.think, prefs.model, next); prefs.model = next; prefs.llmHost = hostForModel(prefs.llmHost, prefs.model, status?.models ?? []) as typeof prefs.llmHost; save(); }} disabled={!status || busy} aria-label="모델">
				{#each status?.models ?? [] as m (m.name)}
					<option value={m.name}>{modelOptionLabel(m, hostName, status?.nanoUp ?? null)}</option>
				{/each}
			</select>
			<select bind:value={prefs.think} onchange={save} disabled={busy} aria-label="생각 모드">
				{#each THINKS as t (t.v)}<option value={t.v}>{t.label}</option>{/each}
			</select>
			<label class="chk"><input type="checkbox" bind:checked={prefs.mathOn} onchange={save} /> 수식</label>
			<label class="chk" title="web_search({hostName('gpu1')} SearXNG) · fetch_url · 유튜브 대본 · 화면(youtube_transcript · youtube_frames) 도구를 준다"><input type="checkbox" bind:checked={prefs.webOn} onchange={save} disabled={busy} /> 인터넷</label>
			<label class="chk" title="generate_image 도구({hostName('gpu1')} Qwen-Image-2.1-Turbo · 비상업 라이선스)를 준다 — «그려줘»·«이거 고쳐줘»"><input type="checkbox" bind:checked={prefs.paintOn} onchange={save} disabled={busy} /> 그림</label>
			<label class="chk" title={KOREAN_ONLY}><input type="checkbox" bind:checked={prefs.koreanOnly} onchange={save} disabled={busy} /> 한국어 고정</label>
		{/snippet}
		<TopBar title="🤖 {hostName('gpu1')} LLM" status={chatStatus} controls={chatControls} />

		<div class="list" bind:this={listEl}>
			<div class="col">
				{#if msgs.length === 0}
					<div class="empty">
						<div class="empty-icon">🤖</div>
						<div>{hostName('gpu1')} 의 로컬 모델에게 물어보세요.</div>
						<div class="hint">Enter 전송 · Shift+Enter 줄바꿈</div>
					</div>
				{/if}
				{#each msgs as m, i (i)}
					{#if m.role === 'user'}
						<div class="row user">
							{#if editIdx === i}
								<!-- [WHY 2026-12-12] «고치기» — 그 자리에서 고치는 편집 상자. 보내면 그 메시지 뒤를 모두 자르고 다시 요청한다(resendEdit · 그림 첨부는 그대로). -->
								<EditQuestion text={m.content} images={m.images} {busy} onsend={(t) => resendEdit(i, t)} oncancel={cancelEdit} />
							{:else}
								<div class="bubble">
									{#if m.images?.length}
										<div class="imgs">
											{#each m.images as ref, k (k)}<a href={imgSrc(ref)} target="_blank" rel="noopener"><img src={imgSrc(ref)} alt="첨부 이미지 {k + 1}" /></a>{/each}
										</div>
									{/if}
									{#if m.content}{m.content}{/if}
								</div>
								{#if canEditQuestion(msgs, i, busy)}
									<button type="button" class="edit-q" onclick={() => startEdit(i)} title="이 질문을 고쳐서 다시 보냅니다 — 뒤의 대화는 모두 잘려요">고치기</button>
								{/if}
							{/if}
						</div>
					{:else}
						<article class="row assistant">
							{#if m.thinking}
								<details class="thinking" open={busy && i === msgs.length - 1 && !m.content}>
									<summary>생각 {m.thinking.length.toLocaleString()}자</summary>
									<pre>{m.thinking}</pre>
								</details>
							{/if}
							{#if m.tools?.length}
								<details class="tools" open={busy && i === msgs.length - 1 && !m.content}>
									<summary>도구 {m.tools.length}회 · {toolLine(m.tools[m.tools.length - 1])}</summary>
									<ul>
										{#each m.tools as tc (tc.id)}
											<li class:bad={tc.ok === false}>
												{toolLine(tc)}
												{#if tc.summary !== undefined}<span class="tsum">— {tc.summary}</span>{:else}<span class="tsum">…</span>{/if}
											</li>
										{/each}
									</ul>
								</details>
							{/if}
							{#each (m.tools ?? []).filter((t) => t.proposal) as tc (tc.id)}
								{@const p = normalizeProposal(tc.proposal)}
								{#if p}
									<!-- [WHY 2026-12-17] 모델의 예약 제안 카드 — 만들기(«예약 만들기» · «고쳐서 만들기») · 고치기(«바꾸기») · 지우기(«지우기»). 누르기 전엔 반영 안 됨 -->
									<div class="sched-card" class:done={!!tc.saved} class:del={p.op === 'delete'}>
										<div class="sc-head"><span class="sc-t">{proposalHead(p)}</span></div>
										{#each proposalLines(p) as l (l)}<div class="sc-w">{l}</div>{/each}
										{#if p.op === 'create' || (p.op === 'update' && p.patch.prompt !== undefined)}
											<details class="sc-q">
												<summary>{p.op === 'create' ? '때마다 보낼 질문' : '새 질문'}</summary>
												<pre>{p.op === 'create' ? p.prompt : p.patch.prompt}</pre>
											</details>
										{/if}
										{#if cardErr[tc.id]}<p class="err small">{cardErr[tc.id]}</p>{/if}
										<div class="sc-acts">
											{#if tc.saved}
												<span class="sc-ok">✓ {p.op === 'create' ? '예약됨' : p.op === 'update' ? '바꿈' : '지움'}</span>
												{#if p.op !== 'delete'}<button class="btn sm" onclick={() => openSched(tc.saved!)} disabled={busy}>예약 열기</button>{/if}
											{:else}
												<span class="sc-note"
													>{p.op === 'create' ? '아직 저장 전 — 누르면 지금 헤더 설정(모델 · 인터넷 …)으로 저장됩니다' : '아직 반영 전 — 누르면 이대로 바뀝니다'}</span
												>
												{#if p.op === 'create'}<button class="btn sm" onclick={() => (draftFrom = tc)}>고쳐서 만들기</button>{/if}
												<button class="btn sm go" class:danger={p.op === 'delete'} onclick={() => applyProposal(tc)}
													>{p.op === 'create' ? '예약 만들기' : p.op === 'update' ? '바꾸기' : '지우기'}</button
												>
											{/if}
										</div>
									</div>
								{/if}
							{/each}
							{#if m.tools?.some((t) => t.shots?.length) || (busy && i === msgs.length - 1 && m.tools?.some((t) => t.name === 'youtube_frames' && t.summary === undefined))}
								{@const shots = (m.tools ?? []).flatMap((t) => t.shots ?? [])}
								<!-- [WHY 2026-12-17] 사용자 «화면 도구를 쓰면 어떤 화면인지 나오게 — 먼저 썸네일, 누르면 원본 크기나 브라우저 크기로» -->
								<div class="shots">
									{#each shots as sh, k (sh.ref)}
										<button type="button" class="shot" onclick={() => openViewer(shots, k)} title="{sh.label} — 누르면 크게">
											<img src={imgSrc(sh.ref)} alt={sh.label} loading="lazy" />
											<span>{sh.label}</span>
										</button>
									{/each}
									{#if busy && i === msgs.length - 1 && m.tools?.some((t) => t.name === 'youtube_frames' && t.summary === undefined)}
										<div class="shot wait">화면 뽑는 중…</div>
									{/if}
								</div>
							{/if}
							{#if m.gen?.length || (busy && i === msgs.length - 1 && m.tools?.some((t) => t.name === 'generate_image' && t.summary === undefined))}
								<div class="gens">
									{#each m.gen ?? [] as g (g.name)}
										<figure class:gone={gone[g.name]}>
											<a href="/image/{g.name.replace(/\.(png|webp)$/, '')}" target="_blank" rel="noopener" title="이미지 생성 화면에서 열기"><img src="/api/image/file/{g.name}" alt={g.prompt} loading="lazy" onerror={() => (gone[g.name] = true)} /></a>
											<figcaption>
												{#if g.gen_ms}<b>생성 {(g.gen_ms / 1000).toFixed(1)}초</b>{#if g.load_ms && g.load_ms > 1000} (+모델 로딩 {Math.round(g.load_ms / 1000)}초){/if} · {/if}{#if g.width}{g.width}×{g.height} · {/if}{#if g.seed !== undefined}시드 {g.seed} · {/if}<a href="/api/image/file/{g.name}" download={g.name}>내려받기</a>
											</figcaption>
										</figure>
									{/each}
									{#if busy && i === msgs.length - 1 && m.tools?.some((t) => t.name === 'generate_image' && t.summary === undefined)}
										<div class="painting">🎨 그리는 중… {paintSec()}초 <small>(모델이 내려가 있으면 첫 장은 로딩 ~3분)</small></div>
									{/if}
								</div>
							{/if}
							{#if m.content}
								<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions — 코드 블록 «복사» 버튼 클릭을 위임으로 받는 자리(버튼 자체는 키보드로 눌린다) -->
								<div class="md" onclick={handleCodeCopy}>{@html renderLlm(m.content, prefs.mathOn)}</div>
								<!-- [WHY 2026-12-12] «답 복사» — 답이 다 나온 뒤에만(지금 답하는 중에는 감춘다). -->
								{#if !(busy && i === msgs.length - 1)}<AnswerCopy text={m.content} />{/if}
							{:else if busy && i === msgs.length - 1 && !m.error}
								<div class="typing"><span></span><span></span><span></span> {m.thinking ? '생각 중' : '응답 대기 중'}</div>
							{/if}
							{#if m.error}<div class="err">⚠ {m.error}</div>{/if}
							{#if m.stat}
								<div class="stat">
									{#if m.stat.ttftSec !== undefined}<span title="보낸 순간부터 모델의 첫 토큰(생각 포함)까지 · 브라우저 측정">첫 토큰 {sec(m.stat.ttftSec)}</span>{/if}
									{#if m.stat.firstAnswerSec !== undefined && m.thinking}<span title="보낸 순간부터 답 본문 첫 글자까지">첫 답변 {sec(m.stat.firstAnswerSec)}</span>{/if}
									<span>{m.stat.tokens.toLocaleString()} tok</span>
									<span>{m.stat.tps.toFixed(1)} tok/s</span>
									<span>전체 {sec(m.stat.totalSec)}</span>
									{#if m.stat.loadSec > 1}<span>모델 로딩 {sec(m.stat.loadSec)}</span>{/if}
								</div>
							{/if}
							<!-- [WHY 2026-12-12] «다시 만들기» — 마지막 답 아래에만, 일하는 중(busy)에는 감춘다(판정 = #lib/llm-regen). -->
							{#if canRegenerate(msgs, busy) && i === msgs.length - 1}
								<RegenButton onregen={regenerate} />
							{/if}
						</article>
					{/if}
				{/each}
			</div>
		</div>

		<!-- [WHY 2026-12-12] 메시지 입력창 — 둥근 카드 한 장(ChatComposer · Open WebUI 모양). 보내기/중지 판단과 글칸 요소(포커스용)만 여기서 넘긴다. -->
		<ChatComposer
			{att}
			bind:input
			bind:inputEl
			busy={busy}
			connected={!!status}
			visionOn={visionOn}
			sendDisabled={!status || !prefs.model || att.busy || (!input.trim() && !att.refs.length)}
			onsend={send}
			onstop={stop}
		/>
	</section>
	{/if}
</div>

{#if draftFrom?.proposal && normalizeProposal(draftFrom.proposal)?.op === 'create'}
	{@const tc = draftFrom}
	<AgentScheduleDialog
		kind="chat"
		schedule={null}
		draft={normalizeProposal(tc.proposal) as Extract<SchedProposal, { op: 'create' }>}
		onclose={() => (draftFrom = null)}
		onchanged={loadSchedules}
		onopenrun={openFromSched}
		onsaved={(x) => markSaved(tc, x.id)}
	/>
{/if}

{#if newSched}
	<AgentScheduleDialog
		kind="chat"
		schedule={null}
		onclose={() => (newSched = false)}
		onchanged={loadSchedules}
		onopenrun={openFromSched}
		onsaved={(x) => openSched(x.id)}
	/>
{/if}

<ImageViewer shots={viewerShots} bind:index={viewerIdx} />

<style>
	.llm {
		display: flex;
		height: 100%;
		min-height: 0;
		--accent: #2563eb;
		--soft: color-mix(in srgb, var(--text-primary) 6%, transparent);
	}

	/* ── 세션 사이드바 ── */
	.side {
		width: 264px;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		border-right: 1px solid var(--border-color);
		background: var(--bg-primary);
		min-height: 0;
	}
	.new {
		margin: 12px;
		padding: 9px 12px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		text-align: left;
	}
	.new:hover:not(:disabled) {
		border-color: var(--accent);
	}
	/* [WHY 2026-12-17] 대화 · 예약 탭(Code 사이드바와 같은 모양) */
	.tabs {
		display: flex;
		gap: 4px;
		padding: 0 12px 8px;
	}
	.tab {
		flex: 1;
		padding: 5px 0;
		border: 1px solid var(--border-color);
		border-radius: 6px;
		background: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.8rem;
		cursor: pointer;
	}
	.tab.on {
		background: var(--soft);
		color: var(--text-primary);
		font-weight: 600;
	}
	.new-sched {
		width: 100%;
		margin: 2px 0 6px;
		padding: 7px 10px;
		border: 1px dashed var(--border-color);
		border-radius: 8px;
		background: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.82rem;
		text-align: left;
		cursor: pointer;
	}
	.new-sched:hover:not(:disabled) {
		border-color: var(--accent);
		color: var(--text-primary);
	}
	.sess.dim {
		opacity: 0.55;
	}
	/* [WHY 2026-12-17] 모델의 예약 제안 카드 */
	.sched-card {
		margin: 8px 0 12px;
		padding: 12px 14px;
		border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border-color));
		border-radius: 10px;
		background: color-mix(in srgb, var(--accent) 5%, transparent);
	}
	.sched-card.del:not(.done) {
		border-color: color-mix(in srgb, #dc2626 45%, var(--border-color));
		background: color-mix(in srgb, #dc2626 5%, transparent);
	}
	.btn.go.danger {
		background: #dc2626;
		border-color: #dc2626;
	}
	.sched-card.done {
		border-color: var(--border-color);
		background: var(--soft);
	}
	.sc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 12px;
	}
	.sc-t {
		font-weight: 600;
	}
	.sc-w {
		font-size: 0.82rem;
		color: var(--text-secondary);
	}
	.sc-q {
		margin-top: 6px;
		font-size: 0.82rem;
	}
	.sc-q summary {
		cursor: pointer;
		color: var(--text-secondary);
	}
	.sc-q pre {
		white-space: pre-wrap;
		margin: 6px 0 0;
		font: inherit;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--bg-secondary);
	}
	.sc-acts {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 10px;
	}
	.sc-note {
		flex: 1;
		font-size: 0.75rem;
		color: var(--text-secondary);
	}
	.sc-ok {
		flex: 1;
		font-size: 0.85rem;
		color: #16a34a;
		font-weight: 600;
	}
	.btn.go {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.sched-badge {
		border: 1px solid var(--border-color);
		border-radius: 999px;
		background: none;
		color: var(--text-primary);
		font: inherit;
		font-size: 0.75rem;
		padding: 1px 8px;
		cursor: pointer;
	}
	.sched-badge:hover:not(:disabled) {
		border-color: var(--accent);
	}
	/* [WHY 2026-12-12] 대화 검색 칸 — 세션 목록 위(칸 안의 디바운스는 ChatSearch 컴포넌트). */
	.search {
		padding: 0 12px 8px;
	}
	.sessions {
		flex: 1;
		overflow-y: auto;
		padding: 0 8px 8px;
	}
	.group {
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--text-secondary);
		padding: 12px 8px 4px;
		letter-spacing: 0.02em;
	}
	.sess {
		display: flex;
		align-items: stretch;
		border-radius: 8px;
		margin-bottom: 2px;
	}
	.sess:hover {
		background: var(--soft);
	}
	.sess.cur {
		background: color-mix(in srgb, var(--accent) 14%, transparent);
	}
	.sess-open {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 7px 4px 7px 10px;
		border: 0;
		background: none;
		color: var(--text-primary);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.sess-title {
		font-size: 0.85rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.sess-meta {
		font-size: 0.72rem;
		color: var(--text-secondary);
	}
	/* [WHY 2026-12-12] 검색 결과 미리보기 — 일치한 곳 앞뒤 한 줄(서버 llm-chat-search) · 흐리게, 미리보기마다 두 줄로 자른다. */
	.sess-hits {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.sess-hits .hit {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		white-space: pre-line;
		font-size: 0.7rem;
		line-height: 1.35;
		color: var(--text-secondary);
		opacity: 0.75;
	}
	.sess-del {
		border: 0;
		background: none;
		color: var(--text-secondary);
		padding: 0 10px;
		cursor: pointer;
		opacity: 0;
		font-size: 0.75rem;
	}
	.sess:hover .sess-del,
	.sess.cur .sess-del {
		opacity: 0.7;
	}
	.sess-del:hover {
		opacity: 1;
		color: #dc2626;
	}
	.none {
		padding: 16px 8px;
		color: var(--text-secondary);
		font-size: 0.85rem;
	}
	.side-foot {
		padding: 10px 14px;
		border-top: 1px solid var(--border-color);
		font-size: 0.7rem;
		color: var(--text-secondary);
		word-break: break-all;
	}

	/* ── 대화 칼럼 ── */
	.chat {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}
	.col {
		width: 100%;
		max-width: 860px;
		margin: 0 auto;
	}
	/* [WHY 2026-12-09] 헤더 형태는 TopBar 컴포넌트가 맡는다 — 여기엔 상태 줄 안의 점·구분자만 남긴다. */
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
	.hot {
		color: #16a34a;
	}
	.sep {
		opacity: 0.5;
	}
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
	}

	.list {
		flex: 1;
		overflow-y: auto;
		padding: 24px 24px 8px;
	}
	.list .col {
		display: flex;
		flex-direction: column;
		gap: 22px;
	}
	.empty {
		margin-top: 18vh;
		text-align: center;
		color: var(--text-secondary);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.empty-icon {
		font-size: 2.2rem;
	}
	.hint {
		font-size: 0.8rem;
		opacity: 0.8;
	}
	.row.user {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
	}
	/* [WHY 2026-12-12] «고치기» — 말풍선 아래 작은 버튼. 일하는 중(busy)에는 안 뜨고(판정 = #lib/llm-edit), 편집 중에는 말풍선 대신 편집 상자가 선다. */
	.edit-q {
		margin-top: 4px;
		padding: 2px 10px;
		border: 1px solid transparent;
		border-radius: 7px;
		background: none;
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.72rem;
		cursor: pointer;
	}
	.edit-q:hover {
		border-color: var(--border-color);
		background: var(--soft);
		color: var(--text-primary);
	}
	.bubble {
		max-width: 78%;
		background: var(--accent);
		color: #fff;
		padding: 9px 14px;
		border-radius: 16px 16px 4px 16px;
		white-space: pre-wrap;
		word-break: break-word;
		line-height: 1.55;
	}
	.row.assistant {
		min-width: 0;
	}

	/* ── 답변 본문(마크다운) ── 전역 `* { margin:0; padding:0 }` 를 여기서 되살린다 */
	.md {
		font-size: 0.95rem;
		line-height: 1.7;
		word-break: break-word;
		overflow-wrap: anywhere;
	}
	.md :global(> *:first-child) {
		margin-top: 0;
	}
	.md :global(h1),
	.md :global(h2),
	.md :global(h3),
	.md :global(h4) {
		line-height: 1.35;
		margin: 1.4em 0 0.5em;
		font-weight: 700;
	}
	.md :global(h1) {
		font-size: 1.35rem;
	}
	.md :global(h2) {
		font-size: 1.15rem;
		padding-bottom: 0.3em;
		border-bottom: 1px solid var(--border-color);
	}
	.md :global(h3) {
		font-size: 1.02rem;
	}
	.md :global(h4) {
		font-size: 0.95rem;
	}
	.md :global(p) {
		margin: 0.55em 0;
	}
	.md :global(ul),
	.md :global(ol) {
		margin: 0.5em 0;
		padding-left: 1.6em;
	}
	.md :global(li) {
		margin: 0.25em 0;
	}
	.md :global(li > ul),
	.md :global(li > ol) {
		margin: 0.2em 0;
	}
	.md :global(hr) {
		border: 0;
		border-top: 1px solid var(--border-color);
		margin: 1.4em 0;
	}
	.md :global(blockquote) {
		margin: 0.7em 0;
		padding: 0.2em 1em;
		border-left: 3px solid var(--border-color);
		color: var(--text-secondary);
	}
	.md :global(code) {
		font-family: var(--font-mono);
		font-size: 0.86em;
		background: var(--soft);
		padding: 0.1em 0.35em;
		border-radius: 4px;
	}
	.md :global(pre) {
		margin: 0.7em 0;
		background: var(--bg-secondary);
		border: 1px solid var(--border-color);
		padding: 12px 14px;
		border-radius: 8px;
		overflow-x: auto;
		line-height: 1.5;
	}
	.md :global(pre code) {
		background: none;
		padding: 0;
	}
	/* [WHY 2026-12-12] 코드 블록 띠(언어 이름 · «복사» 버튼) — renderLlm 이 그려 넣고(`#lib/code-copy`), 클릭은 .md 에서 위임으로 받는다.
		띠는 pre 위에 딱 붙인다: 띠 아래쪽 테두리를 지우고 pre 의 위쪽 테두리가 경계선 역할을 하게 한다. */
	.md :global(.llm-code) {
		margin: 0.7em 0;
	}
	.md :global(.llm-code-bar) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 2px 6px 2px 12px;
		background: var(--bg-secondary);
		border: 1px solid var(--border-color);
		border-bottom: 0;
		border-radius: 8px 8px 0 0;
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
		background: var(--soft);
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
		border-radius: 0 0 8px 8px;
	}
	.md :global(table) {
		border-collapse: collapse;
		margin: 0.8em 0;
		display: block;
		overflow-x: auto;
		max-width: 100%;
		font-size: 0.9em;
	}
	.md :global(th),
	.md :global(td) {
		border: 1px solid var(--border-color);
		padding: 6px 10px;
		text-align: left;
		vertical-align: top;
	}
	.md :global(th) {
		background: var(--soft);
		font-weight: 600;
	}
	.md :global(a) {
		color: var(--accent);
	}
	.md :global(.katex-display) {
		margin: 0.8em 0;
		overflow-x: auto;
		overflow-y: hidden;
		padding: 4px 0;
	}

	.thinking {
		font-size: 0.8rem;
		color: var(--text-secondary);
		margin-bottom: 10px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		padding: 6px 10px;
		background: var(--bg-primary);
	}
	.thinking summary {
		cursor: pointer;
		user-select: none;
	}
	.thinking pre {
		white-space: pre-wrap;
		max-height: 260px;
		overflow-y: auto;
		margin: 8px 0 2px;
		font: inherit;
		line-height: 1.55;
	}
	.typing {
		display: flex;
		align-items: center;
		gap: 4px;
		color: var(--text-secondary);
		font-size: 0.85rem;
	}
	.typing span {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: currentColor;
		animation: blink 1.2s infinite;
	}
	.typing span:nth-child(2) {
		animation-delay: 0.2s;
	}
	.typing span:nth-child(3) {
		animation-delay: 0.4s;
		margin-right: 4px;
	}
	@keyframes blink {
		0%,
		80%,
		100% {
			opacity: 0.2;
		}
		40% {
			opacity: 1;
		}
	}
	.stat {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin-top: 10px;
		font-size: 0.74rem;
		color: var(--text-secondary);
		font-variant-numeric: tabular-nums;
	}
	.err {
		color: #dc2626;
		font-size: 0.85rem;
	}
	.err.small {
		font-size: 0.75rem;
		padding: 8px;
	}

	/* [WHY 2026-12-12] 입력창 스타일은 ChatComposer 컴포넌트로 떼었다(둥근 카드 한 장 · Open WebUI 모양). */
	/* 보낸 메시지 안의 이미지 */
	.bubble .imgs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 2px 0 6px;
	}
	.bubble .imgs:last-child {
		margin-bottom: 2px;
	}
	.bubble .imgs img {
		display: block;
		max-height: 220px;
		max-width: 100%;
		border-radius: 10px;
	}
	.btn {
		padding: 8px 14px;
		border-radius: 9px;
		border: 1px solid var(--border-color);
		background: var(--bg-secondary);
		color: var(--text-primary);
		cursor: pointer;
		font: inherit;
		font-size: 0.85rem;
		font-weight: 600;
		white-space: nowrap;
	}
	.btn.sm {
		padding: 3px 9px;
		font-size: 0.75rem;
	}
	.btn:disabled {
		opacity: 0.45;
		cursor: default;
	}

	@media (max-width: 860px) {
		.side {
			display: none;
		}
		.list {
			padding-left: 14px;
			padding-right: 14px;
		}
	}
	.tools {
		margin: 0 0 8px;
		font-size: 0.8rem;
		color: var(--text-secondary);
	}
	.tools summary {
		cursor: pointer;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tools ul {
		list-style: none;
		margin: 4px 0 0;
		padding: 0 0 0 12px;
		border-left: 2px solid var(--border-color);
	}
	.tools li {
		padding: 2px 0;
		word-break: break-all;
	}
	.tools li.bad {
		color: #dc2626;
	}
	.tsum {
		opacity: 0.75;
		margin-left: 4px;
	}
	.shots {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 0 0 10px;
	}
	.shot {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		padding: 4px;
		border: 1px solid var(--border-color);
		border-radius: 8px;
		background: var(--bg-secondary);
		color: var(--text-secondary);
		font: inherit;
		font-size: 0.72rem;
		cursor: zoom-in;
	}
	.shot img {
		display: block;
		height: 96px;
		max-width: 240px;
		object-fit: contain;
		border-radius: 4px;
		background: #111;
	}
	.shot:hover {
		border-color: var(--accent);
	}
	.shot.wait {
		justify-content: center;
		height: 96px;
		padding: 4px 12px;
		cursor: default;
	}
	.gens {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin: 0 0 10px;
	}
	.gens figure {
		margin: 0;
		max-width: min(100%, 512px);
	}
	.gens img {
		display: block;
		max-width: 100%;
		max-height: 512px;
		border-radius: 8px;
		border: 1px solid var(--border-color);
	}
	/* 이미지 생성 탭에서 지운 그림 — 깨진 그림 대신 자리 표시 */
	.gens figure.gone img,
	.gens figure.gone figcaption {
		display: none;
	}
	.gens figure.gone::before {
		content: '🗑 삭제된 그림';
		display: block;
		padding: 18px 24px;
		border: 1px dashed var(--border-color);
		border-radius: 8px;
		color: var(--text-secondary);
		font-size: 0.8rem;
	}
	.gens figcaption {
		font-size: 0.75rem;
		color: var(--text-secondary);
		margin-top: 4px;
	}
	.painting {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 320px;
		height: 200px;
		justify-content: center;
		flex-direction: column;
		border: 1px dashed var(--border-color);
		border-radius: 8px;
		color: var(--text-secondary);
		font-size: 0.85rem;
	}
</style>
