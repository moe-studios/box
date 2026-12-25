# The release job embeds its tag and the SHA-256 of each executable.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($arch) {
        'AMD64' { $cpu = 'x86_64'; $expected = '@windows-x86_64@' }
        'ARM64' { $cpu = 'aarch64'; $expected = '@windows-aarch64@' }
        default { throw "Unsupported Windows architecture: $arch" }
    }
    $dir = Join-Path $env:LOCALAPPDATA 'Programs\desuwa-box'
    $null = New-Item -ItemType Directory -Force -Path $dir
    $tmp = Join-Path $dir ([IO.Path]::GetRandomFileName())
    $exe = Join-Path $dir 'desuwa-box.exe'
    try {
        $url = "https://github.com/moe-studios/box/releases/download/@tag@/desuwa-box-windows-$cpu.exe"
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmp
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $tmp).Hash -ne $expected) {
            throw 'Checksum mismatch. Nothing installed.'
        }
        Move-Item -LiteralPath $tmp -Destination $exe -Force
    } finally {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $dir) {
        [Environment]::SetEnvironmentVariable('Path', ("$userPath;$dir").TrimStart(';'), 'User')
    }
    if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$dir;$env:Path" }
    Write-Host "Installed @tag@ at $exe. Run: desuwa-box login"
}
