const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const { isIP } = require('node:net');
const ipaddr = require('ipaddr.js');

const unsafe = (message) =>
  Object.assign(new Error(message), { code: 'UNSAFE_TARGET' });

// Only permit IPv6 global unicast space and exclude special-purpose allocations
// inside it, including protocol assignments, 6to4 and documentation space.
const globalV6 = ipaddr.parseCIDR('2000::/3');
const blockedV6 = ['2001::/23', '2002::/16', '3fff::/20'].map((prefix) =>
  ipaddr.parseCIDR(prefix),
);
const blockedV4 = ['192.0.0.0/24', '192.88.99.0/24', '198.18.0.0/15'].map(
  (prefix) => ipaddr.parseCIDR(prefix),
);

function isPublicAddress(address) {
  if (!isIP(address) || address.includes('%')) return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== 'unicast') return false;
  if (ip.kind() === 'ipv4')
    return !blockedV4.some((prefix) => ip.match(prefix));
  return ip.match(globalV6) && !blockedV6.some((prefix) => ip.match(prefix));
}

function parseTarget(input) {
  const url = new URL(input);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw unsafe('Only HTTP(S) URLs without credentials are allowed');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    (ipaddr.isValid(hostname) && !isPublicAddress(hostname))
  ) {
    throw unsafe('Non-public destination');
  }
  return url;
}

function publicLookup(resolve = dns.lookup) {
  return (hostname, options, callback) => {
    // Resolve both families even when the caller requests just one. Reject the
    // entire answer if any record is unsafe, then hand validated IPs to the socket.
    resolve(hostname, { all: true }, (error, records) => {
      if (error) return callback(error);
      if (
        !Array.isArray(records) ||
        !records.length ||
        records.some(
          (record) =>
            !record ||
            !isPublicAddress(record.address) ||
            isIP(record.address) !== record.family,
        )
      ) {
        return callback(
          unsafe('DNS returned a non-public or invalid destination'),
        );
      }
      const candidates = options.family
        ? records.filter(({ family }) => family === options.family)
        : records;
      if (!candidates.length)
        return callback(new Error('No DNS record of the requested family'));
      if (options.all) return callback(null, candidates);
      return callback(null, candidates[0].address, candidates[0].family);
    });
  };
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxHeaderSize = 16 * 1024;

function requestHeaders(
  url,
  { lookup, signal, method = 'GET', headers, body },
) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const tlsOptions =
      transport === https
        ? { rejectUnauthorized: true, minVersion: 'TLSv1.2' }
        : {};
    const request = transport.request(
      url,
      {
        agent: false,
        lookup,
        signal,
        maxHeaderSize,
        method,
        headers,
        ...tlsOptions,
      },
      (response) => {
        const cert = response.socket?.getPeerCertificate?.();
        const expires =
          response.socket?.authorized && Date.parse(cert?.valid_to);
        resolve({
          statusCode: response.statusCode,
          location: response.headers.location,
          certificate: Number.isFinite(expires)
            ? { expiresAt: new Date(expires), host: url.hostname }
            : undefined,
        });
        // The monitor needs only the status and redirect headers. Never read a body.
        response.destroy();
      },
    );
    request.once('error', reject);
    request.end(body);
  });
}

async function safeRequest(
  input,
  { timeoutMs = 10000, lookup = dns.lookup } = {},
) {
  const signal = AbortSignal.timeout(timeoutMs);
  const connectionLookup = publicLookup(lookup);
  let url = parseTarget(input);
  for (let redirects = 0; ; redirects += 1) {
    const { statusCode, location, certificate } = await requestHeaders(url, {
      lookup: connectionLookup,
      signal,
    });
    if (!redirectStatuses.has(statusCode) || !location)
      return certificate ? { statusCode, certificate } : { statusCode };
    if (redirects === 5) throw unsafe('Too many redirects');
    const next = parseTarget(new URL(location, url));
    if (url.protocol === 'https:' && next.protocol !== 'https:') {
      throw unsafe('HTTPS redirects must preserve TLS');
    }
    url = next;
  }
}

async function safeWebhookRequest(
  input,
  { body, headers, timeoutMs = 5000, lookup = dns.lookup },
) {
  const url = parseTarget(input);
  if (url.search || Buffer.byteLength(body) > 8192)
    throw unsafe('Invalid webhook destination or payload');
  const { statusCode } = await requestHeaders(url, {
    lookup: publicLookup(lookup),
    signal: AbortSignal.timeout(timeoutMs),
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
    body,
  });
  return { statusCode };
}

module.exports = {
  isPublicAddress,
  parseTarget,
  publicLookup,
  safeRequest,
  safeWebhookRequest,
};
