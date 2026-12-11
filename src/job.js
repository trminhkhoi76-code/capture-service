import { createHash } from 'node:crypto';
import { parsePublicUrl } from './public-url.js';

export function parseOrigins(value) {
  const origins = new Set();
  for (const item of (value || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const u = new URL(item);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.href !== u.origin + '/' || !/^[a-z0-9.-]+$/i.test(u.hostname) || !/[a-z]/i.test(u.hostname)) throw new Error('Invalid allowed origin');
    origins.add(u.origin);
  }
  if (!origins.size) throw new Error('CAPTURE_ALLOWED_ORIGINS is required');
  return origins;
}

export function allowedUrl(value, origins) {
  if (origins === null) return parsePublicUrl(value).href;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid URL');
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !origins.has(u.origin)) throw new Error('Origin not allowed');
  return u.href;
}

export function captureOrigins(environment) {
  return environment.CAPTURE_PUBLIC_WEB === 'true' ? null : parseOrigins(environment.CAPTURE_ALLOWED_ORIGINS);
}

export function parseJob(raw, origins) {
  const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!j || typeof j !== 'object' || Array.isArray(j) || typeof j.jobId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(j.jobId)) throw new Error('Invalid jobId');
  if (Object.keys(j).some(k => !['jobId','url','width','height','deviceScaleFactor'].includes(k))) throw new Error('Unknown job field');
  const {jobId, width=1280, height=720, deviceScaleFactor=1} = j;
  if (!Number.isInteger(width) || width<320 || width>1920 || !Number.isInteger(height) || height<240 || height>1080 || ![1,2].includes(deviceScaleFactor) || width*height*deviceScaleFactor**2>4_200_000) throw new Error('Viewport exceeds limit');
  return {jobId,url:allowedUrl(j.url,origins),width,height,deviceScaleFactor};
}

export function objectKey(job) {
  const canonical = JSON.stringify([job.jobId,job.url,job.width,job.height,job.deviceScaleFactor]);
  return 'captures/' + job.jobId + '-' + createHash('sha256').update(canonical).digest('hex') + '.png';
}
