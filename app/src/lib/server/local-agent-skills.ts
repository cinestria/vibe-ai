import fs from 'fs';
import path from 'path';
import type { SlashItem } from '#lib/slash-menu.ts';
import { dataDir, targetConfig, targetNames, targetRepo } from './target';

/**
 * 입력창 «/» 목록의 재료 — 세션(bin/qwen-local)이 실제로 보는 스킬·슬래시 명령.
 *
 * [WHY 2026-12-12] 사용자 «입력창에 / 를 입력하면 클로드처럼 쓸 수 있는 스킬 목록이 나왔으면». 지시 글은 `claude -p <글>` 로 그대로 가므로
 *   `/이름 인자` 로 시작하면 세션이 그 스킬·명령을 돈다(docs/wiki/SKILL.md). 목록은 두 갈래:
 *   - 프로젝트 스킬 = 대상 저장소의 스킬 폴더(vibe-ai.json skills.dir) — bin/qwen-local 이 플러그인으로 싣는 바로 그 폴더.
 *     이름 = `<skills.plugin>:<폴더 이름>` · 설명 = SKILL.md 머리말의 description.
 *   - 내장 = 세션이 init 사건에 실어 준 slash_commands(마지막으로 본 것 · <데이터>/slash-seen.json). 아직 본 적이 없으면 아래 BUILTIN.
 */

/** 내장 명령 설명(세션은 이름만 알려 준다) + 세션을 한 번도 안 띄웠을 때의 기본 목록. */
export const BUILTIN: Record<string, string> = {
	compact: '대화 맥락을 요약해 줄인다',
	'code-review': '지금 변경을 검토한다(버그 찾기)',
	simplify: '바뀐 코드를 다듬는다(중복·단순화)',
	'security-review': '지금 변경의 보안 검토',
	review: '풀 리퀘스트 검토',
	verify: '변경이 실제로 도는지 확인한다',
	run: '앱을 띄워 변경을 확인한다',
	init: 'CLAUDE.md 를 새로 만든다',
	loop: '지시를 되풀이해 돌린다',
	dataviz: '차트·시각화 작성 규칙',
	'claude-api': 'Claude API · SDK 참고',
	'update-config': 'settings.json 설정 바꾸기',
	'keybindings-help': '단축키 바꾸기',
	'fewer-permission-prompts': '허용 목록을 만들어 승인 묻기를 줄인다',
	context: '맥락 사용량을 보여 준다',
	cost: '이 세션의 비용 · 사용량'
};

/** SKILL.md 머리말(--- 사이)에서 description · user-invocable 을 읽는다. YAML 전체가 아니라 스킬 머리말에 나오는 모양만:
 *  한 줄 값 · 따옴표 · 접는 블록(> · |) · 들여쓴 이어 쓰기. */
export function parseSkillMd(text: string): { desc: string; hidden: boolean } {
	const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
	if (!m) return { desc: '', hidden: false };
	const kv: Record<string, string> = {};
	let key = '';
	for (const line of m[1].split(/\r?\n/)) {
		const top = /^([\w-]+):\s*(.*)$/.exec(line);
		if (top) {
			key = top[1];
			kv[key] = /^[>|][+-]?$/.test(top[2]) ? '' : top[2];
		} else if (key && /^\s+\S/.test(line)) kv[key] = (kv[key] ? kv[key] + ' ' : '') + line.trim();
	}
	const unq = (s: string) => s.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
	return { desc: unq(kv.description ?? ''), hidden: unq(kv['user-invocable'] ?? '') === 'false' };
}

/** 스킬 폴더의 스킬들(SKILL.md 가 있는 하위 폴더) — 폴더가 없으면 빈 목록. */
export function projectSkills(dir: string, plugin: string): SlashItem[] {
	let names: string[];
	try {
		names = fs.readdirSync(dir).sort();
	} catch {
		return [];
	}
	const out: SlashItem[] = [];
	for (const n of names) {
		let text: string;
		try {
			text = fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8');
		} catch {
			continue;
		}
		const s = parseSkillMd(text);
		if (!s.hidden) out.push({ name: `${plugin}:${n}`, desc: s.desc, kind: 'project' });
	}
	return out;
}

/** 내장 목록 — 세션이 알려 준 이름(있으면) · 없으면 BUILTIN. 프로젝트 스킬(plugins 중 하나가 붙은 것)은 뺀다.
 *  [WHY 2026-12-12] 사용자 «명령이 두개로 나눠지는데 이게 왜 그런거지? <다른 대상 접두어> 는 뭐야?» — slash-seen.json 은 데몬 하나에 하나라
 *  마지막으로 돈 세션의 대상이 남긴다. 지금 대상의 플러그인만 빼면 vibe-ai 대상 목록에 다른 대상 세션이 본 `<그 대상>:*` 가
 *  설명 없는 «내장»으로 섞였다 ⇒ 등록된 모든 대상의 플러그인 이름을 뺀다(사용자 플러그인 명령은 남는다). */
export function builtinItems(seen: string[] | null, plugins: string[]): SlashItem[] {
	const own = (n: string) => plugins.some((p) => n.startsWith(`${p}:`));
	const names = seen?.length ? seen.filter((n) => !own(n)) : Object.keys(BUILTIN);
	return [...new Set(names)].map((name) => ({ name, desc: BUILTIN[name] ?? '', kind: 'builtin' as const }));
}

const seenFile = () => path.join(dataDir(), 'slash-seen.json');

function readSeen(): string[] | null {
	try {
		const v = JSON.parse(fs.readFileSync(seenFile(), 'utf8'));
		return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null;
	} catch {
		return null;
	}
}

/** 세션 init 사건의 slash_commands 를 기억한다(바뀌었을 때만 쓴다). 목록 표시용일 뿐 — 실패해도 턴은 그대로 간다. */
export function recordSeen(list: unknown) {
	if (!Array.isArray(list)) return;
	const names = list.filter((x): x is string => typeof x === 'string' && /^[\w:.-]+$/.test(x)).map((x) => x.replace(/^\//, ''));
	if (!names.length) return;
	try {
		const next = JSON.stringify(names);
		if (JSON.stringify(readSeen()) === next) return;
		fs.mkdirSync(dataDir(), { recursive: true });
		fs.writeFileSync(seenFile(), next);
	} catch {
		/* 표시용 */
	}
}

/** t = 대상 이름(null = 기본 대상) — 프로젝트 스킬은 대상 저장소마다 다르다(한 데몬이 여러 대상을 맡는다). */
export function listSlash(t: string | null): SlashItem[] {
	const { skills } = targetConfig(t);
	return [...projectSkills(path.resolve(targetRepo(t), skills.dir), skills.plugin), ...builtinItems(readSeen(), allPlugins(skills.plugin))];
}

/** 등록된 모든 대상의 스킬 플러그인 이름 — 설정을 못 읽는 대상은 건너뛴다(목록 표시용). */
function allPlugins(cur: string): string[] {
	const out = new Set([cur]);
	for (const n of targetNames()) {
		try {
			out.add(targetConfig(n).skills.plugin);
		} catch {
			/* 표시용 */
		}
	}
	return [...out];
}
