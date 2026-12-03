const { spawnSync } = require('node:child_process');
const {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const {
  apiArgs,
  checkModel,
  googleFailure,
} = require('../../tools/agents/antigravity');

const windowsTest = process.platform === 'win32' ? test : test.skip;

windowsTest(
  'loads the launcher in a fresh PowerShell and repairs a missing PATH entry once',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-powershell-'));
    try {
      const bin = join(home, '.gemini', 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'agy.exe'), '');
      const script = resolve(__dirname, '../../tools/agents/launchers.ps1');
      const command = [
        '$initial = $env:Path',
        '. $env:AGY_LAUNCHER',
        '. $env:AGY_LAUNCHER',
        '@{ initial=$initial; path=$env:Path; detected=(Get-AgentAntigravityExecutable) } | ConvertTo-Json -Compress',
      ].join('; ');
      const result = spawnSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-Command', command],
        {
          env: { ...process.env, USERPROFILE: home, AGY_LAUNCHER: script },
          encoding: 'utf8',
        },
      );
      expect(result.status).toBe(0);
      const output = JSON.parse(result.stdout);
      expect(output.path).toBe(output.initial + ';' + bin);
      expect(resolve(output.detected)).toBe(join(bin, 'agy.exe'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test('API session settings are independent of missing or malformed persisted settings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agy-settings-'));
  try {
    const file = join(directory, 'settings.json');
    const missing = JSON.parse(apiArgs('gemini-3.5-flash-lite', 'Fixture')[1]);
    expect(missing).toMatchObject({
      modelProvider: 'gemini',
      useG1Credits: false,
    });
    writeFileSync(file, 'invalid fixture');
    const next = JSON.parse(apiArgs('gemini-3.1-flash-lite', 'Fixture')[1]);
    expect(next.modelProvider).toBe('gemini');
    expect(readFileSync(file, 'utf8')).toBe('invalid fixture');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('validates newly formatted opaque keys by sending them only to the Google endpoint', async () => {
  const credential = 'fixture.opaque-format=';
  const fetchModel = jest.fn(async () =>
    Response.json({ supportedGenerationMethods: ['generateContent'] }),
  );
  await checkModel(credential, 'gemini-3.5-flash-lite', {}, fetchModel);
  expect(fetchModel).toHaveBeenCalledWith(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite',
    expect.objectContaining({
      redirect: 'error',
      headers: { 'x-goog-api-key': credential },
    }),
  );
});

test('classifies authentication, quota, model access and temporary failures independently', async () => {
  const set = jest.fn();
  await expect(
    checkModel('fixture', 'gemini-3.5-flash-lite', { set }, async () =>
      Response.json({}, { status: 429, headers: { 'Retry-After': '60' } }),
    ),
  ).rejects.toThrow('quota or rate limit');
  expect(set).toHaveBeenCalledTimes(1);
  expect(googleFailure(400, 'API_KEY_INVALID')).toMatch(/rejected the key/);
  expect(googleFailure(404)).toMatch(/unavailable to this project/);
  expect(googleFailure(503)).toMatch(/temporarily unavailable/);
});
