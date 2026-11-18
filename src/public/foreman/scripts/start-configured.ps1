param(
  [string]$ConfigFile = 'local/config/foreman-runtime.env',
  [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'

try {
  $repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))
  $allowed = @('FACTORY_PAIRING_FILE', 'FACTORY_TASK_DIR', 'PIPELINE_CONFIG_FILE',
    'FACTORY_RUNTIME_DIR', 'FACTORY_ENV_FILE', 'FACTORY_DELIVERY_ENV_FILE', 'COURIER_UPDATE_MANIFEST',
    'COURIER_UPDATE_RECEIPT', 'HARMONY_SANDBOX_TRANSPORT', 'FACTORY_CATALOG_URL', 'FACTORY_CATALOG_SUBMIT_URL', 'HARMONY_EXTERNAL_INSTALL_ENABLED')
  $urlKeys = @('FACTORY_CATALOG_URL', 'FACTORY_CATALOG_SUBMIT_URL')
  $switchKeys = @('HARMONY_EXTERNAL_INSTALL_ENABLED')
  $pathKeys = @($allowed | Where-Object { $_ -ne 'HARMONY_SANDBOX_TRANSPORT' -and $urlKeys -notcontains $_ -and $switchKeys -notcontains $_ })
  $updateKeys = @('COURIER_UPDATE_MANIFEST', 'COURIER_UPDATE_RECEIPT')

  function LocalPath([string]$value, [bool]$directory, [bool]$allowMissingFile = $false) {
    if ($value -notmatch '^local[\\/][A-Za-z0-9._\\/-]+$' -or
        @($value -split '[\\/]' | Where-Object { $_ -eq '..' -or $_ -eq '.' }).Count -ne 0) {
      throw 'E_FOREMAN_CONFIG_PATH'
    }
    $path = [IO.Path]::GetFullPath((Join-Path $repo $value))
    if (-not $path.StartsWith($repo + [IO.Path]::DirectorySeparatorChar,
        [StringComparison]::OrdinalIgnoreCase)) { throw 'E_FOREMAN_CONFIG_PATH' }
    $cursor = $repo
    $parts = @($value -split '[\\/]')
    for ($i = 0; $i -lt $parts.Count; $i++) {
      $part = $parts[$i]
      $cursor = Join-Path $cursor $part
      if (-not (Test-Path -LiteralPath $cursor)) {
        if ($allowMissingFile -and $i -eq $parts.Count - 1) { return $path }
        throw 'E_FOREMAN_CONFIG_PATH'
      }
      $item = Get-Item -LiteralPath $cursor -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'E_FOREMAN_CONFIG_PATH'
      }
    }
    $info = Get-Item -LiteralPath $path -Force
    if ($directory -and -not $info.PSIsContainer) { throw 'E_FOREMAN_CONFIG_PATH' }
    if (-not $directory -and $info.PSIsContainer) { throw 'E_FOREMAN_CONFIG_PATH' }
    return $path
  }

  $configPath = LocalPath $ConfigFile $false
  $config = @{}
  foreach ($line in [IO.File]::ReadAllLines($configPath)) {
    $entry = $line.Trim()
    if (-not $entry -or $entry.StartsWith('#')) { continue }
    if ($entry -notmatch '^([A-Z_][A-Z0-9_]*)=(.*)$') { throw 'E_FOREMAN_CONFIG_FORMAT' }
    $key = $Matches[1]
    $value = $Matches[2].Trim()
    if ($allowed -notcontains $key -or $config.ContainsKey($key) -or -not $value) {
      throw 'E_FOREMAN_CONFIG_FORMAT'
    }
    $config[$key] = $value
  }
  foreach ($key in ($allowed | Where-Object { $updateKeys -notcontains $_ -and $urlKeys -notcontains $_ -and $switchKeys -notcontains $_ })) {
    if (-not $config.ContainsKey($key)) { throw 'E_FOREMAN_CONFIG_FORMAT' }
  }
  if ($config.ContainsKey($updateKeys[0]) -ne $config.ContainsKey($updateKeys[1])) {
    throw 'E_FOREMAN_CONFIG_FORMAT'
  }
  if (@('local', 'ssh') -notcontains $config['HARMONY_SANDBOX_TRANSPORT']) {
    throw 'E_FOREMAN_CONFIG_TRANSPORT'
  }
  if ($config.ContainsKey('HARMONY_EXTERNAL_INSTALL_ENABLED') -and
      @('0','1') -notcontains $config['HARMONY_EXTERNAL_INSTALL_ENABLED']) {
    throw 'E_FOREMAN_CONFIG_EXTERNAL_INSTALL'
  }
  if ($config['HARMONY_EXTERNAL_INSTALL_ENABLED'] -eq '1' -and
      $config['HARMONY_SANDBOX_TRANSPORT'] -ne 'ssh') {
    throw 'E_FOREMAN_CONFIG_EXTERNAL_INSTALL'
  }
  foreach ($key in $pathKeys) {
    if ($config.ContainsKey($key)) {
      $isDirectory = $key -eq 'FACTORY_TASK_DIR' -or $key -eq 'FACTORY_RUNTIME_DIR'
      $mayBeMissing = $key -eq 'COURIER_UPDATE_RECEIPT'
      $config[$key] = LocalPath $config[$key] $isDirectory $mayBeMissing
    }
  }
  foreach ($key in @('FACTORY_PAIRING_FILE', 'PIPELINE_CONFIG_FILE', 'COURIER_UPDATE_MANIFEST')) {
    if (-not $config.ContainsKey($key)) { continue }
    try { $null = [IO.File]::ReadAllText($config[$key]) | ConvertFrom-Json }
    catch { throw 'E_FOREMAN_CONFIG_JSON' }
  }
  if ($config.ContainsKey('COURIER_UPDATE_RECEIPT') -and
      (Test-Path -LiteralPath $config['COURIER_UPDATE_RECEIPT'])) {
    try { $null = [IO.File]::ReadAllText($config['COURIER_UPDATE_RECEIPT']) | ConvertFrom-Json }
    catch { throw 'E_FOREMAN_CONFIG_JSON' }
  }

  $node = (Get-Command node -ErrorAction Stop).Source
  $catalogModule = Join-Path $repo 'src/public/catalog/src/index.js'
  foreach ($key in $urlKeys) {
    if (-not $config.ContainsKey($key)) { continue }
    & $node -e 'try { require(process.argv[1]).httpsUrl(process.argv[2]); } catch { process.exitCode = 1; }' $catalogModule $config[$key] 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'E_FOREMAN_CONFIG_URL' }
  }
  $supervisor = Join-Path $repo 'src/public/foreman/src/supervisor.js'
  $priorRuntime = $env:FACTORY_RUNTIME_DIR
  $env:FACTORY_RUNTIME_DIR = $config['FACTORY_RUNTIME_DIR']
  try { $statusJson = & $node $supervisor --status 2>$null }
  finally { $env:FACTORY_RUNTIME_DIR = $priorRuntime }
  if ($LASTEXITCODE -ne 0) { throw 'E_FOREMAN_STATUS' }
  try { $status = $statusJson | ConvertFrom-Json }
  catch { throw 'E_FOREMAN_STATUS' }
  if ($status.controllerAlive -eq $true) {
    if ($ValidateOnly) { Write-Output 'validated; supervisor_running'; exit 0 }
    throw 'E_FOREMAN_RUNNING'
  }

  if ($ValidateOnly) { Write-Output 'validated'; exit 0 }
  foreach ($key in $allowed) {
    [Environment]::SetEnvironmentVariable($key,
      $(if ($config.ContainsKey($key)) { $config[$key] } else { $null }), 'Process')
  }
  $logs = Join-Path $repo 'local/logs'
  if (-not (Test-Path -LiteralPath $logs -PathType Container)) { throw 'E_FOREMAN_LOG_DIRECTORY' }
  $start = @{
    FilePath = $node
    ArgumentList = 'src/public/foreman/src/supervisor.js'
    WorkingDirectory = $repo
    WindowStyle = 'Hidden'
    RedirectStandardOutput = (Join-Path $logs 'foreman-supervisor.stdout.log')
    RedirectStandardError = (Join-Path $logs 'foreman-supervisor.stderr.log')
  }
  Start-Process @start | Out-Null
  Write-Output 'started'
  exit 0
} catch {
  $code = $_.Exception.Message
  if ($code -notmatch '^E_[A-Z0-9_]+$') { $code = 'E_FOREMAN_START_CONFIG' }
  [Console]::Error.WriteLine($code)
  exit 1
}
