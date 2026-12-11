import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitForVideoFrames } from '../src/media.js';

function pageWith(read) {
  return {
    viewportSize: () => ({ width: 1280, height: 720 }),
    frames: () => [{ parentFrame: () => null, evaluate: read }],
  };
}

const firstFrame = { hasFrame: true, playing: false, ended: false, mediaTime: 0, duration: 20 };

test('finishes as soon as a paused video has a decoded frame', async () => {
  const page = pageWith(() => ({ videos: [firstFrame], videoHint: false }));
  assert.equal(await waitForVideoFrames(page, { timeoutMs: 100 }), 'ready');
});

test('waits for an autoplay video to advance beyond its first frame', async () => {
  let calls = 0;
  const page = pageWith(() => ({
    videos: [{ ...firstFrame, playing: true, mediaTime: calls++ ? 0.3 : 0.03 }],
    videoHint: false,
  }));
  assert.equal(await waitForVideoFrames(page, { timeoutMs: 750 }), 'ready');
  assert.equal(calls, 2);
});

test('keeps scanning for a late player and reports a timeout if no frame arrives', async () => {
  const page = pageWith(() => ({ videos: [], videoHint: true }));
  assert.equal(await waitForVideoFrames(page, { discoveryMs: 0, timeoutMs: 30 }), 'timeout');
});

test('reports ordinary pages without video separately', async () => {
  const page = pageWith(() => ({ videos: [], videoHint: false }));
  assert.equal(await waitForVideoFrames(page, { discoveryMs: 0, timeoutMs: 100 }), 'no-video');
});
