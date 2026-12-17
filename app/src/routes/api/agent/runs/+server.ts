// [WHY 2026-12-06] 로컬 에이전트 실행 목록·새 실행/이어서 지시 — `#lib/server/local-agent` 설명 참조(dev 전용).
import { json } from '@sveltejs/kit';
import { hostChoice, type LlmHostChoice } from '#lib/server/llm-backend.ts';
import type { RequestHandler } from './$types';
import { AgentUnavailable, listArchivedRuns, listRuns, noteTalked, reqTarget, startRun } from '#lib/server/local-agent.ts';
import { TARGET_COOKIE } from '#lib/server/agentd.ts';
import { UPLOAD_REF_RE } from '#lib/server/llm-uploads.ts';

const fail = (e: unknown) => json({ error: String((e as Error).message ?? e) }, { status: e instanceof AgentUnavailable ? 503 : 400 });

// [WHY 2026-12-12] 한 데몬이 여러 대상을 맡는다 — 목록·새 실행의 대상 = 화면의 대상 고름(쿠키). 이어서 지시(runId)는 그 실행의 대상.
export const GET: RequestHandler = ({ url, cookies }) => {
	try {
		const t = reqTarget(cookies.get(TARGET_COOKIE));
		// [WHY 2026-12-10] ?archived=1 = 보관된 실행 목록(runs/archive/*.json · 최근 것 먼저 · 상한 200) — 사이드바 «보관됨» 탭.
		return json({ runs: url.searchParams.get('archived') === '1' ? listArchivedRuns(t) : listRuns(t) });
	} catch (e) {
		return fail(e);
	}
};

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const b = (await request.json().catch(() => ({}))) as {
		prompt?: unknown;
		images?: unknown;
		runId?: unknown;
		model?: unknown;
		think?: unknown;
		compact?: unknown;
		web?: unknown;
		korean?: unknown;
		host?: unknown;
		auto?: unknown;
	};
	// [WHY 2026-12-09] 그림 첨부(Code 탭 붙여넣기) — `upload:<name>` 또는 data URL, 8장까지. 그림만 보내도 된다.
	const images = b.images ?? [];
	if (!Array.isArray(images) || images.length > 8 || !images.every((x) => typeof x === 'string' && (UPLOAD_REF_RE.test(x) || /^data:image\/(jpeg|png|webp);base64,/.test(x))))
		return json({ error: '첨부 그림 값이 잘못됐다(8장까지)' }, { status: 400 });
	if (typeof b.prompt !== 'string' || (!b.prompt.trim() && !images.length)) return json({ error: '지시(prompt)가 비었다' }, { status: 400 });
	if (b.runId !== undefined && (typeof b.runId !== 'string' || !/^[\w-]+$/.test(b.runId)))
		return json({ error: 'runId 값이 잘못됐다' }, { status: 400 });
	// [WHY 2026-12-09] Code 헤더의 모델·생각·인터넷·한국어 고정(사용자 «Chat 헤더처럼 동일하게») — bin/qwen-local 환경변수로 넘긴다.
	//   없으면 예전대로(모델 qwen4-35b-a3b · 생각 4096 · 웹 거부 · 한국어 머리말)라 옛 호출자와 행동이 같다.
	if (b.model !== undefined && (typeof b.model !== 'string' || !/^[A-Za-z0-9_.:\-/]+$/.test(b.model)))
		return json({ error: 'model 값이 잘못됐다' }, { status: 400 });
	if (b.think !== undefined && (typeof b.think !== 'string' || !['false', 'low', 'medium', 'high'].includes(b.think)))
		return json({ error: 'think 값이 잘못됐다' }, { status: 400 });
	if (b.compact !== undefined && (typeof b.compact !== 'number' || !Number.isInteger(b.compact) || b.compact < 32768 || b.compact > 1048576))
		return json({ error: 'compact 값이 잘못됐다(32768~1048576)' }, { status: 400 });
	if (b.web !== undefined && typeof b.web !== 'boolean') return json({ error: 'web 값이 잘못됐다' }, { status: 400 });
	if (b.korean !== undefined && typeof b.korean !== 'boolean') return json({ error: 'korean 값이 잘못됐다' }, { status: 400 });
	// [WHY 2026-12-09] 작업 호스트(사용자 «gpu2·gpu1 선택 + 자동») — 없으면 자동. [WHY 2026-12-10] 'mac' = 맥 예비(hosts/mac-llm · 자동은 고르지 않는다).
	if (b.host !== undefined && !(b.host = hostChoice(b.host))) return json({ error: 'host 값이 잘못됐다(auto | gpu1 | gpu2 | mac)' }, { status: 400 });
	// [WHY 2026-12-10] 연속 실행 — { max } 면 이 실행이 사이클 1 이 되고 턴마다 «새 실행»으로 이어 간다(최대 max 사이클).
	//   «이어서 지시»(runId)와 함께 쓸 수 없다 — 새 실행 시작에만 의의가 있다.
	let autoMax: number | undefined;
	if (b.auto !== undefined) {
		if (b.runId !== undefined || typeof b.auto !== 'object' || b.auto === null)
			return json({ error: '연속 실행은 새 실행 시작에만 쓸 수 있다(auto: { max })' }, { status: 400 });
		const m = (b.auto as { max?: unknown }).max;
		// [WHY 2026-12-12] 사용자 «사이클 제한없이 무한모드» — max 0 = 무한(멈춤 버튼 · 같은 계보 · 연속 헛돎 3번이 멈춘다)
		if (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 50)
			return json({ error: 'auto 값이 잘못됐다({ max }: 1~50 정수 · 0 = 무한)' }, { status: 400 });
		autoMax = m;
	}
	try {
		const id = await startRun({
			prompt: b.prompt.trim(),
			images: images as string[],
			runId: b.runId as string | undefined,
			...(b.runId === undefined ? { target: reqTarget(cookies.get(TARGET_COOKIE)) } : {}),
			origin: url.origin,
			model: b.model as string | undefined,
			think: b.think as string | undefined,
			compact: b.compact as number | undefined,
			web: b.web as boolean | undefined,
			korean: b.korean as boolean | undefined,
			host: b.host as LlmHostChoice | undefined,
			...(autoMax !== undefined ? { autoMax } : {})
		});
		// [WHY 2026-12-17] 예약이 띄운 실행에 사람이 이어서 지시했다 — 작업 탭에 올린다(대기열에 쌓인 지시도 같다)
		if (b.runId !== undefined) noteTalked(id);
		return json({ id });
	} catch (e) {
		return fail(e);
	}
};
