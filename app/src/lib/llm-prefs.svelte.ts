// [WHY 2026-12-09] Chat(/llm) · Code(/agent) 공용 설정 — 사용자 «코드 헤더도 Chat 헤더처럼 동일하게 모델 선택과 생각 수준 선택,
//   그리고 수식, 인터넷, 그림, 한국어 고정 체크박스가 나와야 돼». 값은 같은 localStorage(`llm-backend:v1`)에 산다 — 한 탭에서 고치면
//   다른 탭으로 갈 때 그대로 반영된다. msgs/chatId 는 Chat 전용이라 savePrefs 의 extra 로 같이 쓴다.
//   Code 탭은 이 값을 지시 본문과 함께 서버로 보낸다 — bin/llm-local 은 환경변수(QWEN_LOCAL_MODEL/THINK/WEB/KOREAN)로 받는다.
export const STORE = 'llm-backend:v1';
/** 생각 기본값을 바꾼 판 — 저장분의 thinkRev 가 이 값과 다르면 저장된 think 를 무시하고 새 기본(high)을 쓴다. */
export const THINK_REV = 2;
/** [WHY 2026-12-19] 사용자 «나노를 디폴트 모델로 만들어줘» — 기본 모델을 바꾼 판. 저장분의 modelRev 가 이 값과 다르면 저장된 모델(예전 기본
 *  Qwen4)을 한 번만 무시하고 새 기본(나노 · 목록에 없으면 첫 모델 — llm-hosts settleModel)을 쓴다. 그 뒤 사람이 고른 값은 그대로. */
export const MODEL_REV = 1;
export const THINKS = [
	{ v: 'false', label: '생각 끔 · 빠름' },
	{ v: 'low', label: '생각 low · 나노 기본' },
	{ v: 'medium', label: '생각 medium' },
	{ v: 'high', label: '생각 high · Qwen 기본' }
];
// [WHY 2026-12-10] 사용자 «헤더에 컨텍스트 자동압축 UI · 128k~1M». Claude Code 가 대화를 요약해 줄이는 기준(토큰) —
//   모델 한도(Basalt 1M)는 그대로 두고 «언제 압축하나»만 고른다. 서버 → bin/llm-local QWEN_LOCAL_COMPACT → CLAUDE_CODE_AUTO_COMPACT_WINDOW.
export const COMPACTS = [
	{ v: 131072, label: '압축 128K' },
	{ v: 262144, label: '압축 256K' },
	{ v: 524288, label: '압축 512K' },
	{ v: 1048576, label: '압축 1M' }
];
// [WHY 2026-12-17] 서버(Chat 예약 · #lib/server/llm-schedule)도 같은 글을 쓴다 — 순수 모듈로 옮기고 여기서 다시 내보낸다.
export { KOREAN_ONLY } from './llm-korean';

// [WHY 2026-12-10] 작업 호스트 선택지 + 상자 글자 = 순수 모듈(#lib/llm-hosts · vitest llm-hosts.test.ts) — 여기서 다시 내보낸다
//   (Chat · Code import 는 그대로). 맥 예비('맥 · 느린 예비 · 64K')는 «올라감»/«내려감» — hostOptionLabel 의 mac 분기.
import { LLM_HOSTS, NANO_MODEL, QWEN_MODEL, defaultThink, thinkForModel } from './llm-hosts';
import type { LlmHostPref } from './llm-hosts';
import type { SchedPrefs } from './agent-schedule';
export { LLM_HOSTS, hostOptionLabel, hostAllowed, hostForModel, modelOptionLabel, thinkForModel, settleModel } from './llm-hosts';
export type { LlmHostPref, LlmHostState, LlmModelInfo } from './llm-hosts';

// [WHY 2026-12-20] 사용자 «코드는 Qwen을 기본모델로» — 모델 · 생각은 화면마다 따로 산다: Chat = `model`/`think`(기본 나노 · low),
//   Code = `codeModel`/`codeThink`(기본 Qwen4 · high). 나머지(호스트 · 체크박스 · 압축)는 예전처럼 두 화면이 같이 쓴다.
export type PrefPage = 'chat' | 'code';
let page: PrefPage = 'chat';
/** 화면의 기본 모델 — 목록을 받은 뒤 settleModel(prefs, models, pageModel()) 로 넘긴다. */
export function pageModel(p: PrefPage = page): string {
	return p === 'code' ? QWEN_MODEL : NANO_MODEL;
}

export const prefs = $state({
	llmHost: 'auto' as LlmHostPref,
	model: '', // 비면 목록을 받은 뒤 settleModel 이 나노(기본)로
	// [WHY 2026-12-15] 사용자 «Qwen 은 앞으로 high 를 기본으로». 실측(gpu1 · 어려운 수학 18문제 × 3회): medium 45/54 → high 52/54,
	//   high · xhigh · max 는 못 가름(52 · 52 · 53) · 코딩 12문제 × 3회는 단계를 올릴수록 오히려 나빠짐(max 27/36) ⇒ high 가 천장 직전.
	// [WHY 2026-12-19] 기본 모델이 나노라 기본 생각도 나노의 기본(low · defaultThink). Qwen 으로 바꾸면 thinkForModel 이 high 로.
	think: 'low',
	mathOn: true,
	koreanOnly: true,
	webOn: true,
	paintOn: true,
	compact: 1048576
});

/** 저장분 적용 — 없는 키·깨진 값은 기본값 유지(호출처는 onMount 에서). */
export function loadPrefs(p: PrefPage = 'chat') {
	page = p;
	// 두 화면이 같은 prefs 를 쓰므로 화면을 옮길 때마다 그 화면의 모델 · 생각(없으면 그 화면의 기본)으로 다시 맞춘다.
	prefs.model = '';
	prefs.think = defaultThink(pageModel(p));
	try {
		const s = JSON.parse(localStorage.getItem(STORE) ?? 'null');
		if (!s) return;
		if (p === 'code') {
			if (typeof s.codeModel === 'string') prefs.model = s.codeModel;
			if (THINKS.some((t) => t.v === s.codeThink)) prefs.think = s.codeThink;
		} else {
			const modelKept = s.modelRev === MODEL_REV;
			if (modelKept && typeof s.model === 'string') prefs.model = s.model;
			// [WHY 2026-12-15] 기본값을 high 로 올린 날 한 번만 저장분 think 를 무시한다 — 예전 기본(false)이 저장돼 있어 새 기본이 안 먹었다.
			//   thinkRev 가 THINK_REV 인 저장분(=그 뒤 사용자가 고른 값)은 그대로 쓴다.
			if (s.thinkRev === THINK_REV && THINKS.some((t) => t.v === s.think)) prefs.think = s.think;
			// 모델을 새 기본(나노)으로 돌리는 한 번 — 저장된 생각이 저장된 모델의 기본값 그대로면 나노의 기본으로 따라 바꾼다.
			if (!modelKept && typeof s.model === 'string' && s.model) prefs.think = thinkForModel(prefs.think, s.model, NANO_MODEL);
		}
		if (typeof s.mathOn === 'boolean') prefs.mathOn = s.mathOn;
		if (typeof s.koreanOnly === 'boolean') prefs.koreanOnly = s.koreanOnly;
		if (typeof s.webOn === 'boolean') prefs.webOn = s.webOn;
		if (typeof s.paintOn === 'boolean') prefs.paintOn = s.paintOn;
		if (LLM_HOSTS.some((h) => h.v === s.llmHost)) prefs.llmHost = s.llmHost;
		if (COMPACTS.some((c) => c.v === s.compact)) prefs.compact = s.compact;
	} catch {
		/* 깨진 저장분은 버린다 */
	}
}

/** [WHY 2026-12-17] 예약의 실행 설정 = 지금 헤더 값(만들기 창 «헤더 설정으로» · Chat 예약 카드 «예약 만들기»). Chat = 그림 · Code = 압축. */
export function headerSchedPrefs(chat: boolean): SchedPrefs {
	return chat
		? { model: prefs.model || undefined, think: prefs.think, web: prefs.webOn, paint: prefs.paintOn, korean: prefs.koreanOnly, host: prefs.llmHost }
		: { model: prefs.model || undefined, think: prefs.think, compact: prefs.compact, web: prefs.webOn, korean: prefs.koreanOnly, host: prefs.llmHost };
}

/** 현재 설정을 저장소에 쓴다 — extra(msgs·chatId 같은 페이지 몫)를 함께 병합한다. 저장 실패는 대화를 막지 않는다. */
export function savePrefs(extra?: Record<string, unknown>) {
	try {
		const s = JSON.parse(localStorage.getItem(STORE) ?? 'null') ?? {};
		const mt = page === 'code' ? { codeModel: prefs.model, codeThink: prefs.think } : { model: prefs.model, modelRev: MODEL_REV, think: prefs.think, thinkRev: THINK_REV };
		Object.assign(s, mt, { mathOn: prefs.mathOn, koreanOnly: prefs.koreanOnly, webOn: prefs.webOn, paintOn: prefs.paintOn, llmHost: prefs.llmHost, compact: prefs.compact }, extra);
		localStorage.setItem(STORE, JSON.stringify(s));
	} catch {
		/* 저장 실패는 조용히 */
	}
}