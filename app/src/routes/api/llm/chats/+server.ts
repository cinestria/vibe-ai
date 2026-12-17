// [WHY 2026-12-06] gpu1 LLM 대화를 맥 디스크에 남긴다(`#lib/server/llm-chat-log.ts`) — Claude 세션이 `bin/llm-chats` 로 읽는다.
//   화면이 턴이 끝날 때마다, 그리고 페이지를 열 때(브라우저에만 있던 대화 올리기) 대화 전체를 보낸다.
//   저장 = `#lib/server/blob-store`(R2 env 가 있으면 R2 — 배포본도 남는다 · 없으면 맥 디스크). 배포본에 R2 가 없으면 503(화면은 «기록 안 됨»).
// [WHY 2026-12-06] 경로 = `/api/llm/chats`(옛 `/api/llm/log`). 사용자 크롬에서만 `/api/llm/log?id=…` 가 «Failed to fetch» 로
//   죽었다 — 서버는 같은 요청에 200(curl · 미리보기 브라우저 둘 다). 광고·추적 차단 목록이 `log` 경로를 막는 형태라 이름에서 뺐다.
import { json } from '@sveltejs/kit';
import { storeKind } from '#lib/server/blob-store.ts';
import { UPLOAD_REF_RE } from '#lib/server/llm-uploads.ts';
import type { RequestHandler } from './$types';
import { CHAT_ID_RE, deleteChat, listChats, loadChat, saveChat, setChatTitle, titleKey, type LoggedMsg } from '#lib/server/llm-chat-log.ts';
import { makeTitle, titleSource } from '#lib/server/llm-chat-title.ts';
import { hostChoice, type LlmHostChoice } from '#lib/server/llm-backend.ts';
// [WHY 2026-12-12] 대화 검색(사용자: Chat 다듬기 4/4) — q 가 있으면 디스크 대화 json 을 훑어 거른다(#lib/server/llm-chat-search · 읽기만 · 상한 있음).
import { searchChats } from '#lib/server/llm-chat-search.ts';
import { normalizeProposal } from '#lib/sched-proposal.ts';

const str = (x: unknown) => typeof x === 'string';
// [WHY 2026-12-17] 제목 짓기가 도는 대화 — 같은 대화의 저장이 겹쳐도 한 번만 짓는다.
const naming = new Set<string>();
/** 제목을 지어 붙인다 — 첫 답이 있어야 짓는다. 실패 · 이미 짓는 중 = ''(제목은 덤 — 저장은 이미 됐다). */
async function nameChat(id: string, msgs: LoggedMsg[], model: string, host: LlmHostChoice): Promise<string> {
	const src = titleSource(msgs);
	if (!src || naming.has(id)) return '';
	naming.add(id);
	try {
		const title = await makeTitle(src, { model, host, session: id });
		return title && (await setChatTitle(id, titleKey(msgs), title)) ? title : '';
	} catch {
		return '';
	} finally {
		naming.delete(id);
	}
}
// 저장소를 못 쓰면(배포본에 R2 env 없음 · 일부만 줌) 그 사유 — 쓸 수 있으면 null.
function unavailable(): string | null {
	try {
		storeKind();
		return null;
	} catch (e) {
		return String((e as Error).message ?? e);
	}
}

// [WHY 2026-12-06] 세션 사이드바(사용자) — 목록 = 기록 디렉터리 그대로(브라우저가 달라도 같은 목록). ?id= 면 대화 하나.
//   [WHY 2026-12-12] ?q= 면 대화 검색 — 제목·본문에 들어간 대화만(대소문자 무시) + 일치 곳 앞뒤 한 줄 미리보기(hits). 빈 칸이면 전체 목록(예전대로).
export const GET: RequestHandler = async ({ url }) => {
	const why = unavailable();
	if (why) return json({ error: why }, { status: 503 });
	const id = url.searchParams.get('id');
	const q = (url.searchParams.get('q') ?? '').trim();
	try {
		if (q) return json({ chats: await searchChats(q) });
		if (id === null) return json({ chats: await listChats() });
		if (!CHAT_ID_RE.test(id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
		return json(await loadChat(id));
	} catch (e) {
		const notFound = (e as NodeJS.ErrnoException).code === 'ENOENT';
		return json({ error: notFound ? '그 대화 파일이 없다' : String((e as Error).message ?? e) }, { status: notFound ? 404 : 500 });
	}
};

export const DELETE: RequestHandler = async ({ url }) => {
	const why = unavailable();
	if (why) return json({ error: why }, { status: 503 });
	const id = url.searchParams.get('id') ?? '';
	if (!CHAT_ID_RE.test(id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		await deleteChat(id);
		return json({ ok: true });
	} catch (e) {
		const notFound = (e as NodeJS.ErrnoException).code === 'ENOENT';
		return json({ error: notFound ? '그 대화 파일이 없다' : String((e as Error).message ?? e) }, { status: notFound ? 404 : 500 });
	}
};

// [WHY 2026-12-17] 이미 있는 대화에 제목 붙이기(제목 짓기 전에 쌓인 대화) — 기록은 그대로 두고 제목만(updatedAt · 목록 순서 그대로).
//   이미 지은 제목이 맞으면 그것을 돌려준다. 모델 = 그 대화의 모델 · 호스트 = ?host=(없으면 자동).
export const PATCH: RequestHandler = async ({ url }) => {
	const why = unavailable();
	if (why) return json({ error: why }, { status: 503 });
	const id = url.searchParams.get('id') ?? '';
	if (!CHAT_ID_RE.test(id)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	try {
		const rec = await loadChat(id);
		const msgs: LoggedMsg[] = Array.isArray(rec.msgs) ? rec.msgs : [];
		if (typeof rec.title === 'string' && rec.title && rec.titleFor === titleKey(msgs)) return json({ ok: true, title: rec.title });
		const title = await nameChat(id, msgs, String(rec.model ?? ''), hostChoice(url.searchParams.get('host')) ?? 'auto');
		return json({ ok: true, ...(title ? { title } : {}) });
	} catch (e) {
		const notFound = (e as NodeJS.ErrnoException).code === 'ENOENT';
		return json({ error: notFound ? '그 대화 파일이 없다' : String((e as Error).message ?? e) }, { status: notFound ? 404 : 500 });
	}
};

export const POST: RequestHandler = async ({ request }) => {
	const why = unavailable();
	if (why) return json({ error: why }, { status: 503 });
	let b: { id?: unknown; model?: unknown; think?: unknown; system?: unknown; msgs?: unknown; host?: unknown };
	try {
		b = await request.json();
	} catch {
		return json({ error: 'JSON 본문이 아니다' }, { status: 400 });
	}
	if (!str(b.id) || !CHAT_ID_RE.test(b.id as string)) return json({ error: 'id 값이 잘못됐다' }, { status: 400 });
	if (!str(b.model) || !str(b.think)) return json({ error: 'model·think 값이 잘못됐다' }, { status: 400 });
	if (!Array.isArray(b.msgs) || !b.msgs.every((m) => m && (m.role === 'user' || m.role === 'assistant') && str(m.content)))
		return json({ error: 'msgs 값이 잘못됐다' }, { status: 400 });
	// [WHY 2026-12-06] 이미지 입력 — user 메시지의 첨부를 대화 파일에 그대로 남긴다(다시 열면 썸네일 · 이어 묻기에 다시 실린다).
	//   [WHY 2026-12-09] 새 첨부는 `upload:<name>`(그림은 저장소 uploads/), 옛 대화는 data URL.
	const msgs: LoggedMsg[] = (b.msgs as LoggedMsg[]).map(({ role, content, images, thinking, tools, gen, error, stat }) => ({
		role,
		content,
		...(role === 'user' && Array.isArray(images) && images.length && images.every((u) => str(u) && (u.startsWith('data:image/') || UPLOAD_REF_RE.test(u)))
			? { images }
			: {}),
		...(str(thinking) && thinking ? { thinking } : {}),
		// [WHY 2026-12-06] 인터넷 도구 — 부른 도구(이름 · 인자 · 결과 요약)를 남긴다(원문 결과는 남기지 않는다: 크고, 다시 받을 수 있다).
		...(role === 'assistant' && Array.isArray(tools) && tools.length
			? {
					tools: tools.map(({ id, name, args, ok, summary, shots, proposal, saved }) => {
						// [WHY 2026-12-17] youtube_frames 의 화면 썸네일 — 저장소 이름(`upload:<name>`)과 이름표만 남긴다
						const sh = Array.isArray(shots)
							? shots.filter((x) => x && str(x.ref) && UPLOAD_REF_RE.test(x.ref) && str(x.label)).slice(0, 32).map(({ ref, label }) => ({ ref, label: label.slice(0, 40) }))
							: [];
						// [WHY 2026-12-17] 예약 제안(schedule_chat · schedule_change) — 카드를 다시 그리게 제안(#lib/sched-proposal)과 눌러 반영한 예약 id 를 남긴다
						const pr = normalizeProposal(proposal);
						return {
							id: String(id),
							name: String(name),
							args,
							ok: ok === true,
							summary: str(summary) ? summary : '',
							...(sh.length ? { shots: sh } : {}),
							...(pr ? { proposal: pr } : {}),
							...(str(saved) && /^[\w-]{1,40}$/.test(saved) ? { saved } : {})
						};
					})
				}
			: {}),
		// [WHY 2026-12-09] 그림 도구 — 그린 그림은 파일 이름 · 프롬프트 · 크기 · 시드만 남긴다(PNG 는 그림 저장소에 · blob-store).
		...(role === 'assistant' && Array.isArray(gen) && gen.length
			? {
					gen: gen
						.filter((g) => g && str(g.name) && /^[\w-]+\.(png|webp)$/.test(g.name))
						.map(({ name, prompt, width, height, seed, gen_ms, load_ms }) => ({ name, prompt: str(prompt) ? prompt : '', width, height, seed, gen_ms, load_ms }))
				}
			: {}),
		...(str(error) && error ? { error } : {}),
		...(stat && typeof stat === 'object' ? { stat } : {})
	}));
	try {
		const system = str(b.system) && b.system ? (b.system as string) : undefined;
		const id = b.id as string;
		const { path, titled } = await saveChat(id, { model: b.model as string, think: b.think as string, ...(system ? { system } : {}), msgs });
		// [WHY 2026-12-17] 사용자 «제목을 채팅내용 그대로 치지 말고 한번 요약이나 다듬어서» — 첫 답이 저장되면 제목을 지어 붙인다
		//   (#lib/server/llm-chat-title · 생각 끔 · 30초 상한). 기다렸다 답한다 — 화면이 이 응답 뒤에 목록을 다시 읽어 바로 보인다.
		//   호스트 = 화면이 보낸 작업 호스트(없으면 자동 · 대화 id 로 붙은 호스트) — 차가운 다른 호스트를 제목 하나로 깨우지 않게.
		const title = titled ? '' : await nameChat(id, msgs, b.model as string, hostChoice(b.host) ?? 'auto');
		return json({ ok: true, path, ...(title ? { title } : {}) });
	} catch (e) {
		return json({ error: String((e as Error).message ?? e) }, { status: 500 });
	}
};
