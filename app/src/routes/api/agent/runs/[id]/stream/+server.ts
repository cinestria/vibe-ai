// [WHY 2026-12-06] 로컬 에이전트 실행의 사건 흐름(NDJSON) — `from` 번째부터 다시 보내고 이어서 실시간으로 흘린다(화면 새로고침·재접속).
// [WHY 2026-12-10] 보관된 실행 — 워크트리도 실시간 구독도 없다: 기록(runs/archive/<id>.ndjson)을 `from` 번째부터 한 번 내보내고 끝낸다(읽기 전용).
import type { RequestHandler } from './$types';
// [WHY 2026-12-13] tail=N (from=0 일 때만) — 끝의 창만 보낸다: {t:'window', base, total} · 창 앞 상태 사건 {t:'carry', n, e} · base 부터의 사건
//   (#lib/server/agent-log). 이전 기록은 화면이 ../events?before= 로 이어 받는다. tail 을 모르는 옛 데몬은 처음부터 다 보낸다(화면은 base=0 으로 읽는다).
import { archivedStream, isArchivedRun, readArchivedRun, subscribe } from '#lib/server/local-agent.ts';

export const GET: RequestHandler = ({ params, url, request }) => {
	const from = Math.max(0, Number(url.searchParams.get('from') ?? 0) || 0);
	const tail = Math.max(0, Math.min(20000, Number(url.searchParams.get('tail') ?? 0) || 0)) || undefined;
	const enc = new TextEncoder();
	if (isArchivedRun(params.id)) {
		const evs = archivedStream(readArchivedRun(params.id)?.events ?? [], from, tail);
		return new Response(evs.map((e) => JSON.stringify(e) + '\n').join(''), { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
	}
	let off = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (e: object) => {
				try {
					controller.enqueue(enc.encode(JSON.stringify(e) + '\n'));
				} catch {
					off();
				}
			};
			try {
				off = subscribe(params.id, from, send, tail);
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
