/**
 * 실행 데몬(agentd) — 웹 앱(화면)과 «모델이 도는 서버»를 나눈다.
 *
 * [WHY 2026-12-11] 사용자 «studio 프론트엔드와 ai 동작하는 서버를 따로 두고 싶은데» — 같은 앱을 두 역할로 띄운다:
 *   - 실행 데몬 = VIBE_AI_ROLE=agentd · 127.0.0.1:5190(bin/vibe-ai-agentd). /api/agent/* 만 받는다 — 실행 띄우기·이어 가기(local-agent),
 *     승인 카드(검사 훅이 부르는 주소), 백그라운드 소켓, 터미널, 검사·병합. 거의 다시 띄우지 않는다(다시 떠도 턴은 산다 — local-agent-turn).
 *   - 웹 앱 = VIBE_AI_AGENTD_URL 을 주면 /api/agent/* 를 그 데몬으로 넘긴다(이 파일 proxyAgentd). 화면·Chat·Image·Machines 는 웹 앱이 직접.
 *     웹 앱은 자유롭게 고치고 다시 띄운다 — 실행·승인 대기는 데몬에 있다.
 *   VIBE_AI_AGENTD_URL 이 없으면 예전처럼 웹 앱이 실행도 맡는다(한 프로세스).
 * 🔒 데몬은 127.0.0.1 에만 뜬다. 넘길 때 Origin 은 «웹 앱 자신»일 때만 데몬 주소로 바꾼다 — 다른 사이트에서 온 요청은 그대로 넘겨
 *   데몬의 같은 출처 검사(터미널 등)가 거부하게.
 */

export type Role = 'agentd' | 'web';

export function role(): Role {
	return process.env.VIBE_AI_ROLE === 'agentd' ? 'agentd' : 'web';
}

/** 웹 앱이 /api/agent/* 를 넘길 데몬 주소 — 없으면 null(웹 앱이 직접 맡는다). 데몬 자신에게는 늘 null. */
export function agentdUrl(): URL | null {
	if (role() === 'agentd') return null;
	const v = process.env.VIBE_AI_AGENTD_URL?.trim();
	if (!v) return null;
	const u = new URL(v);
	if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`VIBE_AI_AGENTD_URL 은 이 맥(127.0.0.1)이어야 한다: ${v}`);
	return u;
}

/** [WHY 2026-12-12] 대상이 여럿이어도 데몬은 하나다 — 그 데몬이 실행마다 대상을 고른다(./target 대상 등록부). 웹 앱은 주소 하나
 *  (VIBE_AI_AGENTD_URL)로 넘기고, 화면에서 고른 대상 이름(쿠키 TARGET_COOKIE)은 머리째 데몬에 넘어간다(local-agent reqTarget).
 *  옛 방식(12-11 «대상마다 데몬») = VIBE_AI_AGENTDS "이름=주소,이름=주소"(앞이 기본) — 판을 올리기 전의 데몬이 떠 있을 때만 쓴다:
 *  쿠키로 고른 대상의 데몬에 넘기되, 기본 데몬이 그 대상을 이미 넘겨받았으면(GET /api/agent/targets) 기본 데몬으로 넘긴다(resolveAgentd). */
export const TARGET_COOKIE = 'vibe_ai_target';
export type AgentdTarget = { name: string; url: URL };

export function agentdTargets(defaultName = 'default'): AgentdTarget[] {
	if (role() === 'agentd') return [];
	const list = process.env.VIBE_AI_AGENTDS?.trim();
	if (list)
		return list
			.split(',')
			.map((x) => x.trim())
			.filter(Boolean)
			.map((x) => {
				const i = x.indexOf('=');
				if (i <= 0) throw new Error(`VIBE_AI_AGENTDS 항목은 이름=주소: ${x}`);
				return { name: x.slice(0, i).trim(), url: checkLocal(x.slice(i + 1).trim()) };
			});
	const one = agentdUrl();
	return one ? [{ name: defaultName, url: one }] : [];
}

/** 쿠키로 고른 대상 — 없거나 모르는 이름이면 첫째(기본). 데몬이 하나도 없으면 null(웹 앱이 직접 맡는다). */
export function pickAgentd(cookie: string | undefined, defaultName?: string): AgentdTarget | null {
	const ts = agentdTargets(defaultName);
	return ts.find((t) => t.name === cookie) ?? ts[0] ?? null;
}

/** 기본 데몬이 맡는 대상 이름들 — 5초 쥔다. 옛 판 데몬은 이 주소가 없다(404) ⇒ 빈 목록. */
let served: { at: number; url: string; names: string[] } | null = null;
async function servedBy(base: URL): Promise<string[]> {
	if (served && served.url === base.origin && Date.now() - served.at < 5000) return served.names;
	let names: string[] = [];
	try {
		const r = await fetch(new URL('/api/agent/targets', base), { signal: AbortSignal.timeout(2000) });
		if (r.ok) names = ((await r.json()) as { targets?: string[] }).targets ?? [];
	} catch {
		/* 기본 데몬에 못 닿는다 — 옛 방식대로 */
	}
	served = { at: Date.now(), url: base.origin, names };
	return names;
}

/** 넘길 데몬 — pickAgentd 와 같되, 옛 방식(VIBE_AI_AGENTDS)에서 고른 대상을 기본 데몬이 이미 맡고 있으면 기본 데몬.
 *  [WHY 2026-12-12] 데몬 판을 올려 하나로 합친 직후에도(옛 대상별 데몬은 꺼졌다) 웹 앱을 다시 띄우지 않고 그대로 쓰게. */
export async function resolveAgentd(cookie: string | undefined): Promise<AgentdTarget | null> {
	const ts = agentdTargets();
	const hit = ts.find((t) => t.name === cookie) ?? ts[0] ?? null;
	if (!hit || hit === ts[0]) return hit;
	return (await servedBy(ts[0].url)).includes(hit.name) ? ts[0] : hit;
}

function checkLocal(v: string): URL {
	const u = new URL(v);
	if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error(`실행 데몬 주소는 이 맥(127.0.0.1)이어야 한다: ${v}`);
	return u;
}

export const isAgentPath = (p: string) => p === '/api/agent' || p.startsWith('/api/agent/');

// 넘기지 않는 머리(연결마다 다시 정해지는 것)
const HOP = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding'];

/** 넘길 요청 — 순수 함수(시험 대상). 본문은 스트림 그대로, Origin 은 웹 앱 자신일 때만 데몬 주소로. */
export function agentdRequest(req: Request, self: URL, base: URL): Request {
	const target = new URL(self.pathname + self.search, base);
	const h = new Headers();
	req.headers.forEach((v, k) => {
		if (!HOP.includes(k)) h.set(k, v);
	});
	if (req.headers.get('origin') === self.origin) h.set('origin', base.origin);
	const hasBody = !['GET', 'HEAD'].includes(req.method);
	return new Request(target, {
		method: req.method,
		headers: h,
		body: hasBody ? req.body : undefined,
		signal: req.signal,
		redirect: 'manual',
		...(hasBody ? { duplex: 'half' } : {})
	} as RequestInit);
}

/** 웹 앱 → 데몬. 응답은 흐름(스트림)째 돌려준다 — 실행 이벤트 흐름(NDJSON)·터미널 출력이 끊기지 않게. 데몬에 못 닿으면 503. */
export async function proxyAgentd(req: Request, self: URL, base: URL): Promise<Response> {
	try {
		const res = await fetch(agentdRequest(req, self, base));
		const h = new Headers(res.headers);
		for (const k of ['content-encoding', 'content-length', 'transfer-encoding', 'connection']) h.delete(k);
		return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
	} catch (e) {
		if (req.signal.aborted) return new Response(null, { status: 499 });
		return Response.json(
			{ error: `실행 데몬(agentd · ${base.origin})에 닿지 못했다 — bin/vibe-ai-agentd start · ${(e as Error).message}` },
			{ status: 503 }
		);
	}
}
