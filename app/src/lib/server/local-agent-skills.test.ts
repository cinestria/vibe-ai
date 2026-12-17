import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { builtinItems, parseSkillMd, projectSkills } from './local-agent-skills';
import { filterSlash, slashQuery } from '#lib/slash-menu.ts';

describe('parseSkillMd', () => {
	it('한 줄 · 따옴표 · 접는 블록 · 이어 쓰기', () => {
		expect(parseSkillMd('---\nname: a\ndescription: 위키를 고친다\n---\n본문').desc).toBe('위키를 고친다');
		expect(parseSkillMd('---\ndescription: "따옴표: 안"\n---').desc).toBe('따옴표: 안');
		expect(parseSkillMd('---\ndescription: >\n  첫 줄\n  둘째 줄\nname: a\n---').desc).toBe('첫 줄 둘째 줄');
		expect(parseSkillMd('---\ndescription: 첫 줄\n  이어서\n---').desc).toBe('첫 줄 이어서');
	});
	it('머리말이 없으면 빈 설명 · user-invocable: false 는 숨김', () => {
		expect(parseSkillMd('# 제목')).toEqual({ desc: '', hidden: false });
		expect(parseSkillMd('---\nuser-invocable: false\n---').hidden).toBe(true);
	});
});

describe('projectSkills', () => {
	it('SKILL.md 가 있는 폴더만 · 플러그인 이름을 붙인다 · 폴더가 없으면 빈 목록', () => {
		const d = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
		fs.mkdirSync(path.join(d, 'b-wiki'));
		fs.writeFileSync(path.join(d, 'b-wiki/SKILL.md'), '---\ndescription: 위키\n---');
		fs.mkdirSync(path.join(d, 'a-hidden'));
		fs.writeFileSync(path.join(d, 'a-hidden/SKILL.md'), '---\nuser-invocable: false\n---');
		fs.mkdirSync(path.join(d, 'empty'));
		fs.writeFileSync(path.join(d, 'README.md'), 'x');
		expect(projectSkills(d, 'demo')).toEqual([{ name: 'demo:b-wiki', desc: '위키', kind: 'project' }]);
		expect(projectSkills(path.join(d, 'none'), 'demo')).toEqual([]);
	});
});

describe('builtinItems', () => {
	it('본 적이 없으면 기본 목록 · 있으면 세션이 알려 준 것에서 프로젝트 스킬을 뺀다', () => {
		expect(builtinItems(null, ['demo']).map((x) => x.name)).toContain('compact');
		const got = builtinItems(['compact', 'demo:refactor-wiki', 'zzz'], ['demo']);
		expect(got.map((x) => x.name)).toEqual(['compact', 'zzz']);
		expect(got[0].desc).not.toBe('');
		expect(got[1].desc).toBe('');
	});
	it('다른 대상 세션이 남긴 목록이어도 모든 대상의 스킬을 뺀다 · 사용자 플러그인 명령은 남긴다', () => {
		const seen = ['compact', 'demo:digest-archive-notes', 'vibe-ai:digest-archive-notes', 'cloudflare:wrangler'];
		expect(builtinItems(seen, ['vibe-ai', 'demo']).map((x) => x.name)).toEqual(['compact', 'cloudflare:wrangler']);
	});
});

describe('slash-menu', () => {
	const items = [
		{ name: 'demo:refactor-wiki', desc: '위키 정리', kind: 'project' as const },
		{ name: 'compact', desc: '맥락 줄이기', kind: 'builtin' as const },
		{ name: 'code-review', desc: '검토', kind: 'builtin' as const }
	];
	it('«/» 로 시작하고 빈칸이 없을 때만 띄운다', () => {
		expect(slashQuery('/')).toBe('');
		expect(slashQuery('/demo:re')).toBe('demo:re');
		expect(slashQuery('/compact ')).toBeNull();
		expect(slashQuery('글 /x')).toBeNull();
		expect(slashQuery('')).toBeNull();
	});
	it('앞이 맞는 것 먼저(플러그인 이름 뒤도) · 다음에 들어 있는 것', () => {
		expect(filterSlash(items, '').length).toBe(3);
		expect(filterSlash(items, 're').map((x) => x.name)).toEqual(['demo:refactor-wiki', 'code-review']);
		expect(filterSlash(items, 'CO').map((x) => x.name)).toEqual(['compact', 'code-review']);
		expect(filterSlash([{ name: 'a', desc: 'wiki 글', kind: 'builtin' }, ...items], 'wiki').map((x) => x.name)).toEqual(['demo:refactor-wiki', 'a']);
		expect(filterSlash(items, '맥락').map((x) => x.name)).toEqual(['compact']);
	});
});
