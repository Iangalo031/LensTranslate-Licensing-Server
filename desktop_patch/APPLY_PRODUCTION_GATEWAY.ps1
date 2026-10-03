param(
  [Parameter(Mandatory=$true)]
  [string]$Url
)

$ErrorActionPreference = 'Stop'
$patchDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $patchDir
$configPath = Join-Path $projectRoot 'app\config.py'
$licensingPath = Join-Path $projectRoot 'app\licensing.py'
$patchedLicensing = Join-Path $patchDir 'app\licensing.py'

if (!(Test-Path $configPath) -or !(Test-Path (Join-Path $projectRoot 'run.py'))) {
  throw 'Place desktop_patch directly inside LensTranslate-Windows2, then run this script from there.'
}
if ($Url -notmatch '^https://') { throw 'Production gateway URL must start with https://' }
$Url = $Url.TrimEnd('/')

Copy-Item $configPath "$configPath.production-backup" -Force
if (Test-Path $licensingPath) { Copy-Item $licensingPath "$licensingPath.production-backup" -Force }
Copy-Item $patchedLicensing $licensingPath -Force

$raw = Get-Content $configPath -Raw
$escaped = $Url.Replace('\\','\\\\').Replace('"','\\"')
if ($raw -match '(?m)^PRODUCTION_GATEWAY_URL\s*=') {
  $raw = [regex]::Replace($raw, '(?m)^PRODUCTION_GATEWAY_URL\s*=.*$', "PRODUCTION_GATEWAY_URL = `"$escaped`"")
} else {
  $raw = $raw -replace 'DEFAULT_GATEWAY_URL\s*=\s*os\.environ\.get\("LENS_TRANSLATE_GATEWAY_URL",\s*""\)\.strip\(\)', "PRODUCTION_GATEWAY_URL = `"$escaped`"`r`nDEFAULT_GATEWAY_URL = os.environ.get(`"LENS_TRANSLATE_GATEWAY_URL`", PRODUCTION_GATEWAY_URL).strip()"
}
Set-Content $configPath $raw -Encoding UTF8

$cache = Join-Path $projectRoot 'app\__pycache__'
if (Test-Path $cache) { Remove-Item $cache -Recurse -Force }

Write-Host ''
Write-Host 'LensTranslate production gateway configured:' -ForegroundColor Green
Write-Host $Url -ForegroundColor Cyan
Write-Host 'LENS_TRANSLATE_GATEWAY_URL can still temporarily override this for local testing.' -ForegroundColor DarkGray
