import { LlmUnavailable, MODEL_ALIAS, forgetReachable, llmBase, markReachable, svcFetch } from './llm-backend'
import { fitSize, imageDims, runImageModel } from './image-backend'

/**
 * 이미지 번역 — 그림 속 글을 찾아 번역하고, 화면이 그 자리에 번역문을 «덮어쓴다».
 *
 * [WHY 2026-12-09] 사용자: 「Qwen4 가 번역해 Qwen-Image 에 번역문을 넘기면, 만화처럼 복잡하면 원하는 위치에 안 들어갈 것」 — 실측도 같았다:
 *   스크린샷을 그 길로 보내니 짧은 글(한 문장 · 표 칸)만 바뀌고 9줄 문단은 영어 그대로, 끝 두 줄은 글자가 뭉개졌다.
 *   ⇒ 글자는 그림 모델이 «그리지» 않는다. Qwen4(비전)가 글 덩어리마다 상자 · 원문 · 번역을 JSON 으로 주고, 화면이 캔버스에서
 *   상자를 배경으로 덮은 뒤 실제 글꼴로 번역문을 써 넣는다(위치 = 좌표 그대로 · 글자 깨짐 없음).
 * 📐 좌표 = 0~1000 정규화(실측: 글 위치를 아는 1400×900 시험 그림에서 덩어리 5개 IoU 0.74~0.87, 3.1초. 절대 픽셀로 읽으면 0.00~0.54).
 *   상자가 약간 헐거워 화면이 픽셀로 다시 조인다(배경 · 글자 픽셀 분리).
 * 배경이 복잡하면(사진 위 글 · 만화 효과음) eraseText 가 Qwen-Image 로 글자만 지운 판을 만들고, 화면은 그 판을 상자 안에서만 쓴다.
 */

export type TBlock = { box: [number, number, number, number]; text: string; tr: string }

const LANG: Record<string, string> = { ko: '한국어', en: 'English', ja: '日本語', zh: '简体中文' }
export const TARGETS = Object.keys(LANG)

function detectPrompt(target: string, hint: string): string {
	const L = LANG[target]
	return [
		`너는 그림 번역기다. 이 그림 속 글을 모두 읽어 ${L}로 번역한다.`,
		'글 덩어리 = 뜻이 이어지는 한 단위다: 문단 하나 · 말풍선 하나 · 제목 · 표 칸 하나 · 버튼 글자 · 효과음 하나. 줄마다 나누지 말고, 덩어리의 «글자들»을 빈틈없이 감싸는 상자를 준다(말풍선 테두리·그림까지 넓히지 말고 글자 부분만).',
		'상자 좌표는 그림 왼쪽 위 (0,0), 오른쪽 아래 (1000,1000) 로 정규화한 [x1,y1,x2,y2] 다.',
		`이미 ${L}인 글, 숫자·기호만 있는 글, 로고 그림은 뺀다. 제품명·모델명·사람 이름은 원문 표기를 그대로 둔다.`,
		'만화라면 장면과 대화 흐름에 맞는 자연스러운 구어체로, 문서라면 자연스러운 문어체로 번역한다. 원문의 줄바꿈은 신경 쓰지 말고 문장으로 이어 번역한다.',
		target === 'ko' ? '번역문은 한글로만 쓴다 — 한자·중국어·일본어 글자를 섞지 마라(예: «啥» 금지).' : '',
		hint ? `사용자 참고: ${hint}` : '',
		'출력 = JSON 배열 하나만(설명 금지): [{"box":[x1,y1,x2,y2],"text":"원문","tr":"번역"}]'
	]
		.filter(Boolean)
		.join('\n')
}

function parseBlocks(out: string, target: string): TBlock[] {
	const a = out.indexOf('[')
	const b = out.lastIndexOf(']')
	if (a < 0 || b <= a) throw new Error(`모델 출력에서 JSON 배열을 못 찾았다: ${out.slice(0, 200)}`)
	const arr = JSON.parse(out.slice(a, b + 1)) as unknown[]
	const clamp = (v: unknown) => Math.max(0, Math.min(1000, Number(v)))
	return arr.flatMap((x) => {
		const e = x as { box?: unknown[]; text?: unknown; tr?: unknown }
		if (!Array.isArray(e?.box) || e.box.length !== 4 || !e.box.every((v) => Number.isFinite(Number(v)))) return []
		let [x1, y1, x2, y2] = e.box.map(clamp)
		if (x2 < x1) [x1, x2] = [x2, x1]
		if (y2 < y1) [y1, y2] = [y2, y1]
		if (x2 - x1 < 2 || y2 - y1 < 2) return []
		let tr = typeof e.tr === 'string' ? e.tr.trim() : ''
		// [WHY 2026-12-09] 한국어 번역에 «啥?! 뭐라고?!» 처럼 한자가 섞여 나왔다(실측, 만화 대사) — 한글 번역에서 한자·가나는 걷어낸다.
		if (target === 'ko') tr = tr.replace(/[\u3040-\u30ff\u3400-\u9fff]+/g, '').replace(/\s{2,}/g, ' ').trim()
		return tr ? [{ box: [x1, y1, x2, y2] as TBlock['box'], text: typeof e.text === 'string' ? e.text : '', tr }] : []
	})
}

export async function detectAndTranslate(
	dataUrl: string,
	target: string,
	hint: string,
	think: 'none' | 'low',
	signal: AbortSignal
): Promise<{ blocks: TBlock[]; ms: number }> {
	const t0 = Date.now()
	// [WHY 2026-12-09] 모델 JSON 이 가끔 깨진다(실측: 같은 그림 네 번째 호출에서 502) — 한 번 더 묻는다.
	for (let attempt = 1; ; attempt++) {
		try {
			const out = await askOnce(dataUrl, target, hint, think, signal)
			return { blocks: parseBlocks(out, target), ms: Date.now() - t0 }
		} catch (e) {
			if (attempt >= 2 || signal.aborted || e instanceof LlmUnavailable) throw e
		}
	}
}

async function askOnce(dataUrl: string, target: string, hint: string, think: 'none' | 'low', signal: AbortSignal): Promise<string> {
	const base = await llmBase()
	let r: Response
	try {
		r = await svcFetch(`${base}/v1/chat/completions`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				model: MODEL_ALIAS,
				stream: false,
				reasoning_effort: think,
				// [WHY 2026-12-09] 같은 그림이 12초 → 60초+ 로 늘어난 적이 있다(출력 폭주 의심) — 덩어리 수십 개 JSON 도 4천 토큰이면 넉넉하다.
				max_tokens: 6000,
				messages: [{ role: 'user', content: [{ type: 'text', text: detectPrompt(target, hint) }, { type: 'image_url', image_url: { url: dataUrl } }] }]
			}),
			signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)])
		})
	} catch (e) {
		forgetReachable()
		throw e
	}
	if (!r.ok) throw new LlmUnavailable(`Basalt ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`)
	markReachable()
	const j = (await r.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[] }
	const c = j.choices?.[0]
	if (c?.finish_reason === 'length') throw new Error('모델 출력이 길이 상한에 걸렸다(반복 출력 의심)')
	return c?.message?.content ?? ''
}

/** 글자만 지운 판(저장 안 함) — 결과는 원본 비율의 ~1MP. 화면이 원본 크기로 늘려 상자 안에서만 쓴다. */
export async function eraseText(dataUrl: string, signal: AbortSignal) {
	const b64 = dataUrl.split(',', 2)[1] ?? ''
	const dims = imageDims(Buffer.from(b64.slice(0, 200_000), 'base64'))
	const { width, height } = dims ? fitSize(dims.w, dims.h) : { width: 1024, height: 1024 }
	return runImageModel(
		{
			model: 'qwen', // 글자 지우기 = 편집 — 검증한 모델에 고정
			prompt:
				'Remove all text, letters, captions and lettering from the image. Fill those areas with the surrounding background so they look natural (speech bubbles become empty white bubbles). Keep everything else exactly the same: same composition, colors, lines and details.',
			width,
			height,
			images: [b64]
		},
		signal
	)
}
