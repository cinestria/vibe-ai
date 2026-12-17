import { createHmac, timingSafeEqual } from 'node:crypto';

// [WHY] 공유 비밀번호 게이트의 세션 토큰. Basic Auth는 30일 세션 만료 제어가
// 불가능하므로 서명 쿠키를 쓴다. 토큰 = "만료ms.HMAC(만료ms)" → 서버가 서명과
// 만료를 함께 검증(쿠키 maxAge가 무시돼도 서버단에서 만료 강제). 비번이 바뀌면
// 서명 키도 바뀌어 기존 쿠키가 자동 무효화된다. (signal과 동일 구조)
export const SESSION_COOKIE = 'studio_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30일(초)

export function signSession(expMs: number, secret: string): string {
	const payload = String(expMs);
	const mac = createHmac('sha256', secret).update(payload).digest('base64url');
	return `${payload}.${mac}`;
}

export function verifySession(token: string | undefined, secret: string, nowMs: number): boolean {
	if (!token) return false;
	const dot = token.lastIndexOf('.');
	if (dot < 0) return false;
	const payload = token.slice(0, dot);
	const mac = token.slice(dot + 1);

	const expMs = Number(payload);
	if (!Number.isFinite(expMs) || nowMs > expMs) return false;

	const expected = createHmac('sha256', secret).update(payload).digest('base64url');
	const a = Buffer.from(mac);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}
