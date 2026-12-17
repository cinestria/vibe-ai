import { LlmUnavailable } from './llm-backend'
import { ImageError, fitSize, generateImage, imageBase64, imageDims, type ImageMeta } from './image-backend'

/**
 * gpu1 LLM 의 그림 도구 `generate_image` — ChatGPT 처럼 대화 중에 모델이 부르면 gpu1 Qwen-Image 가 그린다.
 *
 * [WHY 2026-12-09] 사용자: 「기존 ChatGPT 처럼 gpu1 LLM 에 붙였으면」. Qwen-Image 는 대화형이 아니라 «그림을 묘사한 글»을 그대로
 *   그린다 — 한국어 명령문(「한글로 나는 천재다 라고 포스터 만들어봐」)을 그대로 넣으면 붙잡을 묘사가 없어 학습 데이터의 가장 흔한
 *   그림(정면 인물 사진)이 나왔다(실측). 같은 요청을 영어 묘사 + 따옴표 속 한글 문구로 바꾸니 정확히 그렸다 ⇒ 그 변환을 대화 모델
 *   (Qwen4)이 도구 인자를 쓰며 하게 한다. 규칙은 도구 설명과 시스템 안내(imageGuide)에 둘 다 둔다.
 * 🔑 그림 번호 — 대화에 나온 그림(사용자 첨부 · 이번에 그린 것)을 나온 순서대로 1, 2, 3… 으로 부른다. 편집은 그 번호를
 *   reference_images 로 받는다. 모델은 그린 그림을 «보지» 않는다(픽셀을 다시 싣지 않음 — 토큰 낭비) — 번호와 프롬프트만 안다.
 */

export const IMAGE_TOOL_DEF = {
	type: 'function',
	function: {
		name: 'generate_image',
		description:
			'그림을 그리거나 고친다(gpu1 Qwen-Image). 사용자가 그림·사진·일러스트·포스터·로고·배경화면 등을 그려/만들어/바꿔 달라고 할 때 부른다. ' +
			'prompt 는 반드시 영어로, 완성된 그림을 자세히 묘사한다(피사체·구도·스타일·조명·색·분위기). 명령문(“make a poster”)이 아니라 묘사문이어야 한다. ' +
			'그림 안에 들어갈 글자는 사용자가 원한 언어 그대로(한글이면 한글) 큰따옴표 안에 넣는다. ' +
			'이미 있는 그림을 고치거나 그 그림을 바탕으로 그리려면 reference_images 에 그림 번호를 넣고, prompt 에는 바꿀 점과 유지할 점을 쓴다.',
		parameters: {
			type: 'object',
			properties: {
				prompt: { type: 'string', description: '영어 묘사문. 그림 속 글자는 원래 언어 그대로 큰따옴표 안에.' },
				size: {
					type: 'string',
					enum: ['square', 'landscape', 'portrait', 'wide', 'tall'],
					description:
						'square 1:1 · landscape 3:2 · portrait 2:3(포스터·표지) · wide 16:9(배경화면·배너) · tall 9:16(폰 배경·스토리). 편집이면 생략 = 원본 비율.'
				},
				reference_images: { type: 'array', items: { type: 'integer' }, description: '고치거나 참고할 그림 번호(대화에 나온 순서, 1부터). 새 그림이면 생략.' },
				seed: { type: 'integer', description: '같은 그림을 다시 뽑을 때만. 보통 생략(무작위).' }
			},
			required: ['prompt']
		}
	}
} as const

const SIZES: Record<string, [number, number]> = {
	square: [1024, 1024],
	landscape: [1536, 1024],
	portrait: [1024, 1536],
	wide: [1344, 768],
	tall: [768, 1344]
}
// [WHY 2026-12-09] 대화 도구엔 고해상도 포스터(1696×2528)를 두지 않는다 — 모델이 «포스터»라는 말만 듣고 골라 한 장에 79초가 걸렸고,
//   그 활성값 메모리 때문에 같은 호스트의 Basalt 가 답을 마저 못 썼다(실측). 큰 그림은 /image 화면에서 고른다.

/** 대화 속 그림 하나 — 사용자 첨부는 data URL, 그린 것은 맥에 저장된 파일 이름. */
export type ConvoImage = { kind: 'user'; dataUrl: string } | { kind: 'gen'; name: string; prompt: string }

export function imageGuide(imgs: ConvoImage[]): string {
	const count = imgs.length
	const list = imgs
		.map((g, i) => `  그림 ${i + 1} = ${g.kind === 'user' ? '사용자가 첨부한 그림' : `네가 그린 그림 (prompt: ${g.prompt.slice(0, 160)}${g.prompt.length > 160 ? '…' : ''})`}`)
		.join('\n')
	return [
		'그림 도구 generate_image 가 있다. 사용자가 그림을 그려/만들어/고쳐 달라고 하면 이 도구를 불러라(«그릴 수 없다»고 답하지 마라).',
		'도구의 prompt 는 영어 묘사문으로 쓴다 — 사용자가 한국어로 짧게 말해도 네가 원하는 그림을 구체적으로 상상해 묘사를 채운다.',
		'그림 안의 글자(포스터 문구·간판·로고 이름)는 사용자가 쓴 언어 그대로 큰따옴표 안에 넣는다. 글자를 번역하지 마라.',
		count
			? `지금 대화의 그림(나온 순서):\n${list}\n«이거·방금 그림·이 사진»을 고치라면 반드시 generate_image 를 다시 불러 그 번호를 reference_images 에 넣는다 — 글로만 «고쳤다»고 답하면 그림은 바뀌지 않는다.`
			: '지금 대화에 그림은 없다.',
		'그림은 화면에 바로 보인다 — 다 그린 뒤엔 무엇을 그렸는지 한두 문장으로만 말하고, 묘사문을 다시 늘어놓지 마라.'
	].join('\n')
}

export type ImageToolResult = { ok: boolean; summary: string; content: string; image?: ImageMeta }

export async function runImageTool(rawArgs: string, convoImages: ConvoImage[], signal: AbortSignal): Promise<ImageToolResult> {
	let a: Record<string, unknown>
	try {
		a = rawArgs.trim() ? JSON.parse(rawArgs) : {}
	} catch {
		return { ok: false, summary: '인자 JSON 오류', content: `도구 인자가 JSON 이 아니다: ${rawArgs.slice(0, 200)}` }
	}
	const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
	if (!prompt) return { ok: false, summary: 'prompt 없음', content: 'prompt 가 비었다. 영어 묘사문을 넣어 다시 불러라.' }

	const nums = Array.isArray(a.reference_images) ? a.reference_images.map(Number).filter(Number.isInteger) : []
	const refs: string[] = []
	let firstDims: { w: number; h: number } | null = null
	for (const n of [...new Set(nums)].slice(0, 10)) {
		const img = convoImages[n - 1]
		if (!img) return { ok: false, summary: `그림 ${n} 없음`, content: `그림 ${n} 은 없다 — 대화의 그림은 1~${convoImages.length} 이다.` }
		const b64 = img.kind === 'user' ? img.dataUrl.split(',', 2)[1] : await imageBase64(img.name)
		if (!b64) return { ok: false, summary: `그림 ${n} 파일 없음`, content: `그림 ${n} 의 파일이 저장소에 없다(지워졌다). 새로 그려라.` }
		refs.push(b64)
		firstDims ??= imageDims(Buffer.from(b64.slice(0, 200_000), 'base64'))
	}

	let width: number
	let height: number
	const size = typeof a.size === 'string' && a.size in SIZES ? a.size : null
	if (size) [width, height] = SIZES[size]
	else if (firstDims) ({ width, height } = fitSize(firstDims.w, firstDims.h))
	else [width, height] = SIZES.square
	const seed = Number.isInteger(a.seed) ? (a.seed as number) : null

	try {
		const meta = await generateImage({ prompt, width, height, seed, images: refs, source: 'chat' }, signal)
		const n = convoImages.length + 1
		convoImages.push({ kind: 'gen', name: meta.name, prompt })
		const sec = (meta.gen_ms / 1000).toFixed(1)
		return {
			ok: true,
			summary: `그림 ${n} · ${meta.width}×${meta.height} · ${sec}초${meta.load_ms ? ` (+로딩 ${Math.round(meta.load_ms / 1000)}초)` : ''}`,
			content: `그림 ${n} 을 그렸다(${meta.width}×${meta.height}, 시드 ${meta.seed}). 사용자 화면에 이미 보인다 — 한두 문장으로만 답하라.`,
			image: meta
		}
	} catch (e) {
		if (signal.aborted) throw e
		const m = e instanceof ImageError || e instanceof LlmUnavailable ? e.message : String((e as Error).message ?? e)
		return { ok: false, summary: m.slice(0, 120), content: `그림 생성 실패: ${m}` }
	}
}
