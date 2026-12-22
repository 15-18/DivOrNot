# Screen grabber that keeps running (see grab.js). Copies a rectangle of the screen into memory with plain GDI and scales it.
# This is far cheaper than a full-screen capture: the small copy costs about 2 ms of CPU instead of about 100 ms.
# Input, one line per request on stdin:   G <id> <x> <y> <w> <h> <dw> <dh>   (rectangle in physical pixels -> dw x dh picture)
# Output on stdout: "R" once ready, then per request "F <id> <length>" + a line break + that many bytes of BGRA rows from top to bottom
# (alpha 255), or "E <id> <message>". The picture is only passed on to the program; nothing is written to disk.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Grab {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO bi, uint usage, out IntPtr bits, IntPtr sec, uint off);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr d, int dx, int dy, int dw, int dh, IntPtr s, int sx, int sy, int sw, int sh, uint rop);
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public uint biSize; public int biWidth, biHeight; public ushort biPlanes, biBitCount; public uint biCompression, biSizeImage; public int biXPels, biYPels; public uint biClrUsed, biClrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER h; public uint c0; }
  public static byte[] Region(int x, int y, int w, int h, int dw, int dh) {
    if (w <= 0 || h <= 0 || dw <= 0 || dh <= 0 || dw > 8192 || dh > 8192) throw new ArgumentException("bad size");
    IntPtr screen = GetDC(IntPtr.Zero);
    if (screen == IntPtr.Zero) throw new InvalidOperationException("no screen");
    IntPtr mem = CreateCompatibleDC(screen), bmp = IntPtr.Zero, old = IntPtr.Zero;
    try {
      BITMAPINFO bi = new BITMAPINFO(); bi.h.biSize = 40; bi.h.biWidth = dw; bi.h.biHeight = -dh; bi.h.biPlanes = 1; bi.h.biBitCount = 32;
      IntPtr bits; bmp = CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
      if (bmp == IntPtr.Zero) throw new InvalidOperationException("no bitmap");
      old = SelectObject(mem, bmp);
      if (dw == w && dh == h) { } else SetStretchBltMode(mem, 3); // 3 = COLORONCOLOR: fast, no blur
      if (!StretchBlt(mem, 0, 0, dw, dh, screen, x, y, w, h, 0x00CC0020)) throw new InvalidOperationException("copy failed");
      byte[] outb = new byte[dw * dh * 4];
      Marshal.Copy(bits, outb, 0, outb.Length);
      for (int i = 3; i < outb.Length; i += 4) outb[i] = 255;
      return outb;
    } finally {
      if (old != IntPtr.Zero) SelectObject(mem, old);
      if (bmp != IntPtr.Zero) DeleteObject(bmp);
      DeleteDC(mem); ReleaseDC(IntPtr.Zero, screen);
    }
  }
}
"@
[void][Grab]::SetProcessDPIAware()
$out = [Console]::OpenStandardOutput()
$ascii = [System.Text.Encoding]::ASCII
function Send([string]$text, [byte[]]$data) {
  $head = $ascii.GetBytes($text + "`n")
  $out.Write($head, 0, $head.Length)
  if ($data) { $out.Write($data, 0, $data.Length) }
  $out.Flush()
}
Send 'R' $null
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Trim() -split ' '
  if ($p.Length -ne 8 -or $p[0] -ne 'G') { continue }
  $id = $p[1]
  try {
    $n = $p[2..7] | ForEach-Object { [int]$_ }
    $bytes = [Grab]::Region($n[0], $n[1], $n[2], $n[3], $n[4], $n[5])
    Send "F $id $($bytes.Length)" $bytes
  } catch {
    Send "E $id $(($_.Exception.Message -replace '[^\x20-\x7e]', '?'))" $null
  }
}
