param([switch]$KeepRunning)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$project = 'uptime-phase5-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$fixture = Join-Path $env:TEMP $project
$override = Join-Path $fixture 'compose.override.yml'
$fixtureEnv = Join-Path $fixture 'fixture.env'
$started = $false

function Invoke-Check([string]$Program, [string[]]$Arguments) {
    $errorMode = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $Program @Arguments
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $errorMode
    }
    if ($code -ne 0) {
        throw "$Program exited $code"
    }
}

Push-Location $repo
try {
    New-Item -ItemType Directory -Path $fixture | Out-Null
    Copy-Item -LiteralPath '.env.example' -Destination $fixtureEnv
    $composeYaml = @'
x-fixture-env: &fixture-env
  env_file: !override ["__FIXTURE_ENV__"]
services:
  migrate: *fixture-env
  worker: *fixture-env
  mailpit:
    ports: !override []
  api:
    <<: *fixture-env
    ports: !override ["127.0.0.1::3000"]
  frontend:
    ports: !override ["127.0.0.1::8080"]
'@
    [IO.File]::WriteAllText($override, $composeYaml.Replace('__FIXTURE_ENV__', $fixtureEnv.Replace('\', '/')))
    $compose = @('compose', '-p', $project, '--env-file', $fixtureEnv, '-f', 'docker-compose.yml', '-f', $override)

    foreach ($modules in 'node_modules', 'frontend/node_modules') {
        $directory = Get-Item -LiteralPath $modules -ErrorAction SilentlyContinue
        if ($directory -and ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Run acceptance in a worktree with local dependency directories ($modules is linked)"
        }
    }
    Invoke-Check 'npm.cmd' @('ci')
    Invoke-Check 'npm.cmd' @('run', 'lint')
    Invoke-Check 'npm.cmd' @('run', 'format:check', '--', '--end-of-line', 'auto')
    Invoke-Check 'npm.cmd' @('test')
    Invoke-Check 'npm.cmd' @('audit', '--audit-level=high')
    Invoke-Check 'npm.cmd' @('--prefix', 'frontend', 'ci')
    Invoke-Check 'npm.cmd' @('--prefix', 'frontend', 'test')
    Invoke-Check 'npm.cmd' @('--prefix', 'frontend', 'run', 'build')
    Invoke-Check 'npm.cmd' @('--prefix', 'frontend', 'audit', '--audit-level=high')

    $secretPattern = '-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|AIza[A-Za-z0-9_-]{35}|gh[pousr]_[A-Za-z0-9]{25,}|sk-(or-v1|ant|proj)-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}'
    & git grep -I -q -E -e $secretPattern
    if ($LASTEXITCODE -ne 1) { throw 'Tracked-file credential-pattern check did not pass' }

    Invoke-Check 'docker' ($compose + @('config', '--quiet'))
    $started = $true
    Invoke-Check 'docker' ($compose + @('up', '-d', '--build', '--wait', 'frontend', 'worker'))
    Invoke-Check 'docker' ($compose + @('run', '--rm', 'api', 'npm', 'run', 'test:integration'))
    Invoke-Check 'docker' ($compose + @('exec', '-T', 'frontend', 'nginx', '-t'))
    $mapping = & docker @compose port frontend 8080
    if ($LASTEXITCODE -ne 0 -or $mapping -notmatch '^127\.0\.0\.1:\d+$') {
        throw 'Isolated frontend port was not available'
    }
    $origin = 'http://' + $mapping
    foreach ($path in '/', '/monitors', '/health/live', '/health/ready') {
        $response = Invoke-WebRequest -Uri ($origin + $path) -UseBasicParsing -TimeoutSec 10
        if ($response.StatusCode -ne 200) { throw "Unexpected smoke response at $path" }
    }
    Write-Host "Automated checks passed for $project at $origin"
    Write-Host 'Record browser, benchmark, restore and independent review evidence separately before release.'
}
finally {
    if ($started -and -not $KeepRunning) {
        try {
            Invoke-Check 'docker' ($compose + @('stop'))
        } catch {
            Write-Warning "Could not stop isolated project $project"
        }
    }
    Pop-Location
}
