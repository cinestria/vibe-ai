// [WHY 2026-12-09] gpu1 에 올라간 AI 모델(Basalt Qwen4 · ollama 검사 모델 · 그림 모델)을 보고 켜고 끈다 — 사용자 «메모리가 부족해
//   H3 를 못 올리는데 다른 모델을 내릴 수도 없네». 조작은 gpu1 그림 서버(`hosts/image/qwen-image-server.py` /models/*)가 같은 박스의
//   localhost 로 한다 — 스튜디오는 이미 그 서버에 닿는 길(터널 · 웹 = Access)만 쓴다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LlmUnavailable, imageBase, svcFetch } from '#lib/server/llm-backend.ts';
import { assertLlmRoom, configModelControl, gpu1ExtraModels, schedFree, gpu2Control, gpu2Models } from '#lib/server/gpu-models.ts';
import { MAC_MODEL_ID, macControl, macModels } from '#lib/server/mac-models.ts';
import { LOAD_NEED_GB } from '#lib/server/llm-backend.ts';
// [WHY 2026-12-09] `?host=gpu2` = gpu2 의 AI 모델(Basalt 하나 · `#lib/server/gpu-models`). 없으면 gpu1(그림 서버가 모은다).
// [WHY 2026-12-10] `?host=mac` = 맥 예비(llama.cpp Qwen4 하나 · `#lib/server/mac-models` · hosts/mac-llm start|stop).
const hostOf = (url: URL) => {
	const h = url.searchParams.get('host');
	return h === 'gpu2' || h === 'mac' ? h : 'gpu1';
};

const fail = (e: unknown, what: string) =>
	json({ error: e instanceof LlmUnavailable ? e.message : `${what}: ${(e as Error).message}` }, { status: 503 });

export const GET: RequestHandler = async ({ url }) => {
	try {
		const host = hostOf(url);
		if (host === 'mac') return json(await macModels());
		if (host === 'gpu2') return json(await gpu2Models());
		const r = await svcFetch((await imageBase()) + '/models/all', { signal: AbortSignal.timeout(15_000) });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.detail ?? `/models/all → ${r.status}`);
		// [WHY 2026-12-09] Qwen4 올리기 문턱 = 잡 예산 여유(아래 POST 관문과 같은 값) — 화면이 버튼에 표시한다. 못 읽으면 칸을 비운다(POST 가 다시 막는다).
		const free = await schedFree('gpu1').catch(() => null);
		if (free != null) {
			j.sched_free_gb = free;
			for (const m of j.models ?? []) if (m.id === 'basalt') m.need_gb = LOAD_NEED_GB;
		}
		// [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — 그림 서버 목록 뒤에 machine.json hosts.gpu1.models(나노). 못 읽어도 칸은 산다.
		const extra = await gpu1ExtraModels().catch(() => []);
		j.models = [...(j.models ?? []), ...extra];
		return json(j);
	} catch (e) {
		return fail(e, `${hostOf(url)} 모델 상태를 못 읽었다`);
	}
};

export const POST: RequestHandler = async ({ request, url }) => {
	// 🔒 같은 출처만 — 다른 사이트가 이 스튜디오를 통해 gpu1 모델을 내리고 올리지 못하게
	if (request.headers.get('origin') !== url.origin) return json({ error: '출처가 다르다' }, { status: 403 });
	const b = (await request.json().catch(() => ({}))) as { id?: unknown; action?: unknown };
	// [WHY 2026-12-10] 맥 예비 — 모델 하나가 전부다(llama.cpp Qwen4 · hosts/mac-llm start|stop). id 검증은 아래 공통 regex 와 따로 본다.
	if (hostOf(url) === 'mac') {
		if (b.id !== MAC_MODEL_ID) return json({ error: 'mac 에는 qwen4-llama(llama.cpp 예비) 뿐이다' }, { status: 400 });
		if (b.action !== 'load' && b.action !== 'unload') return json({ error: 'action = load | unload' }, { status: 400 });
		try {
			return json({ ok: true, result: await macControl(b.action) });
		} catch (e) {
			return fail(e, `${b.action === 'load' ? '올리기' : '내리기'} 실패`);
		}
	}
	if (b.action !== 'load' && b.action !== 'unload') return json({ error: 'action = load | unload' }, { status: 400 });
	// [WHY 2026-12-19] gpu2 = machine.json hosts.gpu2.models 의 id(목록이 설정에 있다 · gpu2Control 이 없는 id 를 거절)
	if (hostOf(url) === 'gpu2') {
		if (typeof b.id !== 'string') return json({ error: '모델 id 가 잘못됐다' }, { status: 400 });
		try {
			return json({ ok: true, result: await gpu2Control(b.action, b.id) });
		} catch (e) {
			return fail(e, `${b.action === 'load' ? '올리기' : '내리기'} 실패`);
		}
	}
	if (typeof b.id !== 'string') return json({ error: '모델 id 가 잘못됐다' }, { status: 400 });
	try {
		const own = await configModelControl('gpu1', b.action, b.id);
		if (own !== null) return json({ ok: true, result: own });
	} catch (e) {
		return fail(e, `${b.action === 'load' ? '올리기' : '내리기'} 실패`);
	}
	if (!/^(basalt|ollama:[\w.:-]+|image:(qwen|h3|ming|video))$/.test(b.id)) return json({ error: '모델 id 가 잘못됐다' }, { status: 400 });
	try {
		if (b.id === 'basalt' && b.action === 'load') await assertLlmRoom('gpu1');
		const r = await svcFetch((await imageBase()) + '/models/control', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id: b.id, action: b.action }),
			signal: AbortSignal.timeout(200_000)
		});
		const j = await r.json().catch(() => ({}));
		if (!r.ok) return json({ error: String(j.detail ?? `${r.status}`) }, { status: r.status });
		return json(j);
	} catch (e) {
		return fail(e, `${b.action === 'load' ? '올리기' : '내리기'} 실패`);
	}
};
