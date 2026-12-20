$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (($root + '\').StartsWith(([IO.Path]::GetTempPath().TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Extract the ZIP to a writable folder outside Temp first, for example C:\LocalAgent.'
}
if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {
    throw 'Windows x64 is required.'
}
$runtime = Join-Path $root 'portable\python-3.13.12'
$python = Join-Path $runtime 'python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    Write-Host 'Preparing local Python 3.13.12...'
    $ProgressPreference = 'SilentlyContinue'
    $archive = Join-Path $root 'portable\python.zip'
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $archive))
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $sha = '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0'
    if (-not (Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $sha) {
        Invoke-WebRequest -UseBasicParsing -Uri 'https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip' -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $sha) { throw 'Python SHA-256 mismatch.' }
    $stage = $runtime + '-' + [Guid]::NewGuid().ToString('N')
    Expand-Archive -LiteralPath $archive -DestinationPath $stage
    [IO.Directory]::Move($stage, $runtime)
}
& $python -I (Join-Path $root 'windows\portable.py')
exit $LASTEXITCODE
