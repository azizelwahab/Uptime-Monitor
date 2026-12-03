const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['taskId', 'status', 'findings', 'modifiedFiles', 'blockers'],
  properties: {
    taskId: { type: 'string' },
    status: { enum: ['complete', 'blocked'] },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'severity',
          'file',
          'line',
          'explanation',
          'fix',
          'regressionTest',
        ],
        properties: {
          severity: { enum: ['info', 'low', 'medium', 'high', 'critical'] },
          file: { type: 'string' },
          line: { type: 'integer', minimum: 1 },
          explanation: { type: 'string' },
          fix: { type: 'string' },
          regressionTest: { type: 'string' },
        },
      },
    },
    modifiedFiles: { type: 'array', items: { type: 'string' } },
    blockers: { type: 'array', items: { type: 'string' } },
  },
};

function childEnvironment(bridge, model) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp|userprofile|appdata|localappdata)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  return {
    ...env,
    ANTHROPIC_BASE_URL: bridge.origin,
    ANTHROPIC_AUTH_TOKEN: bridge.token,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
}

function execute(args, prompt, { cwd, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 512000) child.kill();
    });
    child.stdin.on('error', () => {});
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('Could not start Claude Code'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (args.includes('stream-json')) {
        try {
          const events = stdout
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line));
          const result = events.findLast((event) => event.type === 'result');
          if (!result) return resolve(null);
          const blocks = events.flatMap(
            (event) => event.message?.content ?? [],
          );
          result.toolTrace = blocks
            .filter((block) => block.type === 'tool_use')
            .map((block) => ({
              name: block.name,
              id: block.id,
              command: block.input?.command,
            }));
          result.toolResults = blocks.filter(
            (block) => block.type === 'tool_result',
          );
          return resolve({ ...result, exitCode: code ?? 1 });
        } catch {
          return resolve(null);
        }
      }
      try {
        resolve({ ...JSON.parse(stdout), exitCode: code ?? 1 });
      } catch {
        resolve(null);
      }
    });
    child.stdin.end(prompt);
  });
}

async function runClaude(gateway, options) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const bridge = await gateway.bridge();
    try {
      const args = [
        '--print',
        '--bare',
        '--restricted',
        '--strict-mcp-config',
        '--mcp-config',
        '{"mcpServers":{}}',
        '--no-session-persistence',
        '--permission-mode',
        'dontAsk',
        '--model',
        gateway.model,
        '--max-turns',
        options.tools ? '4' : '2',
        '--output-format',
        options.tools ? 'stream-json' : 'json',
        '--tools',
        options.tools ?? '',
      ];
      if (options.tools) args.push('--verbose');
      if (options.structured !== false)
        args.push('--json-schema', JSON.stringify(schema));
      if (options.allowed) args.push('--allowedTools', ...options.allowed);
      const result = await execute(args, options.prompt, {
        ...options,
        env: childEnvironment(bridge, gateway.model),
      });
      if (isClaudeSuccess(result, bridge.errors)) return result;
      if (
        options.tools &&
        result?.subtype === 'error_max_turns' &&
        !bridge.errors.length
      )
        return result;
      if (
        options.tools ||
        bridge.errors.includes(429) ||
        !bridge.errors.some((code) =>
          [500, 502, 503, 504, 529].includes(code),
        ) ||
        attempt === 1
      ) {
        const code = bridge.errors.includes(429)
          ? 'gateway_rate_limited'
          : result?.subtype === 'success'
            ? 'invalid_success_result'
            : /^[a-z_]+$/.test(result?.subtype ?? '')
              ? result.subtype
              : 'no_result';
        throw new Error(
          'Claude Code ended with ' +
            code +
            (bridge.errors.length
              ? ' (gateway HTTP ' + bridge.errors.join(',') + ')'
              : ''),
        );
      }
    } finally {
      await bridge.close();
    }
    await sleep(800 + Math.floor(Math.random() * 300));
  }
}

function isClaudeSuccess(result, errors) {
  return (
    result?.subtype === 'success' &&
    result.exitCode === 0 &&
    !result.is_error &&
    !errors.length &&
    (typeof result.result === 'string' || result.structured_output != null)
  );
}

module.exports = { runClaude, schema, isClaudeSuccess };
