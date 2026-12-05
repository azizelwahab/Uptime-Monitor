function Get-AgentCodexExecutable {
    $launcher = Get-Command codex.cmd -ErrorAction Stop
    $bin = Join-Path (Split-Path -Parent $launcher.Source) 'node_modules/@openai/codex/node_modules'
    $platform = switch ($env:PROCESSOR_ARCHITECTURE) {
        AMD64 { 'x64' }
        ARM64 { 'arm64' }
        default { throw 'Unsupported Codex Windows architecture' }
    }
    $root = Join-Path $bin "@openai/codex-win32-$platform/vendor"
    $executables = @(Get-ChildItem -LiteralPath $root -Recurse -Filter codex.exe -File)
    if ($executables.Count -ne 1) { throw 'Expected one installed Codex executable' }
    $executables[0].FullName
}

function Invoke-AgentCodexScript {
    param([string] $Script, [string[]] $Arguments)
    $previousAgentExecutable = $env:AGENT_CODEX_EXE
    try {
        $env:AGENT_CODEX_EXE = Get-AgentCodexExecutable
        & node (Join-Path $AgentLauncherRoot $Script) @Arguments
    } finally {
        $env:AGENT_CODEX_EXE = $previousAgentExecutable
    }
}

$AgentLauncherRoot = $PSScriptRoot

function codex-native { & codex @args }
function codex-free { Invoke-AgentCodexScript 'codex-free.js' $args }
function claude-free { & node (Join-Path $AgentLauncherRoot 'orchestrator.js') @args }
function gemini-free { & node (Join-Path $AgentLauncherRoot 'gemini-free.js') @args }
function Add-AgentAntigravityPath {
    $directory = Join-Path $env:USERPROFILE '.gemini/bin'
    if (!(Test-Path -LiteralPath (Join-Path $directory 'agy.exe') -PathType Leaf)) { return }
    $normalized = [IO.Path]::GetFullPath($directory).TrimEnd('\')
    foreach ($entry in $env:Path -split ';') {
        if (!$entry.Trim()) { continue }
        try {
            $expanded = [Environment]::ExpandEnvironmentVariables($entry.Trim().Trim('"'))
            if ([IO.Path]::GetFullPath($expanded).TrimEnd('\') -ieq $normalized) { return }
        } catch { continue }
    }
    $env:Path = "$env:Path;$normalized"
}

Add-AgentAntigravityPath

function Get-AgentAntigravityExecutable {
    $cli = Get-Command agy.exe -CommandType Application -ErrorAction SilentlyContinue
    $candidates = @()
    $candidates += (Join-Path $env:USERPROFILE '.gemini/bin/agy.exe')
    $candidates += (Join-Path $env:LOCALAPPDATA 'agy/bin/agy.exe')
    if ($cli) { $candidates += $cli.Source }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    throw 'Could not find agy.exe in the Google installation directories or PATH.'
}

function antigravity-native {
    param([switch] $Check)
    $executable = Get-AgentAntigravityExecutable
    if ($Check) { & $executable --version; return }
    & node (Join-Path $AgentLauncherRoot 'antigravity.js') native $executable
}

function Invoke-AntigravityInput {
    param([hashtable] $InputData)
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
    $start.WorkingDirectory = (Get-Location).ProviderPath
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.EnvironmentVariables.Remove('GEMINI_API_KEY')
    $start.Arguments = '"' + (Join-Path $AgentLauncherRoot 'antigravity.js') + '"'
    $process = [System.Diagnostics.Process]::Start($start)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($InputData | ConvertTo-Json -Compress))
        $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $process.StandardInput.Close()
        $process.WaitForExit()
        $global:LASTEXITCODE = $process.ExitCode
    } finally { $process.Dispose() }
}

function antigravity-api {
    param(
        [switch] $ConfirmBillingDisabled,
        [switch] $Check,
        [switch] $AllowRegressionCommand,
        [switch] $VerifyFixture,
        [ValidateSet('gemini-3.5-flash-lite','gemini-3.1-flash-lite')]
        [string] $Model = 'gemini-3.5-flash-lite',
        [string] $Prompt
    )
    $executable = Get-AgentAntigravityExecutable
    if ($Check) { & $executable --version; return }
    if (!$ConfirmBillingDisabled -or [string]::IsNullOrWhiteSpace($Prompt)) {
        throw 'Supply -ConfirmBillingDisabled and -Prompt for an approved workspace.'
    }
    $key = $null
    $pointer = [IntPtr]::Zero
    $credential = $env:GEMINI_API_KEY
    try {
        if ([string]::IsNullOrWhiteSpace($credential)) {
            $key = Read-Host -Prompt 'Gemini API key from the billing-disabled project' -AsSecureString
            if (!$key -or !$key.Length) { throw 'No Gemini API key was supplied.' }
            $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
            $credential = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        }
        Invoke-AntigravityInput @{
            executable = $executable
            model = $Model
            prompt = $Prompt
            allowRegression = $AllowRegressionCommand.IsPresent
            verifyFixture = $VerifyFixture.IsPresent
            key = $credential
        }
    } finally {
        if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
        if ($key) { $key.Dispose() }
    }
}

function antigravity-free {
    param([switch] $Check, [switch] $AllowRegressionCommand, [string] $Prompt)
    $executable = Get-AgentAntigravityExecutable
    if ($Check) { & $executable --version; return }
    if ([string]::IsNullOrWhiteSpace($Prompt)) { throw 'Supply -Prompt for an approved workspace.' }
    Invoke-AntigravityInput @{
        mode = 'free'
        executable = $executable
        prompt = $Prompt
        allowRegression = $AllowRegressionCommand.IsPresent
    }
}

function ai-status { & node (Join-Path $AgentLauncherRoot 'diagnostics.js') status @args }
function ai-doctor { & node (Join-Path $AgentLauncherRoot 'diagnostics.js') doctor @args }
function ai-models { & node (Join-Path $AgentLauncherRoot 'diagnostics.js') models @args }
function ai-verify-omni { & node (Join-Path $AgentLauncherRoot 'verify-omniroute.js') }
function ai-gateway {
    param([ValidateSet('freellmapi','omniroute','fallback')] [string] $Mode)
    if ($Mode) { $env:AGENT_FREE_GATEWAY = $Mode.ToLowerInvariant() }
    if ($env:AGENT_FREE_GATEWAY) { $env:AGENT_FREE_GATEWAY } else { 'freellmapi' }
}
function ai-team {
    $previousAgy = $env:AGENT_AGY_EXE
    $previousCodex = $env:AGENT_CODEX_EXE
    try {
        try { $env:AGENT_AGY_EXE = Get-AgentAntigravityExecutable } catch { $env:AGENT_AGY_EXE = $null }
        try { $env:AGENT_CODEX_EXE = Get-AgentCodexExecutable } catch { $env:AGENT_CODEX_EXE = $null }
        & node (Join-Path $AgentLauncherRoot 'team.js') @args
    } finally {
        $env:AGENT_AGY_EXE = $previousAgy
        $env:AGENT_CODEX_EXE = $previousCodex
    }
}
function ai-resume { agent-auto --resume-free @args }

function agent-auto {
    if ($args.Count -and $args[0] -in '--antigravity-api','--antigravity-free') {
        $free = $args[0] -eq '--antigravity-free'
        if (($free -and $args.Count -ne 2) -or
            (!$free -and ($args.Count -ne 3 -or $args[2] -ne '-ConfirmBillingDisabled'))) {
            throw 'Usage: agent-auto --antigravity-free TASK.json or agent-auto --antigravity-api TASK.json -ConfirmBillingDisabled'
        }
        $branch = & git branch --show-current
        if ($LASTEXITCODE -ne 0 -or $branch -ne 'agent/antigravity') {
            throw 'Run Antigravity tasks from the agent/antigravity worktree.'
        }
        $task = Get-Content -LiteralPath $args[1] -Raw | ConvertFrom-Json
        if (($task.approvedForExternalInference -isnot [bool]) -or
            !$task.approvedForExternalInference -or ($task.prompt -isnot [string])) {
            throw 'Supply an approved Antigravity task with a prompt.'
        }
        if ($free) { antigravity-free -Prompt $task.prompt }
        else { antigravity-api -ConfirmBillingDisabled -Prompt $task.prompt }
        return
    }
    Invoke-AgentCodexScript 'agent-auto.js' $args
}
