# scripts/check-prod-build.ps1: Windows version of scripts/check-prod-build.sh.
#
# Builds the production images exactly as the server does
# (docker compose -f docker-compose.prod.yml ... build) from a clean export of a git
# revision, so only committed files are in each build context. Builds only: nothing
# is started, pushed or deployed. .env.prod.example supplies the variables compose
# needs to read the file; no secret is used.
#
#   powershell -File scripts/check-prod-build.ps1 [-Rev HEAD]
param([string]$Rev = "HEAD")
# Docker writes progress to stderr; failures are detected by exit codes, not by stderr output.
$ErrorActionPreference = "Continue"

$root = (git rev-parse --show-toplevel).Trim()
$work = Join-Path ([IO.Path]::GetTempPath()) ("lazarus-prodcheck-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $tarFile = Join-Path $work "src.tar"
    git -C $root archive --format=tar -o $tarFile $Rev
    if ($LASTEXITCODE -ne 0) { throw "git archive failed" }
    tar -x -f $tarFile -C $work
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    Remove-Item $tarFile
    Push-Location $work
    try {
        docker compose -f docker-compose.prod.yml --env-file .env.prod.example -p lazarus-prodcheck build
        if ($LASTEXITCODE -ne 0) { throw "docker compose -f docker-compose.prod.yml build failed" }
    } finally {
        Pop-Location
    }
    Write-Output ("Production images built from " + (git -C $root rev-parse --short $Rev).Trim() + ".")
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
