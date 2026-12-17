import { describe, expect, it, vi } from 'vitest';

// gpu1 연결 모듈은 SvelteKit 전용 가져오기($app·$env)를 쓴다 — 여기선 쓰지 않으니 통째로 바꿔 끼운다.
vi.mock('./llm-backend', () => ({ searxBase: async () => 'http://unused', markReachable() {}, forgetReachable() {}, svcFetch: (u: string, i?: RequestInit) => fetch(u, i) }));
const { runTool } = await import('./llm-tools');

// [WHY 2026-12-06] fetch_url 은 웹 글(프롬프트 주입)이 고른 주소를 맥에서 받는다 — 루프백엔 스튜디오 /api 와 gpu1 터널이 열려 있다.
//   사설망·루프백·내부 이름을 «네트워크에 나가기 전에» 거절하는지 고정한다(공인 주소 실제 받기는 네트워크가 필요해 여기서 안 본다).
const sig = new AbortController().signal;
describe('fetch_url 사설망 차단', () => {
	for (const url of [
		'http://localhost:5173/api/llm/chats',
		'http://127.0.0.1:18091/health',
		'http://[::1]:3000/',
		'http://10.0.0.5/',
		'http://192.168.1.1/',
		'http://169.254.169.254/latest/meta-data/',
		'http://gpu1.local/',
		'http://[::ffff:127.0.0.1]/',
		'http://2130706433/',
		'http://0x7f.1/',
		'http://0/',
		'file:///etc/passwd'
	])
		it(url, async () => {
			const r = await runTool('fetch_url', JSON.stringify({ url }), sig);
			expect(r.ok).toBe(false);
			expect(r.content).toMatch(/사설망|내부 주소|http\(s\)/);
		});
	it('없는 도구 · 깨진 인자', async () => {
		expect((await runTool('rm_rf', '{}', sig)).ok).toBe(false);
		expect((await runTool('fetch_url', '{url:', sig)).summary).toBe('인자 JSON 오류');
	});
});
