/**
 * 입력창 그림 첨부 — 붙여넣기 · 끌어다 놓기 · 📎 파일 고르기를 한 곳에. gpu1 Chat(/llm)과 Code(/agent)가 같이 쓴다.
 *
 * [WHY 2026-12-09] 사용자 «Chat 에는 이미지 붙여넣기가 되는데 Code 에는 안 되네 — 공통 UI 로». 처리(줄이기 · 올리기 · 상한 · 오류)가
 *   /llm 페이지 안에만 있었다 ⇒ 상태와 처리는 이 클래스, 보이는 부분은 `AttachThumbs.svelte`(미리보기) · `AttachButton.svelte`(📎).
 *   붙여넣기·놓기 이벤트는 페이지가 입력창(또는 그 틀)에 `onpaste={att.onPaste}` 처럼 건다.
 * 그림은 긴 변 1600px · WebP 0.9(못 만들면 JPEG)로 줄여 저장소에 올리고 이름(`upload:<name>`)만 갖는다 — 요청 상한 4.5MB(Vercel Hobby).
 *   올리기에 실패하면 data URL 로 남긴다(로컬에서는 그대로 돈다). 규약 = `#lib/server/llm-uploads`.
 */
const MAX_SIDE = 1600;

async function shrink(f: File): Promise<Blob> {
	const bmp = await createImageBitmap(f);
	const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
	const c = document.createElement('canvas');
	c.width = Math.round(bmp.width * k);
	c.height = Math.round(bmp.height * k);
	const g = c.getContext('2d')!;
	g.fillStyle = '#fff'; // 투명 PNG 가 JPEG 에서 검게 되지 않게
	g.fillRect(0, 0, c.width, c.height);
	g.drawImage(bmp, 0, 0, c.width, c.height);
	bmp.close();
	const enc = (type: string, q: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));
	const w = await enc('image/webp', 0.9);
	// toBlob 은 모르는 형식이면 조용히 PNG 를 준다 — 형식을 보고 고른다.
	if (w?.type === 'image/webp') return w;
	const j = await enc('image/jpeg', 0.9);
	if (!j) throw new Error('그림을 만들지 못했다');
	return j;
}

async function upload(f: File): Promise<string> {
	const b = await shrink(f);
	try {
		const r = await fetch('/api/llm/upload', { method: 'POST', headers: { 'content-type': b.type }, body: b });
		const j = await r.json();
		if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
		return j.ref as string;
	} catch {
		return await new Promise<string>((res, rej) => {
			const fr = new FileReader();
			fr.onload = () => res(String(fr.result));
			fr.onerror = () => rej(fr.error);
			fr.readAsDataURL(b);
		});
	}
}

/** 첨부 표시 주소 — 저장소 이름이면 파일 주소, 옛 대화의 data URL 이면 그대로. */
export const imgSrc = (ref: string) => (ref.startsWith('upload:') ? `/api/llm/upload/${ref.slice(7)}` : ref);

const images = (files: Iterable<File>) => [...files].filter((f) => f.type.startsWith('image/'));

export class ImageAttacher {
	refs = $state<string[]>([]);
	err = $state('');
	dragOver = $state(false);
	/** 올리는 중인 장 수 — 그동안 보내기를 막는다(반쯤 올린 첨부가 빠진 채 나가지 않게). */
	pending = $state(0);

	/**
	 * @param opts.enabled 지금 그림을 받는가(예: 모델이 그림을 못 읽으면 false — 붙여넣기는 글자로 그대로 간다)
	 * @param opts.max 한 번에 붙일 수 있는 장 수
	 * @param opts.after 추가가 끝난 뒤(보통 입력창에 다시 초점)
	 */
	constructor(private opts: { enabled?: () => boolean; max?: number; after?: () => void } = {}) {}

	get on() {
		return this.opts.enabled?.() ?? true;
	}
	get max() {
		return this.opts.max ?? 8;
	}
	get busy() {
		return this.pending > 0;
	}

	async add(files: Iterable<File>) {
		this.err = '';
		for (const f of images(files)) {
			if (this.refs.length + this.pending >= this.max) {
				this.err = `이미지는 한 번에 ${this.max}장까지`;
				break;
			}
			this.pending++;
			try {
				this.refs.push(await upload(f));
			} catch (e) {
				this.err = `이미지를 읽지 못했다: ${f.name} (${(e as Error).message ?? e})`;
			} finally {
				this.pending--;
			}
		}
		this.opts.after?.();
	}
	remove(k: number) {
		this.refs.splice(k, 1);
	}
	/** 보낼 때 — 첨부를 넘겨받고 비운다. */
	take(): string[] {
		const r = [...this.refs];
		this.refs = [];
		this.err = '';
		return r;
	}
	clear() {
		this.refs = [];
		this.err = '';
	}

	// 이벤트 처리기 — 화살표 함수라 `onpaste={att.onPaste}` 로 그대로 건다.
	onPaste = (e: ClipboardEvent) => {
		const files = images(e.clipboardData?.files ?? []);
		if (!files.length || !this.on) return;
		e.preventDefault();
		this.add(files);
	};
	onDragOver = (e: DragEvent) => {
		if (!this.on) return;
		e.preventDefault();
		this.dragOver = true;
	};
	onDragLeave = () => {
		this.dragOver = false;
	};
	onDrop = (e: DragEvent) => {
		this.dragOver = false;
		if (!this.on || !e.dataTransfer?.files.length) return;
		e.preventDefault();
		this.add(e.dataTransfer.files);
	};
}
