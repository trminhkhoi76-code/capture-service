import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const specialUseIpv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) {
  specialUseIpv4.addSubnet(address, prefix);
}

function isPublicIpv4(address) {
  return isIP(address) === 4 && !specialUseIpv4.check(address);
}

export function parsePublicUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid URL');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error('Expected a public website URL');
  }
  const host = url.hostname.replace(/\.$/, '');
  if (!isPublicIpv4(host) && (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)
    || isIP(host) || /\.(?:localhost|local|internal|home\.arpa)$/i.test(host))) {
    throw new Error('Expected a public website host');
  }
  return url;
}

export async function resolvePublicIpv4(host, resolve = lookup) {
  if (isIP(host)) {
    if (!isPublicIpv4(host)) throw new Error('Address is outside the public IPv4 network');
    return host;
  }
  const addresses = await resolve(host, { family: 4, all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpv4(address))) {
    throw new Error('Website does not resolve to public IPv4 addresses');
  }
  return addresses[0].address;
}
