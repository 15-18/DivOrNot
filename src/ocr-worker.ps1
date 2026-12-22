# Постоянно работающий помощник распознавания: PowerShell и библиотеки Windows загружаются один раз, а не на каждый шаг.
# Читает из stdin по строке JSON { id, script, args } (только ASCII), выполняет ocr.ps1 или stack.ps1 и отвечает строкой
# JSON { id, ok, out | error }. Заканчивается, когда программа закрывает stdin.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$allowed = @('ocr.ps1', 'stack.ps1', 'ocr-langs.ps1')

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $start = $line.IndexOf('{')
  if ($start -lt 0) { continue }
  $id = 0
  try {
    $job = $line.Substring($start) | ConvertFrom-Json
    $id = $job.id
    if ($allowed -notcontains $job.script) { throw 'unknown script' }
    $params = @{}
    foreach ($p in $job.args.PSObject.Properties) { $params[$p.Name] = $p.Value }
    $out = (& (Join-Path $PSScriptRoot $job.script) @params | Out-String)
    $answer = @{ id = $id; ok = $true; out = $out }
  } catch {
    $answer = @{ id = $id; ok = $false; error = "$($_.Exception.Message)" }
  }
  [Console]::Out.WriteLine(($answer | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
