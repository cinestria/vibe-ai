// [WHY 2026-12-10] 사용자 «예비호스트로 연결은 해놔» — 머신 상태 mac 카드의 «AI 모델» 칸(gpu-models.ts 의 gpu2 칸과 같은 모양).
//   맥 예비(hosts/mac-llm · oMLX Qwen4 MLX 3bit · 127.0.0.1:18096)는 모델이 하나라 스튜디오 서버가 직접 모은다:
//   상태 = GET /health(2초 · 띄우지 않는다) + GET /api/status(올라간 모델 · 모델 메모리).
//   [WHY 2026-12-11] oMLX 로 바꾸며 크기 출처를 프로세스 RSS → oMLX 의 model_memory_used 로 옮겼다 — MLX 는 가중치를 Metal(GPU) 메모리에
//   두어 RSS 에 잡히지 않는다(실측: RSS 2.8GB · footprint 4.8GB · oMLX 보고 15.0GB · 맥 전체 증가 ≈ 14~16GB).
//   서버가 떠 있어도 10분 쉬면 모델만 내린다(oMLX idle_timeout) ⇒ «올라감» = 모델이 메모리에 있음.
//   조작 = `hosts/mac-llm start|stop`(저장소 루트 · execFile). 🔴 잡 대기열 예산 관문은 없다 — 맥은 배치 잡 주력이 아니라 예비이고,
//   올라가 있는 동안 맥 전체 메모리 34.7/36GB + 스왑(실측)이라 화면의 올리기 버튼이 그 경고를 싣는다. 자동 배분은 맥을 고르지 않는다.
import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { dev } from '$app/env';
import { LlmUnavailable, macUp } from './llm-backend';
import { hostBudget } from './host-budget';
import { machine } from './machine';
import { toolHome } from './target';

type Row = { id: string; label: string; use: string; state: 'loaded' | 'unloaded' | 'loading' | 'down'; gb: number; mem?: string };

/** 맥 예비 모델 id — POST 검증이 이 하나만 받는다. */
export const MAC_MODEL_ID = 'qwen4-llama';
/** hosts/mac-llm 의 프로세스 번호 파일(쓰기 정본 = hosts/mac-llm 의 STATE/server.pid). */
const pidFile = () => path.join(machine().state_dir, 'mac-llm/server.pid'); // 상태 폴더 = ~/.config/vibe-ai/machine.json state_dir

/** oMLX 상태 — 올라간 모델 수 · 모델 메모리(GB). 못 닿으면 null. */
async function macStatus(): Promise<{ loaded: boolean; gb: number } | null> {
	try {
		const r = await fetch('http://127.0.0.1:18096/api/status', { signal: AbortSignal.timeout(2000) });
		if (!r.ok) return null;
		const d = (await r.json()) as { models_loaded?: number; model_memory_used?: number };
		return { loaded: (d.models_loaded ?? 0) > 0, gb: (d.model_memory_used ?? 0) / 1024 ** 3 };
	} catch {
		return null;
	}
}

/** 프로세스 상주 크기(GB) — `ps -o rss=`(KB). oMLX 상태를 못 읽을 때만 쓴다. */
function macRssGb(): number | null {
	let pid: string;
	try {
		pid = fs.readFileSync(pidFile(), 'utf8').trim();
	} catch {
		return null;
	}
	if (!/^\d+$/.test(pid)) return null;
	let out: string;
	try {
		out = execFileSync('ps', ['-o', 'rss=', '-p', pid], { timeout: 10_000, encoding: 'utf8' });
	} catch {
		return null; // 죽은 pid 를 물으면 ps 가 실패한다
	}
	const rss = Number(out.trim());
	return Number.isFinite(rss) && rss > 0 ? rss / 1024 / 1024 : null;
}

export async function macModels() {
	const up = await macUp(); // GET /health 2초 — 띄우지 않는다
	const st = up ? await macStatus() : null;
	const gb = st ? (st.loaded ? st.gb : null) : up ? macRssGb() : null;
	// 메모리 수치는 머신 카드와 같은 출처(잡 대기열의 맥 실측 · vm_stat) — 행이 없으면 0, 예산 여부는 건너뛴다.
	const h = await hostBudget('mac').catch(() => null); // [WHY 2026-12-11] 대상 설정 host_budget 어댑터 — 없거나 못 읽으면 0
	const total = h?.limitGb ?? 0;
	const anon = h?.anonGb ?? 0;
	return {
		mem_available_gb: Math.max(0, total - anon),
		mem_total_gb: total,
		image_busy: false,
		sched_free_gb: h?.freeGb,
		models: [
			{
				id: MAC_MODEL_ID,
				label: 'Qwen4 35B (oMLX · MLX 3bit · 64K)',
				use: '채팅 · 로컬 에이전트 — 예비(읽기 ~1.1k t/s · 생성 ~48 t/s · 메모리 상한 16GB), 작업 호스트에서 «맥»을 고를 때만 쓴다 · 10분 쉬면 모델을 내린다',
				state: up && (st ? st.loaded : true) ? ('loaded' as const) : ('unloaded' as const),
				gb: gb ?? 0,
				mem: gb != null ? `${gb.toFixed(1)} GB` : '—'
			} satisfies Row
		]
	};
}

/** 올리기·내리기 = `hosts/mac-llm start|stop`. start 는 멱등(떠 있으면 바로 끝남 · 안 떠 있으면 기동 후 /health 까지 최대 ~4분). */
export async function macControl(action: 'load' | 'unload') {
	if (!dev) throw new LlmUnavailable('맥 예비(hosts/mac-llm)는 로컬 앱(vite dev)에만 있다');
	const repo = toolHome();
	const args = action === 'load' ? ['start'] : ['stop'];
	const timeout = action === 'load' ? 300_000 : 30_000;
	const out = await new Promise<string>((resolve, reject) => {
		execFile(path.join(repo, 'hosts/mac-llm'), args, { timeout }, (err, stdout, stderr) => {
			const text = `${stdout ?? ''}${stderr ?? ''}`.trim();
			if (err) reject(new Error(text.slice(-400) || (err.killed ? `시간 초과 — mac-llm ${args[0]} 이(가) ${timeout / 1000}초 안에 안 끝나` : err.message)));
			else resolve(text);
		});
	});
	return { output: out.slice(-200) };
}