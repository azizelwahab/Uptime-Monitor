jest.mock('node:child_process', () => ({
  execFileSync: jest.fn(),
  spawn: jest.fn(),
}));

const { execFileSync } = require('node:child_process');
const {
  trackedContext,
  validateResult,
} = require('../../tools/agents/orchestrator');

const clean = {
  taskId: 'review',
  status: 'complete',
  findings: [],
  modifiedFiles: [],
  blockers: [],
};
test('accepts a scoped structured read-only task report', () => {
  expect(validateResult(clean, 'review', ['src/app.js'])).toEqual(clean);
});
test('rejects changes and cross-task results in read-only mode', () => {
  expect(() =>
    validateResult({ ...clean, modifiedFiles: ['src/app.js'] }, 'review', [
      'src/app.js',
    ]),
  ).toThrow();
  expect(() => validateResult(clean, 'other', ['src/app.js'])).toThrow();
});
test('rejects findings outside the context', () => {
  const findings = [
    {
      severity: 'low',
      file: 'secret.js',
      line: 1,
      explanation: 'x',
      fix: 'x',
      regressionTest: 'x',
    },
  ];
  expect(() =>
    validateResult({ ...clean, findings }, 'review', ['src/app.js']),
  ).toThrow();
});
test('rejects incomplete or malformed structured output', () => {
  expect(() =>
    validateResult({ taskId: 'review' }, 'review', ['src/app.js']),
  ).toThrow();
});
test('resolves the approved repository context from Git HEAD', () => {
  execFileSync.mockImplementation((_cmd, args) =>
    args[0] === 'rev-parse' ? 'repository' : 'const createApp = () => {};',
  );
  const result = trackedContext(['src/app.js']);
  expect(result[0]).toMatchObject({
    file: 'src/app.js',
    source: expect.stringContaining('createApp'),
  });
  expect(execFileSync).toHaveBeenCalledWith(
    'git',
    ['show', 'HEAD:src/app.js'],
    expect.any(Object),
  );
  expect(() => trackedContext(['.env'])).toThrow();
});
