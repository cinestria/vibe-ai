// [WHY 2026-12-09] 사용자 «gpu2에도 AI 모델 추가해줘» — 머신 상태 gpu2 카드의 «AI 모델» 칸.
//   gpu1 칸은 그림 서버(`hosts/image/qwen-image-server.py` /models/*)가 같은 박스 localhost 로 모아 주지만, gpu2 에는 Basalt
//   (유닛 `<hosts.gpu2.units>-basalt` · `hosts/gpu2-llm-install`)뿐이라 스튜디오 서버가 직접 모은다: 상태 = Basalt `/v1/status`(조회는 올리지 않는다),
//   올라간 몫 = 잡 대기열이 잰 규약 밖 몫(gpu2 에서 GPU 를 쥔 잡 아닌 프로세스 = Basalt · host_budget 의 unmanaged_gb).
//   🔴 올리기는 잡 대기열 예산 여유 ≥ LOAD_NEED_GB 일 때만 — gpu2 는 배치 잡 주력이라 여유 없이 올리면 잡이 OOM 으로 죽는다
//   (스튜디오 LLM 배분기 `pickLlm` 과 같은 문턱). 예산을 못 읽으면 올리지 않는다.
import { LOAD_NEED_GB, LlmUnavailable, NANO_NEED_GB, NANO_WEIGHTS_GB, forgetReachable, llmBaseOf, nanoControl, nanoStatus, svcFetch } from './llm-backend';
import { hostBudget } from './host-budget';
import { type GpuHost, type HostModel, hostLabel, hostModels } from './machine';

type Row = { id: string; kind?: string; label: string; use: string; state: 'loaded' | 'unloaded' | 'loading' | 'down'; gb: number; need_gb?: number };

// [WHY 2026-12-11] vibe-ai — 예산 = 대상 설정 host_budget 어댑터(host-budget.ts). 예산을 두지 않는 대상이면 여유 무한·규약 밖 몫 모름.
async function schedHost(host: 'gpu2' | 'gpu1') {
	return (await hostBudget(host)) ?? { host, freeGb: Infinity, agentRoomGb: Infinity, limitGb: null, anonGb: null, unmanagedGb: null };
}
const schedGpu2 = () => schedHost('gpu2');

/** 그 호스트에 Basalt 가 올라갈 자리(GB) = 잡 대기열 예산 − 실행 예약 − 규약 밖.
 *  [WHY 2026-12-17] 에이전트 예약(host-budget.ts)은 모델 몫이라 빼지 않는다 — 예약이 꺼져 있으면 잡 여유와 같다. */
export const schedFree = async (host: 'gpu2' | 'gpu1') => (await schedHost(host)).agentRoomGb;

/** Basalt 를 손으로 올리기 전 관문 — 예산 여유 < LOAD_NEED_GB 면 사유를 담아 거절(gpu1 · gpu2 공용).
 *  [WHY 2026-12-09] 사용자 «gpu1 에도 일단 넣어줘» — gpu1 의 올리기 버튼은 그림 서버가 Basalt `/load` 로 그대로 넘겨서
 *  잡이 예산을 채운 상태에서 누르면 ~44GB 가 예산 밖으로 올라갔다. 예산을 못 읽으면 loadSched 가 던진다(= 올리지 않는다). */
export async function assertLlmRoom(host: 'gpu2' | 'gpu1') {
	const free = await schedFree(host);
	if (free < LOAD_NEED_GB)
		throw new LlmUnavailable(`${host} 잡 예산 여유 ${free.toFixed(1)}GB < ${LOAD_NEED_GB}GB — 올리면 잡이 메모리 부족으로 죽을 수 있다`);
}

export async function gpu2Models() {
	const base = await llmBaseOf('llmGpu2');
	const list = hostModels('gpu2');
	const [st, h, nano] = await Promise.all([
		svcFetch(`${base}/v1/status`, { signal: AbortSignal.timeout(8_000) }).then(async (r) => {
			if (!r.ok) throw new Error(`/v1/status → ${r.status}`);
			return r.json();
		}),
		schedGpu2(),
		list.some((m) => m.kind === 'nano') ? nanoStatus('gpu2') : Promise.resolve(null)
	]);
	const state: Row['state'] = st.loading ? 'loading' : st.loaded ? 'loaded' : 'unloaded';
	// [WHY 2026-12-19] 사용자 «머신에 미니(나노)가 없는데» — gpu2 에는 미스트랄 5 나노(따로 띄우는 Basalt · hosts/nano-install gpu2)도 있다.
	//   규약 밖 몫(unmanagedGb)은 GPU 를 쥔 잡 아닌 프로세스 합이라 둘이 같이 올라가 있으면 나노 몫을 빼고 Qwen 에 붙인다.
	//   목록(무엇을 어떤 이름으로 보이나)은 machine.json hosts.gpu2.models — 여기엔 종류(kind)별 상태 읽기만 둔다.
	const nanoGb = nano === 'loaded' || nano === 'loading' ? NANO_WEIGHTS_GB : 0;
	const ram = st.machine?.ram ?? {};
	const row = (m: HostModel): Row =>
		m.kind === 'nano'
			? nanoRow(m, nano ?? 'down')
			: {
					id: m.id,
					kind: m.kind,
					label: m.label,
					use: m.use ?? `채팅 · 로컬 에이전트 — 스튜디오가 ${hostLabel('gpu1')} · ${hostLabel('gpu2')} 에 나눠 보낸다 · 요청 오면 저절로 올라감(잡 예산 여유 ≥ ${LOAD_NEED_GB}GB 일 때만 새로 올린다)`,
					state,
					gb: state === 'loaded' ? Math.max(0, (h.unmanagedGb ?? 0) - nanoGb) : 0,
					need_gb: LOAD_NEED_GB
				};
	return {
		mem_available_gb: Math.max(0, (ram.total_gib ?? 0) - (ram.used_gib ?? 0)),
		mem_total_gb: ram.total_gib ?? 0,
		image_busy: false,
		sched_free_gb: Number.isFinite(h.agentRoomGb) ? h.agentRoomGb : undefined,
		models: list.map(row)
	};
}

/** 나노 한 줄 — 상태 st 는 nanoStatus(h). 꺼짐 · 무게 내림은 둘 다 «내려감». */
function nanoRow(m: HostModel, st: Awaited<ReturnType<typeof nanoStatus>>): Row {
	const on = st === 'loaded' || st === 'loading';
	return {
		id: m.id,
		kind: m.kind,
		label: m.label,
		use: m.use ?? `채팅 · 로컬 에이전트에서 모델로 고를 때만 — 요청 오면 저절로 올라감(자리 ≥ ${NANO_NEED_GB}GB 일 때만) · 15분 쉬면 내려간다`,
		state: on ? st : 'unloaded',
		gb: on ? NANO_WEIGHTS_GB : 0,
		need_gb: NANO_NEED_GB
	};
}

/** [WHY 2026-12-19] 사용자 «스피키에도 나노 설치해줘» — gpu1 칸은 그림 서버가 모은 목록 뒤에 machine.json hosts.gpu1.models(나노)를 붙인다. */
export async function gpu1ExtraModels(): Promise<Row[]> {
	const list = hostModels('gpu1');
	if (!list.length) return [];
	const st = await nanoStatus('gpu1');
	return list.map((m) => nanoRow(m, st));
}

/** 설정 목록(machine.json hosts.<h>.models)의 모델 하나를 올리기 · 내리기 — 그 id 가 없으면 null(gpu1 = 그림 서버 몫). */
export async function configModelControl(h: GpuHost, action: 'load' | 'unload', id: string): Promise<unknown | null> {
	const m = hostModels(h).find((x) => x.id === id);
	if (!m || m.kind !== 'nano') return null;
	return nanoControl(h, action);
}

/** gpu2 모델 올리기 · 내리기 — id 는 machine.json hosts.gpu2.models 의 것. 종류(kind)로 방법을 고른다. */
export async function gpu2Control(action: 'load' | 'unload', id: string) {
	const m = hostModels('gpu2').find((x) => x.id === id);
	if (!m) throw new LlmUnavailable(`${hostLabel('gpu2')} 에 모델 «${id}» 가 없다(machine.json hosts.gpu2.models)`);
	if (m.kind === 'nano') return nanoControl('gpu2', action);
	if (action === 'load') await assertLlmRoom('gpu2');
	const base = await llmBaseOf('llmGpu2');
	const r = await svcFetch(`${base}/${action}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
		signal: AbortSignal.timeout(action === 'load' ? 180_000 : 15_000)
	});
	const j = await r.json().catch(() => ({}));
	forgetReachable('llm'); // 배분기의 상태 캐시를 비운다
	if (!r.ok) throw new Error(`Basalt ${action} 실패(${r.status}): ${JSON.stringify(j).slice(0, 200)}`);
	return j;
}
