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
function agent-auto { Invoke-AgentCodexScript 'agent-auto.js' $args }

function antigravity-api {
    param([switch] $ConfirmBillingDisabled, [switch] $Check)
    $cli = Get-Command agy.exe -CommandType Application -ErrorAction SilentlyContinue
    $executable = if ($cli) { $cli.Source } else { Join-Path $env:LOCALAPPDATA 'agy/bin/agy.exe' }
    if (!(Test-Path -LiteralPath $executable -PathType Leaf)) {
        throw 'Google Antigravity CLI is not installed. See https://antigravity.google/docs/cli/tutorial/'
    }
    if ($Check) {
        & $executable --version
        return
    }
    if (!$ConfirmBillingDisabled) {
        throw 'Confirm Cloud Billing is disabled on the key project before launching.'
    }
    $settingsPath = Join-Path $env:USERPROFILE '.gemini/antigravity-cli/settings.json'
    if (!(Test-Path -LiteralPath $settingsPath -PathType Leaf) -or
        (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).modelProvider -cne 'gemini') {
        throw 'Antigravity must already be configured with modelProvider=gemini. Existing authentication settings were preserved.'
    }
    if ($env:GOOGLE_GEMINI_BASE_URL -or $env:AGY_ADC_AUTH -or $env:GOOGLE_GENAI_USE_VERTEXAI) {
        throw 'Start from a shell without Gemini endpoint or cloud authentication overrides.'
    }
    $key = Read-Host -Prompt 'Gemini API key from the billing-disabled project' -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
    try {
        $start = New-Object System.Diagnostics.ProcessStartInfo
        $start.FileName = $executable
        $start.WorkingDirectory = (Get-Location).ProviderPath
        $start.UseShellExecute = $false
        $start.Arguments = '--model gemini-2.5-flash-lite --mode plan --sandbox'
        $start.EnvironmentVariables['GEMINI_API_KEY'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        $process = [System.Diagnostics.Process]::Start($start)
        try { $process.WaitForExit() } finally { $process.Dispose() }
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $key.Dispose()
    }
}
