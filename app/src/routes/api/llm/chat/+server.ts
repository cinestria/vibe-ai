// [WHY 2026-12-06] gpu1 LLM 대화 — Basalt `/v1/chat/completions`(SSE)를 읽어 화면에 줄 단위 JSON(NDJSON) 사건으로 흘려 준다.
//   사건: {t:'think',v} 생각 조각 · {t:'text',v} 답 조각 · {t:'tool',id,name,args} 도구 호출 · {t:'image',id,image} 그린 그림 · {t:'tool_done',id,ok,summary}
//   · {t:'stat',tokens,tps,rounds} 끝 · {t:'error',v}.
//   화면이 «중지»를 누르면 브라우저 연결이 끊기고, request.signal 로 Basalt 생성·도구 실행도 같이 멈춘다(gpu1 GPU 를 헛돌리지 않게).
// [WHY 2026-12-06] 인터넷(사용자: 「인터넷을 활용할수 있게」) — `web:true` 면 web_search·fetch_url 도구를 주고, 모델이 부르면 여기서 실행해
//   결과를 tool 메시지로 돌려준 뒤 다시 생성한다(최대 MAX_ROUNDS 회 · 마지막 회는 도구 없이 답하게). Basalt 는 도구를 부를 줄만 알고
//   실행은 클라이언트 몫이다 ⇒ 이 루프가 그 «클라이언트»다. 도구 정의·실행·사설망 차단 = `#lib/server/llm-tools`.
//   🔑 현재 시각을 시스템 메시지에 넣는다 — 모델은 오늘을 2025년 5월로 알고 검색어에 그 날짜를 박는다(실측).
// [WHY 2026-12-06] 이미지 입력 — user 메시지의 `images` = data URL 배열 → OpenAI 의 content 배열(image_url)로 바꿔 보낸다.
// [WHY 2026-12-17] 유튜브(사용자 «화면의 표와 차트까지 분석») — `web:true` 면 youtube_transcript · youtube_frames 도 준다(`#lib/server/llm-youtube-tool`).
//   youtube_frames 의 그림은 그 회차 도구 결과 뒤에 user 메시지(image_url)로 붙인다.
// [WHY 2026-12-09] 그림 그리기(사용자: 「ChatGPT 처럼」) — `paint:true` 면 generate_image 도구(gpu1 Qwen-Image)를 준다.
//   그린 그림은 {t:'image',id,image} 사건으로 화면에 보내고, 화면은 다음 턴에 assistant 메시지의 `gen`(파일 이름 · 프롬프트)으로
//   돌려준다 ⇒ 대화의 그림(첨부 + 그린 것)에 나온 순서대로 번호를 매겨 글로 알려 주고, 편집은 그 번호로 받는다(`#lib/server/llm-image-tool`).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
// [WHY 2026-12-17] 검사 · 준비 · 왕복 루프 = #lib/server/llm-chat-run(Chat 예약이 같은 길로 화면 없이 대화를 만든다).
import { ChatReqError, checkChatReq, prepareChat, runChat } from '#lib/server/llm-chat-run.ts';

export const POST: RequestHandler = async ({ request }) => {
	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'JSON 본문이 아니다' }, { status: 400 });
	}
	let prep: Awaited<ReturnType<typeof prepareChat>>;
	try {
		prep = await prepareChat(checkChatReq(body ?? {}));
	} catch (e) {
		if (e instanceof ChatReqError) return json({ error: e.message }, { status: e.status });
		throw e;
	}

	const enc = new TextEncoder();
	const signal = request.signal;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const emit = (o: object) => {
				try {
					controller.enqueue(enc.encode(JSON.stringify(o) + '\n'));
				} catch {
					/* 화면이 끊겼다 */
				}
			};
			try {
				await runChat(prep, emit, signal);
			} catch (e) {
				if (!signal.aborted) emit({ t: 'error', v: String((e as Error).message ?? e) });
			} finally {
				try {
					controller.close();
				} catch {
					/* 이미 닫힘 */
				}
			}
		}
	});
	return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
};
