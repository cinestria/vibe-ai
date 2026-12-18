import { LlmUnavailable, MODEL_ALIAS, forgetReachable, llmBase, markReachable, svcFetch } from './llm-backend'
import type { ImageModel } from '#lib/image-models.ts'

/**
 * 프롬프트 다듬기 — 그림 모델에 넣기 전에 gpu1 Qwen4(Basalt)가 짧은 요청을 자세한 영어 프롬프트로 다시 쓴다.
 *
 * [WHY 2026-12-09] 사용자 «그림 모델에는 따로 생각하는 게 안 나오나?» → 그림 모델은 프롬프트 → 그림 한 번에 간다(생각 단계 없음).
 *   H3·Ming 의 공식 문서가 «Prompt Enhancement»(LLM 이 먼저 프롬프트를 늘려 쓰기)를 권한다 — H3 = MiniMax API(Context-IR),
 *   Ming = Ling/Qwen. 여기선 이미 떠 있는 로컬 Qwen4 로 한다. Chat 탭의 generate_image 도구는 Qwen4 가 프롬프트를 쓰므로 이미 이 단계가 있다.
 * 🔑 그림 속에 쓸 글자는 원문 그대로(번역 금지) 큰따옴표로 남긴다 — 한국어 포스터 글자가 영어로 바뀌면 의도가 틀어진다.
 * 🔑 편집(참조 그림)이면 Qwen4 에게 그림도 보여 준다(비전) — 안 보고 쓰면 무엇을 남기고 바꿀지 지어낸다. 앞 4장만.
 */
const STYLE: Record<ImageModel, string> = {
	qwen: 'Qwen-Image (strong at photorealism and at rendering text, including Korean and Chinese)',
	h3: 'MiniMax-H3-Image (prefers long, precise English descriptions; reference images are named <Picture 1>, <Picture 2>, … in the prompt)',
	h3c: 'MiniMax-H3-Image (prefers long, precise English descriptions; reference images are named <Picture 1>, <Picture 2>, … in the prompt)',
	ming: 'Ming-Image Design (graphic design, posters, illustration; text-to-image only)'
}

function system(model: ImageModel, w: number, h: number, refs: number): string {
	const shape = w / h > 2.2 ? 'an ultra-wide panorama' : w / h > 1.2 ? 'a landscape frame' : h / w > 1.2 ? 'a portrait frame' : 'a square frame'
	const edit =
		refs > 0
			? model === 'h3'
				? `The user attached ${refs} reference image(s), shown to you. This is an EDIT: write an instruction that names each image as <Picture 1>, <Picture 2>, … , states exactly what to change and what must stay identical (identity, pose, layout, colors not mentioned).`
				: `The user attached ${refs} reference image(s), shown to you. This is an EDIT: write an instruction that refers to them as "the first image", "the second image", … , states exactly what to change and what must stay identical.`
			: ''
	return [
		`You are a prompt engineer for the image model ${STYLE[model]}.`,
		`Rewrite the user's request into ONE detailed English prompt for ${shape} of ${w}×${h} pixels.`,
		'Cover: subject, composition and framing, setting, lighting, color palette, medium/style (camera and lens if photographic), mood, fine details.',
		'Keep every concrete detail the user gave and do not add anything that contradicts it. Do not invent extra people, logos or text.',
		'Any text that must appear IN the image stays verbatim in its original language (never translate it) inside double quotes, with its placement and typography.',
		edit,
		'Output only the prompt itself — no preface, no explanation, no markdown, no surrounding quotes. 60–220 words.'
	]
		.filter(Boolean)
		.join('\n')
}

export async function enhancePrompt(
	inp: { prompt: string; model: ImageModel; width: number; height: number; images?: string[] },
	signal: AbortSignal
): Promise<{ prompt: string; ms: number }> {
	const t0 = Date.now()
	const imgs = (inp.images ?? []).slice(0, 4)
	const base = await llmBase()
	let r: Response
	try {
		r = await svcFetch(`${base}/v1/chat/completions`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				model: MODEL_ALIAS,
				stream: false,
				reasoning_effort: 'none',
				max_tokens: 1200,
				temperature: 0.6,
				messages: [
					{ role: 'system', content: system(inp.model, inp.width, inp.height, imgs.length) },
					{
						role: 'user',
						content: imgs.length
							? [{ type: 'text', text: inp.prompt }, ...imgs.map((url) => ({ type: 'image_url', image_url: { url } }))]
							: inp.prompt
					}
				]
			}),
			signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)])
		})
	} catch (e) {
		forgetReachable()
		throw e
	}
	if (!r.ok) throw new LlmUnavailable(`Basalt ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`)
	markReachable()
	const j = (await r.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[] }
	const c = j.choices?.[0]
	if (c?.finish_reason === 'length') throw new Error('다듬은 프롬프트가 길이 상한에 걸렸다(반복 출력 의심) — 다시 해 보거나 다듬기를 끄고')
	const out = cleanup(c?.message?.content ?? '')
	if (out.length < 10) throw new Error('다듬은 프롬프트가 비었다 — 다시 해 보거나 다듬기를 끄고')
	return { prompt: out, ms: Date.now() - t0 }
}

/** 모델이 가끔 붙이는 머리말·마크다운·감싼 따옴표를 걷는다. */
export function cleanup(s: string): string {
	let t = s.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
	t = t.replace(/^```[a-z]*\n?|\n?```$/g, '').trim()
	t = t.replace(/^\**\s*(?:enhanced |final |rewritten )?prompt\s*(?::\s*\**|\**\s*:)\s*/i, '').trim() // «**Prompt:**» · «**Prompt**:» · «Prompt:»
	if (/^"[^"]*"$/.test(t) || /^'[^']*'$/.test(t)) t = t.slice(1, -1).trim()
	return t
}
