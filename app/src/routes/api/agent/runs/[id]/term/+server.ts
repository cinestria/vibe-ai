// [WHY 2026-12-07] 로컬 에이전트 터미널 — 실행 워크트리의 샌드박스 셸(`#lib/server/local-agent-term` 머리말).
//   GET = 출력 흐름(NDJSON: out(base64) · exit · none) · POST = { op: start | input | resize | kill }.
// 🔒 브라우저에서 셸이 열리는 경로 ⇒ 출처가 이 스튜디오가 아니면 거부한다(다른 사이트가 localhost 로 입력을 쏘는 것 차단).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ARCHIVED_ERR, isArchivedRun } from '#lib/server/local-agent.ts';
import { termInput, termKill, termResize, termStart, termSubscribe } from '#lib/server/local-agent-term.ts';

const sameOrigin = (request: Request, url: URL) => request.headers.get('origin') === url.origin;

export const GET: RequestHandler = ({ params, request }) => {
	const enc = new TextEncoder();
	// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 워크트리 셸이 없다: 오류 한 줄 보내고 닫는다(AgentTerminal 은 note 로 보여 준다).
	if (isArchivedRun(params.id))
		return new Response(enc.encode(JSON.stringify({ t: 'error', v: ARCHIVED_ERR }) + '\n'), { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
	let off = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (m: object) => {
				try {
					controller.enqueue(enc.encode(JSON.stringify(m) + '\n'));
				} catch {
					off();
				}
			};
			try {
				off = termSubscribe(params.id, send);
			} catch (e) {
				send({ t: 'error', v: (e as Error).message });
				controller.close();
				return;
			}
			const ping = setInterval(() => send({ t: 'ping' }), 15000);
			request.signal.addEventListener('abort', () => {
				clearInterval(ping);
				off();
				try {
					controller.close();
				} catch {
					/* 이미 닫힘 */
				}
			});
		},
		cancel() {
			off();
		}
	});
	return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
};

export const POST: RequestHandler = async ({ params, request, url }) => {
	if (!sameOrigin(request, url)) return json({ error: '다른 출처의 요청 — 거부' }, { status: 403 });
	// [WHY 2026-12-10] 보관된 실행은 읽기 전용 — 셸을 열지 않는다(start·input·resize·kill 모두 거부).
	if (isArchivedRun(params.id)) return json({ error: ARCHIVED_ERR }, { status: 400 });
	const b = (await request.json().catch(() => ({}))) as { op?: string; data?: unknown; cols?: unknown; rows?: unknown };
	const cols = Number(b.cols ?? 80);
	const rows = Number(b.rows ?? 24);
	try {
		if (b.op === 'start') termStart(params.id, cols, rows);
		else if (b.op === 'input' && typeof b.data === 'string') termInput(params.id, b.data);
		else if (b.op === 'resize') termResize(params.id, cols, rows);
		else if (b.op === 'kill') termKill(params.id);
		else return json({ error: 'op = start | input(+data) | resize(+cols,rows) | kill | last' }, { status: 400 });
		return json({ ok: true });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 400 });
	}
};
