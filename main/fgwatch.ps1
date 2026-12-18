# Постоянно работающий помощник: сообщает, какое окно сейчас активно, когда оно меняется.
# Нужен, чтобы горячие клавиши действовали только в игре. Читает лишь номер процесса, его имя и заголовок окна.
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
}
'@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$last = ''
while ($true) {
  $h = [W]::GetForegroundWindow()
  $id = [uint32]0
  [void][W]::GetWindowThreadProcessId($h, [ref]$id)
  $title = New-Object System.Text.StringBuilder 256
  [void][W]::GetWindowText($h, $title, 256)
  $name = ''
  try { $name = [System.Diagnostics.Process]::GetProcessById([int]$id).ProcessName } catch { }
  $line = "$id`t$name`t$($title.ToString())"
  if ($line -ne $last) {
    $last = $line
    # программу закрыли, а помощник остался: запись в закрытый канал завершает его
    try { [Console]::Out.WriteLine($line); [Console]::Out.Flush() } catch { break }
  }
  if (-not (Get-Process -Id $args[0] -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
