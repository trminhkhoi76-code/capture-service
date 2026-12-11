import { setTimeout as sleep } from 'node:timers/promises';

const discoveryWaitMs = 6000;
const frameWaitMs = 12000;
const pollWaitMs = 150;

function readDocumentVideoState(bounds) {
  const width = bounds?.width ?? window.innerWidth;
  const height = bounds?.height ?? window.innerHeight;
  const videos = [];
  for (const video of document.querySelectorAll('video')) {
    const rectangle = video.getBoundingClientRect();
    if (rectangle.width < 1 || rectangle.height < 1 || rectangle.right <= 0 || rectangle.bottom <= 0
        || rectangle.left >= width || rectangle.top >= height
        || !video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const frames = video.getVideoPlaybackQuality();
    videos.push({
      hasFrame: video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0
        && frames.totalVideoFrames > frames.droppedVideoFrames,
      playing: !video.paused || (video.autoplay && (video.muted || video.volume === 0)),
      ended: video.ended,
      mediaTime: video.currentTime,
      duration: video.duration,
    });
  }
  const metadata = document.querySelector('meta[property^="og:video"],meta[property="og:type"][content^="video"],meta[name="twitter:player"]');
  return { videos, videoHint: Boolean(metadata) };
}

async function inspectFrame(frame, viewport) {
  const embedded = Boolean(frame.parentFrame());
  if (embedded) {
    const element = await frame.frameElement();
    try {
      const rectangle = await element.boundingBox();
      if (!rectangle || rectangle.width < 1 || rectangle.height < 1
          || rectangle.x + rectangle.width <= 0 || rectangle.y + rectangle.height <= 0
          || rectangle.x >= viewport.width || rectangle.y >= viewport.height) return null;
    } finally {
      await element.dispose();
    }
  }
  return frame.evaluate(readDocumentVideoState, embedded ? null : viewport);
}

function hasReadyFrame(video) {
  const startTime = Math.min(0.2, Number.isFinite(video.duration) && video.duration > 0 ? video.duration / 2 : 0.2);
  return video.hasFrame && (!video.playing || video.ended || video.mediaTime >= startTime);
}

export async function waitForVideoFrames(page, { discoveryMs = discoveryWaitMs, timeoutMs = frameWaitMs, pageHeight } = {}) {
  const start = performance.now();
  const deadline = start + timeoutMs;
  const viewport = { ...page.viewportSize() };
  if (pageHeight !== undefined) viewport.height = pageHeight;
  let sawVideo = false;
  while (performance.now() < deadline) {
    const states = [];
    const scans = page.frames().map(async frame => {
      const state = await inspectFrame(frame, viewport);
      if (state) states.push(state);
    });
    const clock = new AbortController();
    try {
      await Promise.race([
        Promise.allSettled(scans),
        sleep(Math.min(500, Math.max(0, deadline - performance.now())), undefined, { signal: clock.signal }),
      ]);
    } finally {
      clock.abort();
    }
    const videos = states.flatMap(state => state.videos);
    sawVideo ||= videos.length > 0 || states.some(state => state.videoHint);
    if (videos.length && videos.every(hasReadyFrame)) return 'ready';
    if (!sawVideo && states.length && performance.now() - start >= discoveryMs) return 'no-video';
    const remaining = deadline - performance.now();
    if (remaining > 0) await sleep(Math.min(pollWaitMs, remaining));
  }
  return sawVideo ? 'timeout' : 'no-video';
}
