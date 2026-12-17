// [WHY 2026-12-09] 만든 그림 목록(최근 60장) — 새로고침해도 결과가 남는다.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listImages } from '#lib/server/image-backend.ts';

export const GET: RequestHandler = async () => json(await listImages());
