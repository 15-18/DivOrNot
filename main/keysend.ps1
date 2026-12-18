# Постоянно работающий помощник: по команде «copy» нажимает Ctrl+C (одно нажатие на одну команду).
# Игра по Ctrl+C на предмете под курсором кладёт его текст в буфер обмена. Больше ничего не делает.
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
}
'@
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq 'copy') {
    # Если Ctrl уже зажат (клавиша вызова Ctrl+D), отдельно его не нажимаем и не отпускаем
    $ctrlHeld = ([K]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0
    if (-not $ctrlHeld) { [K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero) }
    [K]::keybd_event(0x43, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 15
    [K]::keybd_event(0x43, 0, 2, [UIntPtr]::Zero)
    if (-not $ctrlHeld) { [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero) }
    [Console]::Out.WriteLine('ok'); [Console]::Out.Flush()
  }
}
