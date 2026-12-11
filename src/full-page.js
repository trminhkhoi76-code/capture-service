import { setTimeout as sleep } from 'node:timers/promises';

const maxImagePixels = 12_000_000;
const maxImageHeight = 16_384;
const scrollTimeoutMs = 9000;
const scrollIntervalMs = 125;

class FullPageLimitExceeded extends Error {
  name = 'FullPageLimitExceeded';
}

function readScrollState() {
  const root = document.documentElement;
  const body = document.body;
  const height = Math.max(root.scrollHeight, root.offsetHeight, root.clientHeight,
    body?.scrollHeight ?? 0, body?.offsetHeight ?? 0);
  const atBottom = window.scrollY + window.innerHeight >= height - 1;
  const loadingImages = atBottom && [...document.images].some(image => {
    if (image.complete || image.loading !== 'lazy') return false;
    const bounds = image.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.left < window.innerWidth;
  });
  return { height, atBottom, loadingImages, y: window.scrollY, viewportHeight: window.innerHeight };
}

function scrollTo(top) {
  window.scrollTo({ top, left: 0, behavior: 'instant' });
}

function checkImageSize(height, { width, deviceScaleFactor }) {
  if (height * deviceScaleFactor > maxImageHeight || width * height * deviceScaleFactor ** 2 > maxImagePixels) {
    throw new FullPageLimitExceeded('Full-page screenshot exceeds the image size limit');
  }
}

export async function prepareFullPage(page, job, { timeoutMs = scrollTimeoutMs } = {}) {
  const deadline = performance.now() + timeoutMs;
  let bottomHeight;
  let bottomSince;
  await page.evaluate(scrollTo, 0);

  while (performance.now() < deadline) {
    const { height, atBottom, loadingImages, y, viewportHeight } = await page.evaluate(readScrollState);
    checkImageSize(height, job);
    if (atBottom) {
      if (bottomHeight !== height) {
        bottomHeight = height;
        bottomSince = performance.now();
      }
      const stableMs = performance.now() - bottomSince;
      if (stableMs >= 600 && (!loadingImages || stableMs >= 2200)) {
        await page.evaluate(scrollTo, 0);
        return height;
      }
    } else {
      bottomHeight = undefined;
      await page.evaluate(scrollTo, y + Math.max(1, Math.floor(viewportHeight * 0.75)));
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await sleep(Math.min(scrollIntervalMs, remaining));
  }
  throw new FullPageLimitExceeded('Page did not reach a stable end before the scroll time limit');
}

export async function screenshotFullPage(page, job, preparedHeight, timeout) {
  const deadline = performance.now() + timeout;
  await page.evaluate(scrollTo, 0);
  let { height } = await page.evaluate(readScrollState);
  checkImageSize(height, job);
  if (height > preparedHeight) {
    height = await prepareFullPage(page, job, { timeoutMs: Math.min(scrollTimeoutMs, deadline - performance.now() - 5000) });
  }
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new FullPageLimitExceeded('Full-page screenshot exceeded the time limit');

  // Bound the screenshot to the measured document even if it grows during capture.
  const image = await page.screenshot({
    type: 'png', fullPage: true, animations: 'disabled', timeout: remaining,
    clip: { x: 0, y: 0, width: job.width, height },
  });
  const capturedHeight = image.readUInt32BE(20) / job.deviceScaleFactor;
  const current = await page.evaluate(readScrollState);
  if (current.height > capturedHeight) throw new FullPageLimitExceeded('Page continued growing during capture');
  return image;
}
