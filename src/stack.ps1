# Склеивает вырезки строк списка в одну картинку: каждая вырезка увеличивается, переводится в серый цвет и получает
# повышенный контраст. Так OCR лучше читает мелкий шрифт («3x», цифры уровня). Ничего не скачивает и не устанавливает.
# Использование: powershell -NoProfile -File stack.ps1 -Path <картинка> -Out <png> -SegFile <json> -K 4 -Width <w> -Height <h>
# SegFile: [ { x, y, w, h, yOff } ] в пикселях исходной картинки; yOff - где вырезка лежит в итоговой картинке.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][string]$SegFile,
  [double]$K = 4,
  [int]$Pad = 12,
  [Parameter(Mandatory = $true)][int]$Width,
  [Parameter(Mandatory = $true)][int]$Height
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$segs = Get-Content -Raw -LiteralPath $SegFile | ConvertFrom-Json
$img = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Path).Path)
# снимок освобождается и при ошибке: помощник живёт долго, и занятый файл потом не удалить
$bmp = $null; $g = $null
try {
$bmp = New-Object System.Drawing.Bitmap $Width, $Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::Black)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

# серый + контраст 1.8 (как filter: grayscale(1) contrast(1.8) в браузере)
$c = 1.8
$m = New-Object System.Drawing.Imaging.ColorMatrix
$m.Matrix00 = 0.2126 * $c; $m.Matrix10 = 0.7152 * $c; $m.Matrix20 = 0.0722 * $c
$m.Matrix01 = 0.2126 * $c; $m.Matrix11 = 0.7152 * $c; $m.Matrix21 = 0.0722 * $c
$m.Matrix02 = 0.2126 * $c; $m.Matrix12 = 0.7152 * $c; $m.Matrix22 = 0.0722 * $c
$m.Matrix33 = 1; $m.Matrix44 = 1
$t = (1 - $c) / 2
$m.Matrix40 = $t; $m.Matrix41 = $t; $m.Matrix42 = $t
$ia = New-Object System.Drawing.Imaging.ImageAttributes
$ia.SetColorMatrix($m)

foreach ($s in $segs) {
  $dest = New-Object System.Drawing.Rectangle $Pad, ([int]$s.yOff), ([int][Math]::Ceiling($s.w * $K)), ([int][Math]::Ceiling($s.h * $K))
  $g.DrawImage($img, $dest, [int]$s.x, [int]$s.y, [int]$s.w, [int]$s.h, [System.Drawing.GraphicsUnit]::Pixel, $ia)
}
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  if ($g) { $g.Dispose() }
  if ($bmp) { $bmp.Dispose() }
  $img.Dispose()
}
