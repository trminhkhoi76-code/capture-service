import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { prepareFullPage, screenshotFullPage } from '../src/full-page.js';

const job = { width: 1280, height: 720, deviceScaleFactor: 1 };

function mockPage(initialHeight) {
  const state = { height: initialHeight, y: 0, visits: [], screenshotOptions: null };
  const viewport = {
    innerWidth: job.width,
    innerHeight: job.height,
    get scrollY() { return state.y; },
    scrollTo({ top, behavior }) {
      assert.equal(behavior, 'instant');
      state.y = Math.min(top, state.height - job.height);
      state.visits.push(state.y);
      state.onScroll?.();
    },
  };
  const document = {
    documentElement: { get scrollHeight() { return state.height; }, offsetHeight: 0, clientHeight: job.height },
    images: [],
  };
  const page = {
    async evaluate(fn, arg) {
      return runInNewContext(`(${fn})(arg)`, { arg, document, window: viewport });
    },
    async screenshot(options) {
      state.screenshotOptions = options;
      const png = Buffer.alloc(24);
      png.writeUInt32BE(options.clip.height, 20);
      state.afterScreenshot?.();
      return png;
    },
  };
  return { state, page };
}

test('scrolls through lazy growth, returns to the top, and captures the full measured document', async () => {
  const { page, state } = mockPage(1450);
  state.onScroll = () => {
    if (state.y === 1450 - job.height) state.height = 2200;
  };
  const height = await prepareFullPage(page, job);
  assert.equal(height, 2200);
  assert.deepEqual(state.visits, [0, 540, 730, 1270, 1480, 0]);
  await screenshotFullPage(page, job, height, 12000);
  const { clip, fullPage, animations } = state.screenshotOptions;
  assert.deepEqual(clip, { x: 0, y: 0, width: 1280, height: 2200 });
  assert.equal(fullPage, true);
  assert.equal(animations, 'disabled');
});

test('checks output pixel budget at device scale before scrolling', async () => {
  const { page, state } = mockPage(2400);
  await assert.rejects(prepareFullPage(page, { ...job, deviceScaleFactor: 2 }), /image size limit/);
  assert.equal(state.screenshotOptions, null);
  assert.deepEqual(state.visits, [0]);
});

test('rejects a page without a stable bottom before the scroll deadline', async () => {
  const { page, state } = mockPage(1000);
  state.onScroll = () => {
    if (state.y > 0) state.height += 100;
  };
  await assert.rejects(prepareFullPage(page, job, { timeoutMs: 350 }), /scroll time limit/);
  assert.equal(state.screenshotOptions, null);
});

test('makes another bounded scroll pass when content grows while waiting for video', async () => {
  const { page, state } = mockPage(1800);
  await screenshotFullPage(page, job, job.height, 12000);
  assert.ok(state.visits.includes(1080));
  assert.equal(state.visits.at(-1), 0);
  assert.equal(state.screenshotOptions.clip.height, 1800);
});

test('rejects a PNG when the document grows beyond the clip during capture', async () => {
  const { page, state } = mockPage(2200);
  state.afterScreenshot = () => { state.height += 100; };
  await assert.rejects(screenshotFullPage(page, job, 2200, 12000), /growing during capture/);
});
