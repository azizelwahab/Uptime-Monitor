const catalog = {
  'codex-free-ultra': ['kilo', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
  'codex-free-lightning': ['kilo', 'nvidia/nemotron-3.5-lightning:free'],
  'codex-free-gemini-ultra': ['google', 'gemini-3.5-flash-lite'],
  'codex-free-gemini-lightning': ['google', 'gemini-3.1-flash-lite'],
};

const routesByUse = {
  responses: ['codex-free-ultra', 'codex-free-lightning'],
  messages: ['codex-free-ultra'],
  gemini: ['codex-free-ultra', 'codex-free-gemini-ultra'],
  lightweight: ['codex-free-lightning'],
  security: ['codex-free-lightning'],
  coding: ['codex-free-ultra'],
};

function isApprovedModel(provider, model) {
  return Object.values(catalog).some(
    ([platform, id]) => platform === provider && id === model,
  );
}

function googleBinding(db) {
  const keys = db
    .prepare(
      "SELECT id, status, base_url, proxy_encrypted, proxy_iv, proxy_auth_tag, encrypted_key, iv, auth_tag FROM api_keys WHERE platform='google' AND enabled=1",
    )
    .all();
  if (
    keys.length !== 1 ||
    keys[0].status !== 'healthy' ||
    keys[0].base_url ||
    keys[0].proxy_encrypted ||
    keys[0].proxy_iv ||
    keys[0].proxy_auth_tag
  )
    throw new Error(
      'A single healthy Google key using the default endpoint is required',
    );
  const { id, encrypted_key: encrypted, iv, auth_tag: tag } = keys[0];
  return createHash('sha256')
    .update(JSON.stringify([id, encrypted, iv, tag]))
    .digest('hex');
}

function googleBindingPath() {
  return join(
    process.env.LOCALAPPDATA,
    'UptimeMonitorAgentTools',
    'google-free-project.binding',
  );
}

function assertGoogleBinding(db) {
  let binding;
  try {
    binding = readFileSync(googleBindingPath(), 'utf8').trim();
  } catch {
    throw new Error('Google free project approval is missing');
  }
  if (binding !== googleBinding(db))
    throw new Error('The approved Google key slot changed');
}

module.exports = {
  catalog,
  routesByUse,
  isApprovedModel,
  googleBinding,
  googleBindingPath,
  assertGoogleBinding,
};
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
