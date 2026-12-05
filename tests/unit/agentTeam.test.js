const { execFileSync } = require('node:child_process');
const {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} = require('node:fs/promises');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const {
  validateManifest,
  withOwnership,
  runTeam,
} = require('../../tools/agents/team');

const review = {
  id: 'review',
  role: 'reviewer',
  mode: 'claude-review',
  branch: 'agent/claude',
  prompt: 'Review the synthetic assignment.',
  approvedForExternalInference: true,
  sourceFiles: ['README.md'],
};

test('external tasks require approval and reject private or escaping paths', () => {
  expect(() =>
    validateManifest({
      tasks: [{ ...review, approvedForExternalInference: false }],
    }),
  ).toThrow('approval');
  for (const path of [
    '../README.md',
    '/README.md',
    'src/../README.md',
    'credentials.json',
    'src/.env.json',
    'hidden\\file.js',
  ])
    expect(() =>
      validateManifest({ tasks: [{ ...review, sourceFiles: [path] }] }),
    ).toThrow('scope');
});

test('free-only manifests reject native and unregistered modes', () => {
  for (const mode of ['codex-native', 'paid-fallback'])
    expect(() =>
      validateManifest({ freeOnly: true, tasks: [{ ...review, mode }] }),
    ).toThrow();
  expect(() =>
    validateManifest({
      freeOnly: true,
      tasks: [
        { ...review, mode: 'codex-free', approvedForExternalInference: false },
      ],
    }),
  ).toThrow('approval');
});

test('rejects future dependencies, duplicate writers and writing review tasks', () => {
  expect(() =>
    validateManifest({ tasks: [{ ...review, dependsOn: ['future'] }] }),
  ).toThrow('dependencies');
  expect(() =>
    validateManifest({
      tasks: [{ ...review, allowedModifications: ['README.md'] }],
    }),
  ).toThrow('read-only');
  const editor = {
    ...review,
    mode: 'antigravity-free',
    allowedModifications: ['Fixture.jsx'],
  };
  expect(() =>
    validateManifest({
      tasks: [
        editor,
        { ...editor, id: 'other', allowedModifications: ['fixture.jsx'] },
      ],
    }),
  ).toThrow('assigned writers');
});

test('holds exclusive ownership until a workflow exits and then releases it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'agent-lock-'));
  try {
    await withOwnership(folder, async () => {
      await expect(withOwnership(folder, () => {})).rejects.toThrow(
        'team lock',
      );
    });
    await expect(withOwnership(folder, () => 'released')).resolves.toBe(
      'released',
    );
  } finally {
    await rmdir(folder);
  }
});

test('validates Git registrations, skips dependants and runs independent review only', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'agent-team-'));
  const repository = join(folder, 'root');
  const registered = join(folder, 'review');
  const git = (...args) =>
    execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
  try {
    await mkdir(repository);
    git('init', '-q');
    await writeFile(join(repository, 'README.md'), 'Fixture only\n');
    git('add', 'README.md');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture',
    );
    git('worktree', 'add', '-qb', 'agent/claude', registered);
    const wrong = { ...review, id: 'wrong', worktree: folder };
    const dependant = { ...review, id: 'blocked', dependsOn: ['wrong'] };
    const run = jest.fn(async (directory, script, mode, path) => {
      expect(dirname(directory)).toBe(folder);
      expect(script).toBe('orchestrator.js');
      expect(mode).toBe('review');
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
        assignedAgent: 'claude',
        sourceFiles: ['README.md'],
      });
      return 0;
    });
    const result = await runTeam(
      { tasks: [wrong, dependant, review] },
      repository,
      run,
    );
    expect(result.map(({ status }) => status)).toEqual([
      'assignment-failed',
      'dependency-blocked',
      'complete',
    ]);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    if (dirname(folder) === tmpdir())
      await rm(folder, { recursive: true, force: true });
  }
});

test.each([
  ['antigravity-free', 'antigravity.js', 'AGENT_AGY_EXE'],
  ['codex-free', 'codex-free.js', 'AGENT_CODEX_EXE'],
])(
  'runs %s in a committed-source snapshot and enforces assigned paths',
  async (mode, launcher, executable) => {
    const folder = await mkdtemp(join(tmpdir(), 'agent-scope-'));
    const repository = join(folder, 'root');
    const registered = join(folder, 'frontend');
    const git = (...args) =>
      execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
    const previous = process.env[executable];
    const snapshots = [];
    process.env[executable] = 'synthetic-cli';
    try {
      await mkdir(repository);
      git('init', '-q');
      await writeFile(
        join(repository, 'README.md'),
        'Committed fixture only\n',
      );
      git('add', 'README.md');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'fixture',
      );
      git('worktree', 'add', '-qb', 'agent/frontend', registered);
      await writeFile(
        join(registered, 'README.md'),
        'Uncommitted working state\n',
      );
      const task = {
        ...review,
        id: 'frontend',
        mode,
        branch: 'agent/frontend',
        allowedModifications: ['Fixture.jsx'],
        requireChanges: true,
      };
      const run = jest.fn(async (snapshot, script) => {
        snapshots.push(snapshot);
        expect(await readFile(join(snapshot, 'README.md'), 'utf8')).toBe(
          'Committed fixture only\n',
        );
        expect(script).toBe(launcher);
        await writeFile(join(snapshot, 'Undeclared.jsx'), 'out of scope');
        return 0;
      });
      const result = await runTeam({ tasks: [task] }, repository, run);
      expect(result[0].status).toBe('outside-assignment');
      expect(run).toHaveBeenCalledTimes(1);
      expect(await readFile(join(registered, 'README.md'), 'utf8')).toBe(
        'Uncommitted working state\n',
      );
      run.mockImplementation(async (snapshot, script) => {
        snapshots.push(snapshot);
        expect(script).toBe(launcher);
        await writeFile(join(snapshot, 'Fixture.jsx'), 'Approved edit');
        return run.mock.calls.length === 2 ? 1 : 0;
      });
      const input = { freeOnly: true, tasks: [task] };
      const wrongBase = { ...task, baseCommit: '0'.repeat(40) };
      expect(
        (await runTeam({ tasks: [wrongBase] }, repository, run))[0].status,
      ).toBe('assignment-failed');
      expect(run).toHaveBeenCalledTimes(1);
      const checkpoint = { path: join(folder, 'checkpoint.json') };
      expect(
        (await runTeam(input, repository, run, undefined, checkpoint))[0]
          .status,
      ).toBe('failed');
      const resume = { ...checkpoint, resume: true };
      expect(
        (await runTeam(input, repository, run, undefined, resume))[0].status,
      ).toBe('complete');
      expect(
        (await runTeam(input, repository, run, undefined, resume))[0].status,
      ).toBe('complete');
      expect(run).toHaveBeenCalledTimes(3);
    } finally {
      if (previous === undefined) delete process.env[executable];
      else process.env[executable] = previous;
      const temp = await realpath(tmpdir());
      for (const prepared of [folder, ...snapshots]) {
        if (dirname(await realpath(prepared)) === temp)
          await rm(prepared, { recursive: true, force: true });
      }
    }
  },
);
