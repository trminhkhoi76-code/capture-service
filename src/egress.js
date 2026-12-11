import http from 'node:http';
import net from 'node:net';
import { parsePublicUrl, resolvePublicIpv4 } from './public-url.js';

const port = 3180;
const timeout = 30_000;

function endToEndHeaders(headers) {
  const excluded = new Set([
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
  ]);
  for (const field of (headers.connection ?? '').toLowerCase().split(',')) {
    excluded.add(field.trim());
  }
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.has(name)));
}

const server = http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (request, response) => {
  try {
    const url = parsePublicUrl(request.url);
    if (url.protocol !== 'http:' || !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      response.writeHead(403).end();
      return;
    }
    const address = await resolvePublicIpv4(url.hostname);
    if (response.destroyed) return;
    const headers = endToEndHeaders(request.headers);
    delete headers['content-length'];
    headers.host = url.host;
    request.resume();
    const upstream = http.request({
      hostname: address, port: 80, path: url.pathname + url.search,
      method: request.method, headers, agent: false, signal: AbortSignal.timeout(timeout),
    }, (incoming) => {
      incoming.on('error', () => response.destroy());
      response.writeHead(incoming.statusCode, endToEndHeaders(incoming.headers));
      incoming.pipe(response);
    });
    upstream.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.on('close', () => upstream.destroy());
    upstream.end();
  } catch {
    if (!response.destroyed) response.writeHead(403).end();
  }
});

server.on('connect', async (request, client, head) => {
  client.on('error', () => client.destroy());
  client.setTimeout(timeout, () => client.destroy());
  try {
    if (!/^[a-z0-9.-]+:443$/i.test(request.url)) throw new Error('Only HTTPS is available');
    const url = parsePublicUrl(`https://${request.url}`);
    const address = await resolvePublicIpv4(url.hostname);
    if (client.destroyed) return;
    const upstream = net.connect({ host: address, port: 443, family: 4 });
    upstream.setTimeout(timeout, () => upstream.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
  } catch {
    if (!client.destroyed) client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  }
});

server.maxConnections = 100;
server.listen(port, '127.0.0.1', () => console.log('Capture egress ready'));
