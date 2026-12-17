// [WHY 2026-12-12] 사용자 «머신에 gpu1 gpu2 되어 있는 걸 settings 에서 이름을 바꿔줘» — 코드는 역할 이름(gpu1 · gpu2)만 쓰고,
//   화면에 보일 이름은 ~/.config/vibe-ai/machine.json 의 hosts.<역할>.label 이다. 서버가 루트 레이아웃 데이터(hostNames)로 실어 주고 화면은 여기서 읽는다.
//   이름표가 없으면(레이아웃 밖 · 설정 없음) 역할 이름 그대로.
import { page } from '$app/state';

/** 역할 이름(gpu1 · gpu2) → 화면 이름. 그 밖의 값(mac · auto …)은 그대로. */
export function hostName(h: string): string {
	const n = (page.data as { hostNames?: Record<string, string> } | undefined)?.hostNames;
	return n?.[h] ?? h;
}
