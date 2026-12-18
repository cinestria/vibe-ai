// [WHY 2026-12-18] 만든 영상 목록 — 새로고침해도 결과가 남는다(`#lib/server/video-backend` listVideos).
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listVideos } from '#lib/server/video-backend.ts';

export const GET: RequestHandler = async () => json(await listVideos());
