import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { ProviderService } from '../server/providers/store.ts';
import { makeValidPng } from './fixtures/media.ts';

const baseUrl = 'https://creative.oneclickamd.ai';
const mp4 = execFileSync((await resolveMediaBinaries()).ffmpeg!, [
  '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:d=1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-',
]);

test('AMD Creative Factory provider lists models and generates video and image tasks', async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-amd-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const service = new ProviderService(path.join(root, 'config.json'));
  await service.upsertProvider({ id: 'opendesign-account', enabled: false });
  await service.upsertProvider({ id: 'amd-creative', enabled: true, apiKey: 'mock-amd-key' });

  const calls: Array<{ url: string; method: string; body: Record<string, unknown> | undefined; auth: string | null }> = [];
  let taskSeq = 0;
  context.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const href = String(url);
    calls.push({
      url: href,
      method: options.method ?? 'GET',
      body: options.body ? JSON.parse(String(options.body)) : undefined,
      auth: new Headers(options.headers).get('authorization'),
    });
    if (href === `${baseUrl}/v1/models`) {
      return Response.json({ data: [{ id: 'MiniMax-H3' }, { id: 'MiniMax-H3-Image' }, { id: 'Qwen-Image-2.1' }] });
    }
    if (href === `${baseUrl}/v2/video_generation`) {
      taskSeq += 1;
      return Response.json({ task_id: `task-${taskSeq}` });
    }
    if (href.startsWith(`${baseUrl}/v2/query/video_generation/`)) {
      const id = href.split('/').pop();
      return Response.json({
        task: {
          id, status: 'succeeded',
          content: { url: id === 'task-1' ? 'https://media.example/clip.mp4' : 'https://media.example/pic.png' },
        },
      });
    }
    if (href === 'https://media.example/clip.mp4') {
      return new Response(new Uint8Array(mp4), { headers: { 'content-type': 'video/mp4' } });
    }
    if (href === 'https://media.example/pic.png') {
      return new Response(new Uint8Array(makeValidPng()), { headers: { 'content-type': 'image/png' } });
    }
    return Response.json({}, { status: 500 });
  });

  const models = await service.listModels();
  const amd = models.filter(m => m.providerId === 'amd-creative');
  assert.deepEqual(amd.map(m => [m.id, m.modality]), [
    ['MiniMax-H3', 'video'],
    ['MiniMax-H3-Image', 'image'],
    ['Qwen-Image-2.1', 'image'],
  ]);

  const video = await service.generateVideo({
    providerId: 'amd-creative', model: 'MiniMax-H3', prompt: 'a fox in snow',
    duration: 5, aspectRatio: '9:16',
  });
  assert.equal(video.predictionId, 'task-1');
  assert.equal(video.outputs[0].mimeType, 'video/mp4');

  const image = await service.generateImage({
    providerId: 'amd-creative', model: 'Qwen-Image-2.1', prompt: 'a fox asleep', aspectRatio: '1:1',
  });
  assert.equal(image.outputs[0].mimeType, 'image/png');

  const submits = calls.filter(c => c.url === `${baseUrl}/v2/video_generation`);
  assert.equal(submits.length, 2);
  assert.equal(submits[0].auth, 'Bearer mock-amd-key');
  assert.deepEqual(submits[0].body, {
    model: 'MiniMax-H3', duration: 5, aspect_ratio: '9:16',
    content: [{ type: 'text', text: 'a fox in snow' }],
  });
  assert.deepEqual(submits[1].body, {
    model: 'Qwen-Image-2.1', aspect_ratio: '1:1',
    content: [{ type: 'text', text: 'a fox asleep' }],
  });
});
