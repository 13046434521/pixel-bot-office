# Rebuilds the bundled 128x128 PNG avatar thumbnails from local bot homes.
# Read-only source: %USERPROFILE%\.orca\bots\*\bot.json (id/name only) and avatar.png.
# Never touches .enc, cookies, tokens or any other bot-home file.
param(
  [string]$BotsRoot = (Join-Path $env:USERPROFILE '.orca\bots'),
  [string]$OutDir = (Join-Path $PSScriptRoot '..\src\panel\assets\avatars')
)

Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$generated = 0

foreach ($dir in Get-ChildItem -LiteralPath $BotsRoot -Directory) {
  $botJson = Join-Path $dir.FullName 'bot.json'
  $avatar = Join-Path $dir.FullName 'avatar.png'
  if (-not (Test-Path -LiteralPath $botJson) -or -not (Test-Path -LiteralPath $avatar)) { continue }

  try {
    $meta = Get-Content -LiteralPath $botJson -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch { continue }
  $botId = [string]$meta.id
  if (-not $botId -or $botId -notmatch '^[A-Za-z0-9_-]+$') { continue }

  $source = $null
  $bitmap = $null
  $graphics = $null
  try {
    $source = [System.Drawing.Image]::FromFile($avatar)
    $bitmap = New-Object System.Drawing.Bitmap 128, 128
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([System.Drawing.Color]::White)

    $side = [Math]::Min($source.Width, $source.Height)
    $srcX = [int](($source.Width - $side) / 2)
    $srcY = [int](($source.Height - $side) / 2)
    $destRect = New-Object System.Drawing.Rectangle 0, 0, 128, 128
    $srcRect = New-Object System.Drawing.Rectangle $srcX, $srcY, $side, $side
    $graphics.DrawImage($source, $destRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)

    $outputPath = Join-Path $OutDir ($botId + '.png')
    $bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $generated += 1
  } catch {
    Write-Warning "Skipped $($dir.Name): $($_.Exception.Message)"
  } finally {
    if ($graphics) { $graphics.Dispose() }
    if ($bitmap) { $bitmap.Dispose() }
    if ($source) { $source.Dispose() }
  }
}

Write-Output "Generated $generated avatar thumbnail(s) in $OutDir"
