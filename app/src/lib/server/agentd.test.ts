import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentdRequest, agentdTargets, agentdUrl, isAgentPath, pickAgentd, proxyAgentd, role } from './agentd';

const self = new URL('http://localhost:5180/api/agent/runs/abc/action?x=1');
const base = new URL('http://127.0.0.1:5190');

afterEach(() => {
	delete process.env.VIBE_AI_ROLE;
	delete process.env.VIBE_AI_AGENTD_URL;
	delete process.env.VIBE_AI_AGENTDS;
});

describe('역할 · 주소', () => {
	it('기본은 웹 앱 · 주소 없으면 직접 맡는다', () => {
		expect(role()).toBe('web');
		expect(agentdUrl()).toBeNull();
	});
	it('데몬 자신은 넘기지 않는다', () => {
		process.env.VIBE_AI_ROLE = 'agentd';
		process.env.VIBE_AI_AGENTD_URL = 'http://127.0.0.1:5190';
		expect(agentdUrl()).toBeNull();
	});
	it('이 맥이 아닌 주소는 거부', () => {
		process.env.VIBE_AI_AGENTD_URL = 'http://10.0.0.5:5190';
		expect(() => agentdUrl()).toThrow(/127\.0\.0\.1/);
	});
	it('/api/agent 아래만', () => {
		expect(isAgentPath('/api/agent/runs')).toBe(true);
		expect(isAgentPath('/api/agentx')).toBe(false);
		expect(isAgentPath('/api/llm/chat')).toBe(false);
	});
});

describe('agentdRequest', () => {
	it('경로·쿼리를 데몬으로 · 같은 출처면 Origin 을 데몬으로 바꾼다', () => {
		const r = agentdRequest(
			new Request(self, { method: 'POST', headers: { origin: 'http://localhost:5180', host: 'localhost:5180' }, body: '{}' }),
			self,
			base
		);
		expect(r.url).toBe('http://127.0.0.1:5190/api/agent/runs/abc/action?x=1');
		expect(r.headers.get('origin')).toBe('http://127.0.0.1:5190');
		expect(r.headers.get('host')).toBeNull();
	});
	it('다른 사이트의 Origin 은 그대로(데몬이 거부하게)', () => {
		const r = agentdRequest(new Request(self, { headers: { origin: 'https://evil.example' } }), self, base);
		expect(r.headers.get('origin')).toBe('https://evil.example');
	});
});

// [WHY 2026-12-12] 사용자 «샌드박스 안에서 동작하는 걸 전제로 시험을 짜줘» — 병합 전 검사(Seatbelt)는 로컬 포트 listen 을 막는다
//   (SAFETY «로컬 바인딩 off»). 예전엔 127.0.0.1 에 진짜 서버를 띄웠다 → 검사 안에서 listen EPERM.
//   이제 fetch 를 갈아 끼워 «데몬으로 가는 요청»과 «돌아오는 흐름»을 본다. 503 시험은 연결 거부라 바깥 연결(localhost 허용)로 그대로 돈다.
describe('proxyAgentd', () => {
	afterEach(() => vi.unstubAllGlobals());
	it('본문·상태·흐름을 그대로 넘긴다', async () => {
		const enc = new TextEncoder();
		let sent!: Request;
		let ctl!: ReadableStreamDefaultController<Uint8Array>;
		vi.stubGlobal('fetch', async (req: Request) => {
			sent = req;
			const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
			ctl.enqueue(enc.encode(JSON.stringify({ path: new URL(req.url).pathname + new URL(req.url).search, body: await req.text() }) + '\n'));
			return new Response(body, {
				status: 201,
				headers: { 'content-type': 'application/x-ndjson', 'content-length': '999', 'transfer-encoding': 'chunked', connection: 'keep-alive' }
			});
		});
		const res = await proxyAgentd(new Request(self, { method: 'POST', headers: { origin: self.origin }, body: '{"a":1}' }), self, base);
		expect(sent.url).toBe('http://127.0.0.1:5190/api/agent/runs/abc/action?x=1');
		expect(sent.method).toBe('POST');
		expect(sent.headers.get('origin')).toBe(base.origin);
		expect(res.status).toBe(201);
		expect(res.headers.get('content-type')).toBe('application/x-ndjson');
		for (const k of ['content-length', 'transfer-encoding', 'connection']) expect(res.headers.get(k)).toBeNull();
		// 흐름 — 데몬이 둘째 줄을 보내기 전에 첫 줄이 먼저 읽혀야 한다(다 모아서 넘기면 화면의 실시간 출력이 멈춘다)
		const rd = res.body!.getReader();
		const dec = new TextDecoder();
		const first = await rd.read();
		expect(JSON.parse(dec.decode(first.value))).toEqual({ path: '/api/agent/runs/abc/action?x=1', body: '{"a":1}' });
		ctl.enqueue(enc.encode('{"t":"done"}\n'));
		ctl.close();
		let rest = '';
		for (let c = await rd.read(); !c.done; c = await rd.read()) rest += dec.decode(c.value);
		expect(JSON.parse(rest)).toEqual({ t: 'done' });
	});
	it('데몬이 없으면 503 과 이유', async () => {
		const res = await proxyAgentd(new Request(self), self, new URL('http://127.0.0.1:1'));
		expect(res.status).toBe(503);
		expect((await res.json()).error).toMatch(/agentd/);
	});
});

describe('대상별 데몬 — VIBE_AI_AGENTDS', () => {
	it('목록 · 쿠키로 고르기 · 모르는 이름이면 첫째', () => {
		process.env.VIBE_AI_AGENTDS = 'demo=http://127.0.0.1:5190, vibe-ai=http://127.0.0.1:5191';
		expect(agentdTargets().map((t) => t.name)).toEqual(['demo', 'vibe-ai']);
		expect(pickAgentd('vibe-ai')?.url.port).toBe('5191');
		expect(pickAgentd(undefined)?.name).toBe('demo');
		expect(pickAgentd('없는것')?.name).toBe('demo');
	});
	it('목록이 없으면 VIBE_AI_AGENTD_URL 하나(이름 = 웹 앱의 대상)', () => {
		process.env.VIBE_AI_AGENTD_URL = 'http://127.0.0.1:5190';
		expect(agentdTargets('demo')).toEqual([{ name: 'demo', url: new URL('http://127.0.0.1:5190') }]);
	});
	it('둘 다 없으면 데몬 없음(웹 앱이 직접)', () => {
		expect(pickAgentd(undefined)).toBeNull();
	});
	it('이 맥이 아닌 주소 · 이름 없는 항목은 거부', () => {
		process.env.VIBE_AI_AGENTDS = 'x=http://10.0.0.1:5190';
		expect(() => agentdTargets()).toThrow(/127\.0\.0\.1/);
		process.env.VIBE_AI_AGENTDS = 'http://127.0.0.1:5190';
		expect(() => agentdTargets()).toThrow(/이름=주소/);
	});
});
