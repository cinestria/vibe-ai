// [WHY 2026-12-06] guard.py(검사 훅)가 «확인» 명령의 승인을 청하고(POST) 결정을 기다리는(GET ?id=) 곳.
//   화면은 /api/agent/approval/[id] 로 결정한다. 로컬 dev 전용(훅은 127.0.0.1 로만 부른다).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { approvalState, requestApproval } from '#lib/server/local-agent.ts';

export const POST: RequestHandler = async ({ request }) => {
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	if (typeof b.run !== 'string' || typeof b.cmd !== 'string') return json({ error: 'run·cmd 가 필요하다' }, { status: 400 });
	try {
		const again = typeof b.id === 'string' ? b.id : undefined; // 다시 뜬 데몬에 같은 id 로 다시 건다(guard.py)
		const id = requestApproval({ run: b.run, cmd: b.cmd, reason: String(b.reason ?? ''), stage: String(b.stage ?? ''), again });
		return json({ id });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};

export const GET: RequestHandler = ({ url }) => json(approvalState(url.searchParams.get('id') ?? '', url.searchParams.get('v') === '2'));
