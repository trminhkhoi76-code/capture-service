import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureOrigins, parseJob } from '../src/job.js';
import { parsePublicUrl, resolvePublicIpv4 } from '../src/public-url.js';

test('public jobs accept HTTP and HTTPS websites with paths and queries', () => {
  const origins = captureOrigins({ CAPTURE_PUBLIC_WEB: 'true' });
  for (const url of ['https://example.org/path?q=test', 'http://example.net/']) {
    assert.equal(parseJob({ jobId: 'test', url }, origins).url, url);
  }
});

test('public jobs reject non-web schemes, atypical ports, credentials and local address forms', () => {
  for (const url of ['file:///sample', 'https://example.com:8443', 'http://name@example.com',
    'http://127.1', 'http://0x7f000001', 'http://192.168.2.3', 'http://10.0.0.1',
    'http://[::1]', 'http://localhost.', 'http://service.internal.', 'http://metadata.google.internal/']) {
    assert.throws(() => parsePublicUrl(url), undefined, url);
  }
});

test('the proxy pins one public IPv4 result and rejects mixed and private DNS answers', async () => {
  const answer = [{ address: '93.184.216.34', family: 4 }, { address: '1.1.1.1', family: 4 }];
  assert.equal(await resolvePublicIpv4('example.org', async () => answer), answer[0].address);
  await assert.rejects(resolvePublicIpv4('example.org', async () => [...answer, { address: '10.0.0.2' }]));
  await assert.rejects(resolvePublicIpv4('example.org', async () => [{ address: '169.254.169.254' }]));
  await assert.rejects(resolvePublicIpv4('example.org', async () => []));
});
