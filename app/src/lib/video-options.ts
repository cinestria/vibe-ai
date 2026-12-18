// [WHY 2026-12-18] 사용자 «Vibe-Ai 에 Video 탭을 만들어서 영상 생성» — gpu1 그림 서버의 /video/*(MiniMax-H3 FL2VA · ComfyUI)가 받는 값을
//   화면(/video)과 서버(`#lib/server/video-backend`)가 같이 읽는다. 서버 쪽 정본 = hosts/image/qwen-image-server.py 의 VideoReq.
export const VIDEO_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;
export const VIDEO_QUALITIES = [
	{ id: '480p', label: '480p · 빠름(864×480 2초 ≈ 100초)' },
	{ id: '768p', label: '768p · H3 기본 · 느림' }
] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number];
export type VideoQuality = (typeof VIDEO_QUALITIES)[number]['id'];
export const VIDEO_SECONDS = { min: 1, max: 15, def: 5 };
export const VIDEO_STEPS = { min: 4, max: 50, def: 20 };

/** 만들 때 고른 값 — 저장본 .json 에도 그대로 남는다(같은 영상을 다시 뽑으려면 필요하다). */
export type VideoParams = {
	prompt: string;
	aspect: VideoAspect;
	quality: VideoQuality;
	seconds: number;
	steps: number;
	turbo: boolean;
	lora: string | null;
	lora_strength: number;
	seed: number | null;
};

export type VideoMeta = Omit<VideoParams, 'seed'> & {
	name: string;
	seed: number;
	width: number;
	height: number;
	frames: number;
	first_frame: boolean;
	gen_ms: number;
	load_ms: number;
	at: string;
};

export const isAspect = (x: unknown): x is VideoAspect => VIDEO_ASPECTS.includes(x as VideoAspect);
export const isQuality = (x: unknown): x is VideoQuality => VIDEO_QUALITIES.some((q) => q.id === x);

/** 요청 몸을 검사해 VideoParams 로 — 틀리면 사유 문자열. */
export function parseVideoParams(b: Record<string, unknown>): VideoParams | string {
	const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
	if (!prompt) return '프롬프트가 비었다';
	if (prompt.length > 20000) return '프롬프트가 너무 길다(2만 자까지)';
	if (!isAspect(b.aspect)) return `모르는 비율: ${String(b.aspect)}`;
	if (!isQuality(b.quality)) return `모르는 화질: ${String(b.quality)}`;
	const seconds = Number(b.seconds);
	if (!(seconds >= VIDEO_SECONDS.min && seconds <= VIDEO_SECONDS.max)) return `길이는 ${VIDEO_SECONDS.min}~${VIDEO_SECONDS.max}초`;
	const steps = Math.round(Number(b.steps));
	if (!(steps >= VIDEO_STEPS.min && steps <= VIDEO_STEPS.max)) return `단계는 ${VIDEO_STEPS.min}~${VIDEO_STEPS.max}`;
	const lora = typeof b.lora === 'string' && b.lora ? b.lora : null;
	if (lora && !/^[\w.-]+\.safetensors$/.test(lora)) return `LoRA 이름이 이상하다: ${lora}`;
	const ls = b.lora_strength == null ? 0.8 : Number(b.lora_strength);
	if (!(ls >= 0 && ls <= 2)) return 'LoRA 강도는 0~2';
	const seed = b.seed === null || b.seed === undefined || b.seed === '' ? null : Number(b.seed);
	if (seed !== null && !(Number.isInteger(seed) && seed >= 0)) return '시드는 0 이상의 정수';
	return { prompt, aspect: b.aspect, quality: b.quality, seconds, steps, turbo: b.turbo === true, lora, lora_strength: ls, seed };
}
