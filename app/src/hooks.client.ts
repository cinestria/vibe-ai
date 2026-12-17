import type { HandleClientError } from '@sveltejs/kit/hooks';

// [WHY] 2026-12-07: 열려 있던 탭이 «서버가 이미 버린 모듈»을 요청하면 화면이 조용히 깨졌다.
//   dev: Vite 가 의존성을 다시 사전번들하면(`?v=<hash>` 교체) 옛 해시 요청은 504 (Outdated Optimize Dep).
//     보통은 HMR 소켓이 전체 새로고침을 시키지만, 탭이 bfcache 에 들어갔다 나오면 소켓이 죽어 그 신호를 못 받는다.
//   prod: 새 배포 뒤 옛 청크 파일명이 사라진 것도 같은 모양이다.
//   증상은 `Failed to fetch dynamically imported module` 뒤에 엉뚱한 `reading 'call'` 이 따라 나와 원인이 안 보였다.
//   ⇒ 이 계열을 알아보면 한 번 자동 새로고침, 10초 안에 또 나면(새로고침이 안 고침) 루프 대신 원인을 적은 배너.
const STALE_MODULE =
	/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Outdated Optimize Dep/i;
const RELOAD_KEY = 'vibe-ai:stale-module-reload';
const RELOAD_WINDOW_MS = 10_000;

function isStaleModule(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err ?? '');
	return STALE_MODULE.test(msg);
}

function showBanner(detail: string) {
	if (document.getElementById('vibe-ai-stale-banner')) return;
	const el = document.createElement('div');
	el.id = 'vibe-ai-stale-banner';
	el.setAttribute('role', 'alert');
	el.style.cssText =
		'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;max-width:720px;' +
		'padding:10px 14px;border-radius:8px;background:#7f1d1d;color:#fff;font:13px/1.5 system-ui,sans-serif;' +
		'box-shadow:0 4px 16px rgba(0,0,0,.4);display:flex;gap:12px;align-items:center';
	const text = document.createElement('div');
	text.textContent =
		'화면 모듈이 서버와 어긋났습니다 — dev 서버가 의존성을 다시 번들했거나 새 배포가 올라갔습니다. ' +
		'새로고침으로 안 풀리면 dev 서버를 재시작하세요. (' +
		detail +
		')';
	const btn = document.createElement('button');
	btn.textContent = '새로고침';
	btn.style.cssText =
		'flex:none;padding:4px 10px;border:0;border-radius:6px;background:#fff;color:#7f1d1d;cursor:pointer';
	btn.onclick = () => location.reload();
	el.append(text, btn);
	document.body.append(el);
}

// 반환값 true = 새로고침을 걸었다.
function recover(err: unknown, target?: string): boolean {
	const msg = err instanceof Error ? err.message : String(err ?? '');
	const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
	if (Date.now() - last > RELOAD_WINDOW_MS) {
		sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
		console.warn('[stale-module] 옛 모듈 요청 실패 → 새로고침:', msg);
		// [WHY] 클라이언트 이동 중 실패면 아직 옛 URL 에 서 있다 → 가려던 주소로 전체 이동.
		if (target && target !== location.href) location.href = target;
		else location.reload();
		return true;
	}
	showBanner(msg.slice(0, 160));
	return false;
}

if (typeof window !== 'undefined') {
	// Vite 가 프리로드 실패를 알려 주는 전용 이벤트.
	window.addEventListener('vite:preloadError', (e) => {
		e.preventDefault();
		recover((e as Event & { payload?: unknown }).payload);
	});
	// 컴포넌트 안의 `await import('lightweight-charts')` 같은 동적 import 실패.
	window.addEventListener('unhandledrejection', (e) => {
		if (isStaleModule(e.reason)) {
			e.preventDefault();
			recover(e.reason);
		}
	});
	// [WHY] dev 전용: bfcache 에서 복원된 탭은 HMR 소켓이 죽어 있어 재번들 신호를 못 받는다 — 근본 원인 차단.
	if (import.meta.env.DEV) {
		window.addEventListener('pageshow', (e) => {
			if (e.persisted) location.reload();
		});
	}
}

// 라우트 노드 import 실패(메뉴 클릭 → 그 페이지 청크를 못 받음)는 여기로 온다.
export const handleError: HandleClientError = ({ error, event }) => {
	if (isStaleModule(error)) {
		const reloading = recover(error, event.url?.href);
		return { message: reloading ? '화면 모듈 갱신 — 새로고침 중…' : '화면 모듈이 서버와 어긋남 — 새로고침 필요' };
	}
	console.error(error);
	return { message: error instanceof Error ? error.message : 'Internal Error' };
};
