# Распознавание текста встроенным OCR Windows (Windows.Media.Ocr). Ничего не скачивает и не устанавливает.
# Использование: powershell -NoProfile -File ocr.ps1 -Path <картинка> [-Lang en-US] [-Scale 2]
# Печатает JSON: { width, height, lines: [ { text, x, y, w, h, words: [ { text, x, y, w, h } ] } ] }
# Координаты даны в пикселях исходной картинки.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Lang = 'en-US',
  [double]$Scale = 1.0,
  [string]$Region = '' # «x,y,ширина,высота»: читать только эту часть; координаты в ответе всё равно от всей картинки
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
  Select-Object -First 1

function Await($op, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}

$full = (Resolve-Path -LiteralPath $Path).Path
$stream = $null; $bitmap = $null
try {
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($full)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$width = [int]$decoder.PixelWidth
$height = [int]$decoder.PixelHeight

# Увеличение картинки перед распознаванием помогает на мелком шрифте, но у движка есть предел размера стороны
$maxSide = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
$rx = 0; $ry = 0; $rw = $width; $rh = $height
if ($Region) {
  $p = $Region.Split(',')
  $rx = [Math]::Max(0, [int]$p[0]); $ry = [Math]::Max(0, [int]$p[1])
  $rw = [Math]::Min($width - $rx, [int]$p[2]); $rh = [Math]::Min($height - $ry, [int]$p[3])
}
$Scale = [Math]::Min($Scale, $maxSide / [Math]::Max($rw, $rh))
$transform = New-Object Windows.Graphics.Imaging.BitmapTransform
if ($Scale -ne 1.0) {
  $transform.ScaledWidth = [uint32][Math]::Round($width * $Scale)
  $transform.ScaledHeight = [uint32][Math]::Round($height * $Scale)
  $transform.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
}
if ($Region) {
  # вырез задаётся в пикселях уже увеличенной картинки
  $bounds = New-Object Windows.Graphics.Imaging.BitmapBounds
  $bounds.X = [uint32][Math]::Floor($rx * $Scale); $bounds.Y = [uint32][Math]::Floor($ry * $Scale)
  $bounds.Width = [uint32][Math]::Floor($rw * $Scale); $bounds.Height = [uint32][Math]::Floor($rh * $Scale)
  $transform.Bounds = $bounds
}
$bitmap = Await ($decoder.GetSoftwareBitmapAsync(
    [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
    [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
    $transform,
    [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
    [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])

$language = New-Object Windows.Globalization.Language($Lang)
if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($language)) {
  throw "OCR language '$Lang' is not installed in Windows"
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

function Box($rect) {
  [ordered]@{
    x = [Math]::Round($rect.X / $Scale + $rx, 1); y = [Math]::Round($rect.Y / $Scale + $ry, 1)
    w = [Math]::Round($rect.Width / $Scale, 1); h = [Math]::Round($rect.Height / $Scale, 1)
  }
}

$lines = @()
foreach ($line in $result.Lines) {
  $words = @()
  $minX = [double]::MaxValue; $minY = [double]::MaxValue; $maxX = 0.0; $maxY = 0.0
  foreach ($w in $line.Words) {
    $r = $w.BoundingRect
    $b = Box $r
    $words += [ordered]@{ text = $w.Text; x = $b.x; y = $b.y; w = $b.w; h = $b.h }
    $minX = [Math]::Min($minX, $r.X); $minY = [Math]::Min($minY, $r.Y)
    $maxX = [Math]::Max($maxX, $r.X + $r.Width); $maxY = [Math]::Max($maxY, $r.Y + $r.Height)
  }
  if ($words.Count -eq 0) { continue }
  $lines += [ordered]@{
    text = $line.Text
    x = [Math]::Round($minX / $Scale + $rx, 1); y = [Math]::Round($minY / $Scale + $ry, 1)
    w = [Math]::Round(($maxX - $minX) / $Scale, 1); h = [Math]::Round(($maxY - $minY) / $Scale, 1)
    words = $words
  }
}

# Угол, на который движок «выпрямил» текст: если он не ноль, координаты строк в другой системе и им нельзя верить
$angle = 0.0
if ($null -ne $result.TextAngle) { $angle = [Math]::Round([double]$result.TextAngle, 2) }
[ordered]@{ width = $width; height = $height; angle = $angle; lines = $lines } | ConvertTo-Json -Depth 6 -Compress
} finally {
  if ($bitmap) { $bitmap.Dispose() }
  if ($stream) { $stream.Dispose() }
}
