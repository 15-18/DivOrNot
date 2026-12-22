# Постоянно работающий помощник: по команде «copy» нажимает Ctrl+C (одно нажатие на одну команду).
# Игра по Ctrl+C на предмете под курсором кладёт его текст в буфер обмена. Больше ничего не делает.
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
}
'@
# Игра читает клавиатуру по сканкодам: клавиша без сканкода для неё не та же самая, что настоящая.
# Поэтому и нажатия, и особенно «отпустить D» идут с настоящим сканкодом.
function Send-Key([byte]$vk, [bool]$up) {
  $scan = [byte][K]::MapVirtualKey([uint32]$vk, 0)
  [K]::keybd_event($vk, $scan, $(if ($up) { 2 } else { 0 }), [UIntPtr]::Zero)
}
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Trim().Split(' ')
  if ($parts[0] -eq 'warm') {
    # Прогрев при запуске: первое «up» в холодном процессе выполняется заметно дольше (разбор и компиляция), и игра успевает увидеть D.
    # Проходим тем же путём, что и настоящее отпускание, но с кодом 0xFF (в Windows он зарезервирован и ничего не значит).
    [void][K]::GetAsyncKeyState(0x11)
    Send-Key 0xFF $true
    [Console]::Out.WriteLine('ok'); [Console]::Out.Flush()
  }
  elseif ($parts[0] -eq 'up') {
    # «up <код клавиши вызова>»: клавиша вызова (D из Ctrl+D) ещё зажата, а у D в игре своё действие (персонаж идёт к курсору).
    # Программа забрала нажатие D себе, но игра читает клавиатуру по-своему, поэтому D сразу «отпускаем».
    $trigger = 0
    if ($parts.Length -gt 1) { [void][int]::TryParse($parts[1], [ref]$trigger) }
    if ($trigger -gt 0 -and $trigger -lt 255) { Send-Key ([byte]$trigger) $true }
    [Console]::Out.WriteLine('ok'); [Console]::Out.Flush()
  }
  elseif ($parts[0] -eq 'copy') {
    # Если Ctrl уже зажат (клавиша вызова Ctrl+D), отдельно его не нажимаем и не отпускаем
    $ctrlHeld = ([K]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0
    if (-not $ctrlHeld) { Send-Key 0x11 $false }
    Send-Key 0x43 $false
    Start-Sleep -Milliseconds 15
    Send-Key 0x43 $true
    if (-not $ctrlHeld) { Send-Key 0x11 $true }
    [Console]::Out.WriteLine('ok'); [Console]::Out.Flush()
  }
}
