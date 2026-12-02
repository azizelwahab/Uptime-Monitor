const { isIP } = require('node:net');
const { promisify } = require('node:util');
const { HttpError } = require('../middleware/errors');
const { parseTarget, publicLookup } = require('../utils/ssrf');

async function validateMonitorTarget(input, resolve) {
  let timer;
  try {
    const url = parseTarget(input);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!isIP(host)) {
      const lookup = promisify(publicLookup(resolve));
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('DNS deadline exceeded')),
          2000,
        );
      });
      await Promise.race([lookup(host, { all: true }), deadline]);
    }
    url.hash = '';
    if (url.href.length > 2048) throw new Error('Canonical URL is too long');
    return url.href;
  } catch {
    throw new HttpError(
      400,
      'INVALID_MONITOR_URL',
      'Use a public HTTP or HTTPS URL without credentials',
    );
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { validateMonitorTarget };
