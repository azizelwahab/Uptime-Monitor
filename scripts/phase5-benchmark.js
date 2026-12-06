'use strict';

const { performance } = require('node:perf_hooks');
const { randomBytes } = require('node:crypto');

function parseArgs() {
  const args = process.argv.slice(2);
  return {
    origin: args[0],
    duration: Number(args[1] ?? 10),
    concurrency: Number(args[2] ?? 4),
  };
}

function validateOrigin(origin) {
  const url = new URL(origin);
  if (url.protocol !== 'http:') throw new Error('Only HTTP allowed');
  const host = url.hostname;
  if (
    host !== '127.0.0.1' ||
    Number(url.port) < 1024 ||
    url.username ||
    url.password
  ) {
    throw new Error('An explicit isolated IPv4 loopback port is required');
  }
  return url;
}

function randomCreds() {
  const email = `bench-${randomBytes(8).toString('hex')}@test.local`;
  const password = randomBytes(16).toString('base64url') + 'Aa1!';
  return { email, password };
}

async function register(origin, creds) {
  const res = await fetch(`${origin}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(creds),
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  if (res.status !== 201) throw new Error(`Register failed: ${res.status}`);
  return res.json();
}

async function login(origin, creds) {
  const res = await fetch(`${origin}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(creds),
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  if (res.status !== 200) throw new Error(`Login failed: ${res.status}`);
  return res.json();
}

async function requestWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      redirect: 'manual',
    });
    await res.arrayBuffer();
    return res.status;
  } finally {
    clearTimeout(id);
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

async function runBenchmark(origin, path, durationSec, concurrency, token) {
  const latencies = [];
  let count = 0,
    errors = 0;
  const deadline = performance.now() + durationSec * 1000;
  const headers = { Authorization: `Bearer ${token}` };

  async function worker() {
    while (performance.now() < deadline) {
      const start = performance.now();
      try {
        const status = await requestWithTimeout(
          origin + path,
          { headers },
          5000,
        );
        if (status !== 200) errors++;
        else count++;
      } catch {
        errors++;
      }
      latencies.push(performance.now() - start);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  latencies.sort((a, b) => a - b);
  const totalSec = (performance.now() - (deadline - durationSec * 1000)) / 1000;
  return {
    count,
    errors,
    rps: count / totalSec,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
  };
}

async function main() {
  const { origin, duration, concurrency } = parseArgs();
  if (
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > 30 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 8
  ) {
    throw new Error('Use 1–30 seconds and 1–8 concurrent clients');
  }
  const base = validateOrigin(origin);
  const creds = randomCreds();
  await register(base.origin, creds);
  const { accessToken } = await login(base.origin, creds);
  const monitors = await runBenchmark(
    base.origin,
    '/api/v1/monitors',
    duration,
    concurrency,
    accessToken,
  );
  console.log(
    JSON.stringify({
      duration,
      concurrency,
      monitors,
      readiness: await runBenchmark(
        base.origin,
        '/health/ready',
        duration,
        concurrency,
        accessToken,
      ),
    }),
  );
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
