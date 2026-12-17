// [WHY 2026-12-11] 사용자 «Qwen 이 샌드박스를 뒤진다 — 보안을 높여야 하나». 위험은 샌드박스 탈출이 아니라 «Qwen 이 자기 울타리
//   (실행기·검사기·중계·정책)를 고친 커밋을 사람이 병합 버튼 한 번으로 main 에 넣는 것»이다(검사기·정책은 main 체크아웃의 원본이 돌기 때문에
//   병합 전엔 효과가 없고, 병합하는 순간 효과가 난다). ⇒ 울타리 파일을 바꾼 실행은 병합이 막히고, 사람이 «울타리 검토 완료»를
//   그 커밋(head)에 찍어야 열린다. 정규식 정본 = .local_llm/settings.json merge.control_plane_re(Qwen 은 쓰기 거부 · 바꾸면 그 자체가 울타리 변경).
import fs from 'fs';
import path from 'path';

/** 정책 파일의 울타리 정규식. 못 읽으면 예외 — 조용히 «울타리 없음»으로 떨어지면 관문이 사라진다. */
export function controlPlaneRe(configDir: string): RegExp {
	// [WHY 2026-12-11] vibe-ai — 정책은 대상 설정 폴더(VIBE_AI_TARGET_CONFIG)의 settings.json.
	const d = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8')) as { merge?: { control_plane_re?: string } };
	const src = d.merge?.control_plane_re;
	if (!src) throw new Error(`${configDir}/settings.json merge.control_plane_re 가 없다 — 울타리 관문을 열 수 없다`);
	return new RegExp(src);
}

/** 바뀐 파일 중 울타리 파일. */
export function controlPlaneHits(files: string[], re: RegExp): string[] {
	return [...new Set(files.filter((f) => re.test(f)))].sort();
}

/** 병합 가능? — 울타리 파일이 없거나, 지금 head 에 사람이 검토 완료를 찍었을 때만. */
export function controlGate(hits: string[], head: string | undefined, reviewedHead: string | undefined): { ok: boolean; reason?: string } {
	if (!hits.length) return { ok: true };
	if (head && reviewedHead === head) return { ok: true };
	return {
		ok: false,
		reason: `울타리 파일을 바꾼 실행이다(${hits.slice(0, 6).join(' · ')}${hits.length > 6 ? ` 외 ${hits.length - 6}` : ''}) — Claude 검토 뒤 «울타리 검토 완료»를 눌러야 병합된다${reviewedHead ? ' (검토한 뒤 커밋이 바뀌었다 — 다시 검토)' : ''}`
	};
}
