// [WHY 2026-12-09] 사용자 «미니맥스 h3 image 와 ming image 0.2 도 설치해서 이미지 모델 선택해서 생성».
//   gpu1 그림 서버(hosts/image/qwen-image-server.py)가 받는 model 값과 화면 표시를 한 곳에 둔다 — 서버(`#lib/server/image-backend`)와
//   화면(/image)이 같이 읽는다. 서버의 MODELS 와 id·maxRefs 를 맞춘다(서버도 상한을 검사한다).
export const IMAGE_MODELS = [
	{ id: 'qwen', label: 'Qwen-Image 2.1 Turbo', short: 'Qwen', maxRefs: 10, load: '1~3분', note: '7B · 8단계 · 빠름 · 편집', license: 'Qwen Research License(비상업)' },
	{
		id: 'h3',
		label: 'MiniMax-H3-Image',
		short: 'H3',
		maxRefs: 16,
		load: '3~6분',
		note: '33B(int8) · 6단계 · 고품질 · 편집 · 자세한 영어 프롬프트',
		license: 'MiniMax-H3-Image Community License(매출 100만 달러↑·제3자 호스팅은 허가 필요)'
	},
	{ id: 'ming', label: 'Ming-Image 0.2 Design', short: 'Ming', maxRefs: 0, load: '1~3분', note: '6B · 12단계 · 디자인·글자 · 편집 없음', license: 'MIT' }
] as const;

export type ImageModel = (typeof IMAGE_MODELS)[number]['id'];
export type ImageModelInfo = (typeof IMAGE_MODELS)[number];
export const DEFAULT_IMAGE_MODEL: ImageModel = 'qwen';
export const isImageModel = (x: unknown): x is ImageModel => IMAGE_MODELS.some((m) => m.id === x);
/** 옛 기록(model 없음) = qwen */
export const imageModelInfo = (id: string | undefined): ImageModelInfo => IMAGE_MODELS.find((m) => m.id === id) ?? IMAGE_MODELS[0];
