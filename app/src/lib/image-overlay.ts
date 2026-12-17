/**
 * 이미지 번역의 «덮어쓰기» — 원본 그림 위에 글 상자마다 배경을 덮고 번역문을 실제 글꼴로 써 넣는다(브라우저 캔버스).
 *
 * [WHY 2026-12-09] 글자를 그림 모델(Qwen-Image)에 그리게 하면 긴 글·만화에서 위치가 어긋나고 글자가 뭉개진다(실측) ⇒
 *   위치는 Qwen4 가 준 상자 좌표(0~1000 정규화)로 고정하고, 글은 캔버스가 쓴다.
 * 상자 조이기(refine): 모델 상자는 약간 헐겁다(IoU 0.74~0.87) — 상자를 조금 넓힌 테두리 띠의 중앙값 = 배경색, 배경과 먼 픽셀 = 글자로 보고
 *   글자 픽셀의 범위로 지울 칸을, 그 중앙값으로 글자색을 정한다. 테두리 띠가 고르지 않으면(사진 위 글) «복잡한 배경» 표시 →
 *   색 채우기 대신 AI 지우기(글자만 지운 판)를 권한다.
 */

export type Box = [number, number, number, number] // 0~1000 정규화
export type Block = { box: Box; text: string; tr: string; on: boolean }
export type Rect = { x: number; y: number; w: number; h: number }
export type Fitted = { erase: Rect; area: Rect; bg: RGB; fg: RGB; complex: boolean; inkLine: number }
export type Opts = { font: 'sans' | 'serif'; bold: boolean; align: 'auto' | 'left' | 'center'; clean: CanvasImageSource | null }
type RGB = [number, number, number]

const FONTS = {
	sans: '"Apple SD Gothic Neo", "Pretendard", "Noto Sans KR", "Malgun Gothic", sans-serif',
	serif: '"AppleMyungjo", "Noto Serif KR", "Batang", serif'
}

const dist = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const median = (xs: number[]) => {
	if (!xs.length) return 0
	const s = [...xs].sort((a, b) => a - b)
	return s[s.length >> 1]
}
const medianRGB = (px: RGB[]): RGB => [median(px.map((p) => p[0])), median(px.map((p) => p[1])), median(px.map((p) => p[2]))]

export function toPx(b: Box, W: number, H: number): Rect {
	const x = (b[0] * W) / 1000
	const y = (b[1] * H) / 1000
	return { x, y, w: ((b[2] - b[0]) * W) / 1000, h: ((b[3] - b[1]) * H) / 1000 }
}

/**
 * 상자 하나를 원본 픽셀로 조인다. data = 원본 전체 ImageData.
 * [WHY 2026-12-09] 모델 상자 크기는 매번 다르다(실측: 같은 말풍선이 글자만 감싼 상자 ↔ 말풍선 테두리까지 감싼 상자) ⇒ 테두리 띠로 배경을
 *   재면 말풍선 선·그림이 섞인다. 상자 안 «잉크 덩어리»(연결 성분)를 찾고, 상자 가장자리에 닿으면서 길쭉한 덩어리(말풍선 선 · 그림 선)는
 *   버린 뒤 남은 글자 크기 덩어리의 범위 = 지울 칸. 배경·복잡도는 그 칸의 테두리 띠로 잰다(말풍선 안쪽이면 고르다).
 */
export function refine(box: Box, data: ImageData): Fitted {
	const { width: W, height: H, data: d } = data
	const r = toPx(box, W, H)
	const pad = Math.min(16, Math.max(3, Math.round(Math.min(r.w, r.h) * 0.06)))
	// [WHY 2026-12-09] 모델 상자가 줄 끝 글자를 빠뜨린다(실측: «YOU WHAT?!» 의 «!» 가 상자 오른쪽 밖에 남았다) ⇒ 좌우는 넉넉히 보고,
	//   3) 에서 «글줄 옆에 한 글자 간격 안으로 붙은 글자 크기 덩어리»만 끌어들인다(표 옆 칸처럼 멀리 떨어진 글은 안 들어온다).
	const padX = Math.min(72, Math.max(pad, Math.round(r.h * 0.5)))
	const x0 = Math.max(0, Math.floor(r.x - padX))
	const y0 = Math.max(0, Math.floor(r.y - pad))
	const x1 = Math.min(W - 1, Math.ceil(r.x + r.w + padX))
	const y1 = Math.min(H - 1, Math.ceil(r.y + r.h + pad))
	const at = (x: number, y: number): RGB => {
		const i = (y * W + x) * 4
		return [d[i], d[i + 1], d[i + 2]]
	}
	// 격자(큰 상자는 듬성듬성) 위에서 계산한다
	const st = Math.max(1, Math.round(Math.sqrt(((x1 - x0) * (y1 - y0)) / 160_000)))
	const gw = Math.floor((x1 - x0) / st) + 1
	const gh = Math.floor((y1 - y0) / st) + 1
	const px: RGB[] = new Array(gw * gh)
	for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) px[j * gw + i] = at(x0 + i * st, y0 + j * st)
	// 모델 상자(격자 좌표)
	const bx0 = (r.x - x0) / st, by0 = (r.y - y0) / st, bx1 = (r.x + r.w - x0) / st, by1 = (r.y + r.h - y0) / st

	// 1) 상자 안 배경 = 중앙값(글자는 상자 안에서도 소수다)
	const inBox: RGB[] = []
	for (let j = Math.max(0, Math.floor(by0)); j < Math.min(gh, by1); j++)
		for (let i = Math.max(0, Math.floor(bx0)); i < Math.min(gw, bx1); i += 2) inBox.push(px[j * gw + i])
	const bg0 = medianRGB(inBox.length ? inBox : px)
	const T = 60
	const ink = new Uint8Array(gw * gh)
	for (let k = 0; k < px.length; k++) ink[k] = dist(px[k], bg0) > T ? 1 : 0

	// 2) 잉크 연결 성분 — 둘레 가장자리에 닿고 길쭉하면(모델 상자 폭·높이의 45% 넘게) 말풍선 선·그림 선으로 보고 버린다
	type Comp = { ks: number[]; x0: number; y0: number; x1: number; y1: number; long: boolean; edge: boolean }
	const lab = new Int32Array(gw * gh).fill(-1)
	const comps: Comp[] = []
	const stack: number[] = []
	const bw = bx1 - bx0, bh = by1 - by0
	for (let k0 = 0; k0 < ink.length; k0++) {
		if (!ink[k0] || lab[k0] >= 0) continue
		const c: Comp = { ks: [], x0: gw, y0: gh, x1: -1, y1: -1, long: false, edge: false }
		stack.push(k0)
		lab[k0] = comps.length
		while (stack.length) {
			const k = stack.pop()!
			c.ks.push(k)
			const i = k % gw, j = (k / gw) | 0
			if (i < c.x0) c.x0 = i
			if (i > c.x1) c.x1 = i
			if (j < c.y0) c.y0 = j
			if (j > c.y1) c.y1 = j
			if (i === 0 || j === 0 || i === gw - 1 || j === gh - 1) c.edge = true
			for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const ni = i + di, nj = j + dj
				if (ni < 0 || nj < 0 || ni >= gw || nj >= gh) continue
				const nk = nj * gw + ni
				if (ink[nk] && lab[nk] < 0) {
					lab[nk] = comps.length
					stack.push(nk)
				}
			}
		}
		const big = c.x1 - c.x0 + 1 > bw * 0.45 || c.y1 - c.y0 + 1 > bh * 0.45
		// 테두리에 닿거나, 속이 빈 고리(말풍선 테두리 = 채움 밀도 < 0.1; 굵은 글자 한 자는 0.2~0.5)면 선으로 본다
		const fill = c.ks.length / ((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1))
		c.long = big && (c.edge || fill < 0.1)
		comps.push(c)
	}

	// 3) 씨앗 = 중심이 모델 상자 안인 글자 덩어리 → 줄 높이 → 옆에 붙은 글자 끌어들이기
	const inSet = new Uint8Array(comps.length)
	let ex0 = gw, ey0 = gh, ex1 = -1, ey1 = -1
	const take = (n: number) => {
		const c = comps[n]
		inSet[n] = 1
		ex0 = Math.min(ex0, c.x0); ey0 = Math.min(ey0, c.y0); ex1 = Math.max(ex1, c.x1); ey1 = Math.max(ey1, c.y1)
	}
	// 씨앗도 글자꼴이어야 한다 — 모델 상자가 말풍선 전체를 감싸면 들쭉날쭉한 테두리 조각(찾는 칸 테두리에 닿거나 속이 빈)이
	//   상자 안에 들어와 지울 칸이 말풍선 밖까지 번졌다(실측). 키가 씨앗 중앙값과 동떨어진 조각도 뺀다.
	const fillOf = (c: Comp) => c.ks.length / ((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1))
	const cand = comps
		.map((c, n) => ({ c, n }))
		.filter(({ c }) => {
			const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2
			return !c.long && cx >= bx0 && cx <= bx1 && cy >= by0 && cy <= by1
		})
	const glyph = cand.filter(({ c }) => !c.edge && fillOf(c) >= 0.15)
	// 키 중앙값은 픽셀 수로 가중한다 — 상자 안에 그림 빗금·스크린톤 점이 많으면 단순 중앙값이 점 크기(3px)로 끌려갔다(실측).
	const byH = glyph.map(({ c }) => ({ h: c.y1 - c.y0 + 1, w: c.ks.length })).sort((a, b) => a.h - b.h)
	const half = byH.reduce((t, x) => t + x.w, 0) / 2
	let acc = 0, hMed = 0
	for (const x of byH) if ((acc += x.w) >= half) { hMed = x.h; break }
	const seeds = glyph.filter(({ c }) => {
		const h = c.y1 - c.y0 + 1
		return h >= hMed * 0.4 && h <= hMed * 1.8
	})
	for (const { n } of seeds.length ? seeds : cand) take(n)
	const rows = new Uint8Array(gh)
	const markRows = () => {
		rows.fill(0)
		comps.forEach((c, n) => { if (inSet[n]) for (let j = c.y0; j <= c.y1; j++) rows[j] = 1 })
	}
	markRows()
	let runs = 0, runRows = 0
	for (let j = 0; j < gh; j++) if (rows[j]) {
		runRows++
		if (!j || !rows[j - 1]) runs++
	}
	const lineG = runs ? runRows / runs : 0 // 격자 단위 줄 높이
	if (lineG) {
		// 끌어들이는 건 글자꼴 덩어리뿐 — 키가 줄 높이와 비슷하고(0.3~1.6배) 속이 찬(밀도 ≥ 0.2) 것, 씨앗 범위에서 1.5줄 안.
		//   실측: 조건 없이 사슬로 끌어들이니 말풍선 가시(찾는 칸 테두리에 걸린 조각)·집중선까지 딸려 와 지울 칸이 두 배가 됐다 ⇒ 테두리에 닿는 조각도 뺀다.
		const sx0 = ex0 - lineG * 1.5, sx1 = ex1 + lineG * 1.5
		for (let changed = true; changed; ) {
			changed = false
			comps.forEach((c, n) => {
				const ch = c.y1 - c.y0 + 1
				const fill = c.ks.length / ((c.x1 - c.x0 + 1) * ch)
				if (inSet[n] || c.long || c.edge || ch > lineG * 1.6 || fill < 0.2 || c.x0 < sx0 || c.x1 > sx1) return
				const vOver = c.y0 <= ey1 && c.y1 >= ey0
				const gap = Math.max(c.x0 - ex1, ex0 - c.x1)
				if (ch < lineG * 0.3) return // 작은 조각은 아래에서 한 번만(사슬 금지 — 점을 징검다리로 말풍선 가시까지 번졌다, 실측)
				if (vOver && gap <= Math.max(2, lineG * 0.8)) {
					take(n)
					changed = true
				}
			})
		}
	}
	// 작은 조각(마침표·쉼표·말줄임표) = 글줄 높이 안쪽, 반 글자 간격 안인 것만, 범위를 넓힌 뒤 다음 조각의 기준으로는 안 쓴다
	if (lineG) {
		const [fx0, fy0, fx1, fy1] = [ex0, ey0, ex1, ey1]
		comps.forEach((c, n) => {
			const ch = c.y1 - c.y0 + 1
			// 마침표 크기 이상만(1~3px 스크린톤 티끌이 들어와 칸이 옆으로 번졌다, 실측)
			if (inSet[n] || c.edge || ch >= lineG * 0.3 || c.ks.length < Math.max(4, (lineG * 0.1) ** 2)) return
			const gap = Math.max(c.x0 - fx1, fx0 - c.x1)
			if (c.y0 >= fy0 - 2 && c.y1 <= fy1 + lineG * 0.25 && gap <= Math.max(2, lineG * 0.5)) take(n)
		})
	}
	const inkPx: RGB[] = []
	comps.forEach((c, n) => { if (inSet[n]) for (const k of c.ks) if (inkPx.length < 4000) inkPx.push(px[k]) })

	const g = 2 + st
	let erase: Rect
	let inkLine = 0
	if (ex1 >= 0) {
		const qx0 = Math.max(0, x0 + ex0 * st - g), qy0 = Math.max(0, y0 + ey0 * st - g)
		const qx1 = Math.min(W, x0 + ex1 * st + g + st), qy1 = Math.min(H, y0 + ey1 * st + g + st)
		erase = { x: qx0, y: qy0, w: qx1 - qx0, h: qy1 - qy0 }
		inkLine = lineG * st
	} else erase = { x: r.x, y: r.y, w: r.w, h: r.h }

	// 4) 배경·복잡도 = 지울 칸 바로 바깥 띠(2px)
	const ring: RGB[] = []
	const rx0 = Math.max(0, Math.floor(erase.x) - 2), ry0 = Math.max(0, Math.floor(erase.y) - 2)
	const rx1 = Math.min(W - 1, Math.ceil(erase.x + erase.w) + 1), ry1 = Math.min(H - 1, Math.ceil(erase.y + erase.h) + 1)
	const rs = Math.max(1, Math.round((rx1 - rx0 + ry1 - ry0) / 400))
	for (let x = rx0; x <= rx1; x += rs) ring.push(at(x, ry0), at(x, ry1))
	for (let y = ry0; y <= ry1; y += rs) ring.push(at(rx0, y), at(rx1, y))
	const bg = medianRGB(ring)
	const spread = median(ring.map((p) => dist(p, bg)))
	// 실측(만화 한 쪽): 말풍선 안 글자 띠 ≈ 0 ↔ 그림 위 효과음은 선·스크린톤을 가로지른다 ⇒ 0.08 문턱
	const ringInk = ring.filter((p) => dist(p, bg) > 48).length / ring.length
	const complex = spread > 18 || ringInk > 0.08

	let fg = inkPx.length ? medianRGB(inkPx) : ([0, 0, 0] as RGB)
	const lum = (c: RGB) => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114
	// [WHY 2026-12-09] 글자 픽셀 중앙값은 안티앨리어싱·스크린톤이 섞여 회색이 된다(만화 효과음 → 회색 «쾅!», 실측) ⇒ 무채색이면 검정/흰색으로 민다.
	const achrom = Math.max(...fg) - Math.min(...fg) < 40
	if (dist(fg, bg) < 80 || achrom) fg = lum(fg) < lum(bg) ? [17, 17, 17] : [250, 250, 250]
	// 쓸 칸 = 지울 칸을 기준으로 하되, 모델 상자가 그 안쪽 여백(말풍선 안)을 더 주면 조금 넓혀 쓴다 — 모델 상자 전체는 쓰지 않는다
	//   (말풍선 테두리까지 감싼 상자로 쓰면 글자가 선 위로 나간다).
	const grow = (a: number, b: number) => Math.max(0, Math.min(a, b))
	const lx = grow(erase.x - r.x, erase.w * 0.15), rx = grow(r.x + r.w - (erase.x + erase.w), erase.w * 0.15)
	const ty = grow(erase.y - r.y, erase.h * 0.15), by = grow(r.y + r.h - (erase.y + erase.h), erase.h * 0.15)
	const areaRect = { x: erase.x - lx, y: erase.y - ty, w: erase.w + lx + rx, h: erase.h + ty + by }
	return { erase, area: areaRect, bg, fg, complex, inkLine }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, w: number, breakWords = true): string[] {
	const lines: string[] = []
	for (const para of text.split('\n')) {
		let cur = ''
		for (const word of para.split(/(\s+)/)) {
			if (!word) continue
			const tryLine = cur + word
			if (ctx.measureText(tryLine.trimEnd()).width <= w) {
				cur = tryLine
				continue
			}
			if (cur.trim()) lines.push(cur.trim())
			cur = ''
			if (!breakWords) {
				cur = word.trimStart()
				continue
			}
			// 한 낱말이 칸보다 길면 글자 단위로 자른다(한글·일본어는 띄어쓰기가 드물다)
			for (const ch of word.trimStart()) {
				if (ctx.measureText(cur + ch).width > w && cur) {
					lines.push(cur)
					cur = ''
				}
				cur += ch
			}
		}
		if (cur.trim()) lines.push(cur.trim())
	}
	return lines
}

/** 칸에 들어가는 가장 큰 글꼴 크기와 줄들. floor 보다 작아져야 들어가면 floor 로 쓰고 칸 밖으로 조금 넘친다. */
function fit(ctx: CanvasRenderingContext2D, text: string, rect: Rect, family: string, weight: string, cap: number, floor: number) {
	const LH = 1.22
	const search = (breakWords: boolean) => {
		let lo = 6, hi = Math.max(6, Math.min(cap, rect.h)), best = { size: 0, lines: [text] }
		for (let k = 0; k < 14; k++) {
			const mid = (lo + hi) / 2
			ctx.font = `${weight} ${mid}px ${family}`
			const lines = wrap(ctx, text, rect.w, breakWords)
			const ok = lines.length * mid * LH <= rect.h && lines.every((l) => ctx.measureText(l).width <= rect.w)
			if (ok) {
				best = { size: mid, lines }
				lo = mid
			} else hi = mid
		}
		return best
	}
	// [WHY 2026-12-09] 글자 단위로 자르면 더 큰 글씨가 들어가도 «쨍그/랑!» 처럼 낱말이 쪼개졌다(실측) ⇒ 띄어쓰기에서만 자른 크기가
	//   글자 단위 크기의 70% 이상이면 그쪽을 쓴다.
	const byWord = search(false)
	const byChar = search(true)
	let best = byWord.size >= byChar.size * 0.7 && byWord.size > 0 ? byWord : byChar
	if (!best.size) best = { size: 6, lines: [text] }
	// [WHY 2026-12-09] 좁은 표 머리 칸(원문 ~9px 세 줄)에 한글을 맞추다 5px 로 줄어 못 읽었다(실측) — 원문 글자 높이의 90% 아래로는 안 줄인다.
	if (best.size < floor) {
		ctx.font = `${weight} ${floor}px ${family}`
		best = { size: floor, lines: wrap(ctx, text, rect.w) }
	}
	return { ...best, lh: best.size * LH }
}

export function render(ctx: CanvasRenderingContext2D, img: CanvasImageSource, W: number, H: number, blocks: Block[], fitted: Fitted[], o: Opts) {
	ctx.clearRect(0, 0, W, H)
	ctx.drawImage(img, 0, 0, W, H)
	const family = FONTS[o.font]
	const weight = o.bold ? '700' : '500'
	blocks.forEach((b, i) => {
		const f = fitted[i]
		if (!b.on || !f) return
		const e = f.erase
		// [WHY 2026-12-09] 그림 위 효과음(«BAM!»)을 배경색으로 덮으니 인물 몸통까지 흰 사각형으로 지워졌다(실측) ⇒ 배경이 고르지 않은
		//   덩어리는 색 채우기를 하지 않고 번역문만 흰 테두리로 얹는다(그림 보존). 원문까지 지우려면 AI 지우기.
		const overlayOnly = !o.clean && f.complex
		if (o.clean) ctx.drawImage(o.clean, e.x, e.y, e.w, e.h, e.x, e.y, e.w, e.h)
		else if (!overlayOnly) {
			ctx.fillStyle = `rgb(${f.bg.join(',')})`
			ctx.fillRect(e.x, e.y, e.w, e.h)
		}
		const inner = Math.max(1, Math.min(f.area.w, f.area.h) * 0.04)
		const rect = { x: f.area.x + inner, y: f.area.y + inner, w: f.area.w - 2 * inner, h: f.area.h - 2 * inner }
		// 원문 글자 높이의 ~1.3배를 넘지 않게(짧은 번역문이 칸을 꽉 채우는 거대 글씨가 되지 않게)
		const cap = f.inkLine ? f.inkLine * 1.3 : rect.h
		const floor = Math.min(cap, Math.max(8, f.inkLine * 0.9))
		const { size, lines, lh } = fit(ctx, b.tr, rect, family, weight, cap, floor)
		const align = o.align === 'auto' ? (b.tr.length > 40 && rect.w > W * 0.35 ? 'left' : 'center') : o.align
		ctx.font = `${weight} ${size}px ${family}`
		ctx.fillStyle = `rgb(${f.fg.join(',')})`
		ctx.textBaseline = 'middle'
		ctx.textAlign = align
		const total = lines.length * lh
		const top = align === 'left' && total <= rect.h ? rect.y : rect.y + (rect.h - total) / 2
		// 칸 밖으로 넘치면 넘친 만큼도 배경으로 덮는다(원문 위에 겹쳐 쓰지 않게)
		if (total > rect.h && !o.clean && !overlayOnly) {
			ctx.fillStyle = `rgb(${f.bg.join(',')})`
			ctx.fillRect(rect.x, top, rect.w, total)
		}
		const x = align === 'left' ? rect.x : rect.x + rect.w / 2
		if (overlayOnly) {
			const lum = f.fg[0] * 0.299 + f.fg[1] * 0.587 + f.fg[2] * 0.114
			ctx.strokeStyle = lum > 128 ? '#000' : '#fff'
			ctx.lineWidth = Math.max(2, size * 0.18)
			ctx.lineJoin = 'round'
			lines.forEach((l, k) => ctx.strokeText(l, x, top + lh * (k + 0.5)))
		}
		lines.forEach((l, k) => ctx.fillText(l, x, top + lh * (k + 0.5)))
	})
}
