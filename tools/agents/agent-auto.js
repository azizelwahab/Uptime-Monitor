const { spawn } = require('node:child_process');
const {
  readFile,
  writeFile,
  mkdtemp,
  rename,
  open,
  unlink,
  realpath,
} = require('node:fs/promises');
const { join, resolve, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');

function isUsageLimit(event) {
  if (event.type !== 'turn.failed' && event.type !== 'error') return false;
  const code = event.error?.code ?? event.code;
  const message = event.error?.message ?? event.message ?? '';
  return (
    ['usage_limit_reached', 'usage_limit_exceeded'].includes(code) ||
    /you(?:'ve| have) (?:hit|reached) your (?:chatgpt |codex )?usage limit/i.test(
      message,
    )
  );
}

function runNative(executable, prompt, onEvent) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(
      executable,
      [
        'exec',
        '--json',
        '--skip-git-repo-check',
        '--sandbox',
        'workspace-write',
        '-c',
        'approval_policy="never"',
        '-c',
        'model_provider="openai"',
        '-c',
        'forced_login_method="chatgpt"',
      ],
      {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) =>
              !/^(openai_api_key|codex_api_key|openai_base_url)$/i.test(key),
          ),
        ),
      },
    );
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (
        event.type !== 'item.started' &&
        event.item?.type !== 'command_execution'
      )
        console.log(line);
      onEvent(event);
    });
    child.once('error', reject);
    child.once('close', (code) => resolveRun(code ?? 1));
  });
}

async function recover({ native, free, checkpoint, task }) {
  let limited = false;
  let sessionId = null;
  const result = await native(task.nativePrompt, (event) => {
    if (event.type === 'thread.started') sessionId = event.thread_id;
    if (isUsageLimit(event)) limited = true;
  });
  if (result === 0) {
    await checkpoint({ sessionId, status: 'native-complete' });
    return 0;
  }
  await checkpoint({
    sessionId,
    status: limited ? 'native-usage-limit' : 'native-failed',
  });
  if (!limited || !task.freePrompt) return result;
  return continueFree({ free, checkpoint, task, sessionId });
}

async function continueFree({ free, checkpoint, task, sessionId }) {
  await checkpoint({ sessionId, status: 'free-pending' });
  const freeResult = await free(
    'A prior agent may have completed some steps. Inspect the current approved workspace first. ' +
      'Keep completed changes and verify them before doing only pending work.\n\n' +
      task.freePrompt,
  );
  await checkpoint({
    sessionId,
    status: freeResult === 0 ? 'free-complete' : 'free-pending',
  });
  return freeResult;
}

async function main() {
  const [argument, pathArgument, ...extra] = process.argv.slice(2);
  if (argument === '--claude-review') {
    if (!pathArgument || extra.length)
      throw new Error('Usage: agent-auto --claude-review REVIEW.json');
    process.exitCode = await new Promise((resolveReview, reject) => {
      const child = spawn(
        process.execPath,
        [join(__dirname, 'orchestrator.js'), 'review', resolve(pathArgument)],
        { stdio: 'inherit' },
      );
      child.once('error', reject);
      child.once('close', (code) => resolveReview(code ?? 1));
    });
    return;
  }
  const resuming = argument === '--resume-free';
  if (!argument || extra.length || resuming !== Boolean(pathArgument))
    throw new Error(
      'Usage: agent-auto TASK.json or agent-auto --resume-free CHECKPOINT.json',
    );
  const workspace = await realpath(process.cwd());
  const previous = resuming
    ? JSON.parse(await readFile(pathArgument, 'utf8'))
    : null;
  if (
    previous &&
    (previous.workspace !== workspace ||
      !['native-usage-limit', 'free-pending'].includes(previous.status))
  )
    throw new Error(
      'Resume from the original workspace using a pending checkpoint',
    );
  const taskFile = resolve(previous?.taskFile ?? argument);
  const task = JSON.parse(await readFile(taskFile, 'utf8'));
  if (
    typeof task.nativePrompt !== 'string' ||
    !task.nativePrompt.trim() ||
    (task.freePrompt !== undefined &&
      (task.approvedForExternalInference !== true ||
        typeof task.freePrompt !== 'string' ||
        !task.freePrompt.trim()))
  ) {
    throw new Error(
      'Supply nativePrompt and explicitly approve any freePrompt for external inference',
    );
  }
  const executable = process.env.AGENT_CODEX_EXE;
  if (!executable) throw new Error('The launcher must supply AGENT_CODEX_EXE');
  if (resuming && !task.freePrompt)
    throw new Error('Checkpoint has no approved free task');
  const path = resuming
    ? resolve(pathArgument)
    : join(
        await mkdtemp(join(tmpdir(), 'agent-checkpoint-')),
        'checkpoint.json',
      );
  const checkpoint = async (state) => {
    const pending = join(dirname(path), 'checkpoint-' + randomUUID() + '.next');
    await writeFile(
      pending,
      JSON.stringify({ taskFile, workspace, ...state }, null, 2),
    );
    await rename(pending, path);
  };
  const free = (prompt) =>
    new Promise((resolveFree, reject) => {
      const child = spawn(
        process.execPath,
        [join(__dirname, 'codex-free.js'), '--json', prompt],
        {
          stdio: 'inherit',
        },
      );
      child.once('error', reject);
      child.once('close', (code) => resolveFree(code ?? 1));
    });
  console.error('Checkpoint ' + path);
  await withCheckpointLock(path, async () => {
    if (previous) {
      const latest = JSON.parse(await readFile(path, 'utf8'));
      if (JSON.stringify(latest) !== JSON.stringify(previous))
        throw new Error(
          'Checkpoint changed while opening it. Inspect current progress before resuming.',
        );
      process.exitCode = await continueFree({
        task,
        checkpoint,
        free,
        sessionId: previous.sessionId,
      });
    } else {
      await checkpoint({ status: 'native-pending' });
      process.exitCode = await recover({
        task,
        checkpoint,
        free,
        native: (prompt, callback) => runNative(executable, prompt, callback),
      });
    }
  });
}

async function withCheckpointLock(path, run) {
  const lockPath = path + '.lock';
  let lock;
  try {
    lock = await open(lockPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error(
        'Checkpoint already locked. Check the previous run before resuming.',
        { cause: error },
      );
    throw error;
  }
  try {
    await lock.writeFile(String(process.pid));
    return await run();
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { recover, isUsageLimit, continueFree, withCheckpointLock };
