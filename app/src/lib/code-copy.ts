/**
 * 코드 블록 띠(언어 이름 · «복사» 버튼)와 복사 동작 — Chat(/llm)·Code(/agent) 공용.
 *
 * [WHY 2026-12-12] Open WebUI(ChatV2 탭)에서 보고 좋았던 것을 기존 Chat 탭에 옮긴다(사용자 결정 · Chat 다듬기 1/4).
 *   마크다운은 `{@html}` 로 들어가므로 버튼마다 핸들러를 달 수 없다 ⇒ 원문 코드를 `data-llm-copy` 속성에 싣고
 *   클릭은 페이지가 `.md` 한 곳에서 위임으로 받는다(`handleCodeCopy` · 두 화면이 같이 쓴다).
 *   복사 = 원문 코드 그대로(HTML 이스케이프 전 글자) · `navigator.clipboard`, 막히면 textarea 대체 경로.
 *   판정(언어 이름 · 이스케이프 · 버튼 찾기)은 순수 함수로 두어 시험한다(`code-copy.test.ts`).
 *   하이라이트는 이번엔 없다 — 새 의존성을 들이지 않는다(사용자).
 */

export const COPY_ATTR = 'data-llm-copy';
export const COPY_LABEL = '복사';
export const COPIED_LABEL = '복사됨';
export const FAIL_LABEL = '복사 실패';
export const LANG_FALLBACK = '코드';
/** 띠 왼쪽 언어 이름의 길이 제한 — 정보 문자열이 길어도 잘리지 않게. */
export const LANG_MAX = 24;
/** «복사됨»/«복사 실패» 를 보여 주는 시간(ms). */
export const FLASH_MS = 1600;

/** marked 가 코드·속성에 쓰는 것과 같은 이스케이프(& < > " ') — llm-markdown 도 같이 쓴다. */
export function escapeHtml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** ```js … ``` 의 정보 문자열 → 띠 왼쪽 이름. 첫 단어만 · 공백뿐이면 «코드» · LANG_MAX 자로 자른다. */
export function codeLangLabel(info: string): string {
	const w = info.trim().split(/\s+/)[0] ?? '';
	return w ? w.slice(0, LANG_MAX) : LANG_FALLBACK;
}

/**
 * 코드 블록 하나(띠 + pre/code)의 HTML — renderLlm 의 marked `code` 렌더러가 부른다(인라인 코드는 해당 없음).
 * 표시 본문은 marked 기본과 같은 모양: 끝 줄바꿈을 하나만 남기고, `escaped` 토큰은 다시 이스케이프하지 않는다.
 * 버튼에는 원문 코드를 속성에 싣는다(이스케이프해도 DOM 이 읽을 때 되돌아온다 ⇒ 복사는 원문 그대로).
 */
export function renderCodeBlock(token: { text: string; lang?: string; escaped?: boolean }): string {
	const word = (token.lang ?? '').trim().split(/\s+/)[0] ?? '';
	const cls = /^[\w.+#-]+$/.test(word) ? ` class="language-${escapeHtml(word.slice(0, LANG_MAX))}"` : '';
	const shown = token.text ? token.text.replace(/\n$/, '') + '\n' : '';
	const body = token.escaped ? shown : escapeHtml(shown);
	return (
		`<div class="llm-code">` +
		`<div class="llm-code-bar">` +
		`<span class="llm-code-lang">${escapeHtml(codeLangLabel(token.lang ?? ''))}</span>` +
		`<button type="button" class="llm-code-copy" ${COPY_ATTR}="${escapeHtml(token.text)}">${COPY_LABEL}</button>` +
		`</div>` +
		`<pre><code${cls}>${body}</code></pre>` +
		`</div>`
	);
}

/** 클릭 사건에서 «복사» 버튼을 찾는다(위임) — closest 가 없는 대상(문자·문서 등)은 복사 버튼이 아니다. */
export function findCopyButton(target: unknown): HTMLElement | null {
	const el = target as { closest?: (selector: string) => HTMLElement | null } | null | undefined;
	return typeof el?.closest === 'function' ? el.closest(`[${COPY_ATTR}]`) : null;
}

/** 클립보드에 싣는다 — navigator.clipboard 가 없거나 거부하면(권한·비보안 컨텍스트) textarea 로 대체한다. */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		/* 아래 대체 경로로 */
	}
	try {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.top = '0';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand('copy');
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

/** 버튼 글자를 잠깐 «복사됨»/«복사 실패» 로 바꾼다 — 화면에서 버튼이 사라졌으면(다시 렌더) 건드리지 않는다. */
export function flashCopyButton(btn: HTMLElement, ok: boolean): void {
	if (!btn.isConnected) return;
	const prev = btn.textContent ?? '';
	btn.textContent = ok ? COPIED_LABEL : FAIL_LABEL;
	btn.dataset.llmFlash = ok ? 'ok' : 'fail';
	setTimeout(() => {
		if (!btn.isConnected) return;
		btn.textContent = prev;
		delete btn.dataset.llmFlash;
	}, FLASH_MS);
}

/** 페이지가 `.md` 한 곳에 거는 위임 핸들러 — 띠의 «복사» 버튼을 누르면 원문 코드를 클립보드에 싣는다. */
export function handleCodeCopy(event: Event): void {
	const btn = findCopyButton(event.target);
	if (!btn) return;
	void copyText(btn.getAttribute(COPY_ATTR) ?? '').then((ok) => flashCopyButton(btn, ok));
}