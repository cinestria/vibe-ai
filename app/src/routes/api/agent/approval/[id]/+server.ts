// [WHY 2026-12-06] 화면의 승인 카드 — 허용/거부를 정한다(guard.py 가 1초마다 읽어 간다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { decide } from '#lib/server/local-agent.ts';

export const POST: RequestHandler = async ({ params, request }) => {
	const { decision, note } = (await request.json().catch(() => ({}))) as { decision?: string; note?: string };
	if (decision !== 'allow' && decision !== 'deny') return json({ error: 'decision = allow | deny' }, { status: 400 });
	if (!decide(params.id, decision, typeof note === 'string' ? note.slice(0, 300) : undefined))
		return json({ error: '데몬이 막 다시 떠서 이 승인을 아직 모른다 — 1~2초 뒤 다시 누른다(끝난 턴의 카드면 그대로 둔다)' }, { status: 409 });
	return json({ ok: true });
};
