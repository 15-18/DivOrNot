// Маленький помощник DivOrNot: то же, что делали четыре скрипта PowerShell (keysend, keyhook, fgwatch, grab-worker), но без
// самого PowerShell в памяти (около 60 МБ на каждый). Запускается программой в одной из ролей и говорит с ней теми же строками
// по стандартному вводу и выводу. Роли живут в разных процессах: долгий снимок экрана не задерживает клавиатуру.
//   divornot-helper send                 нажать Ctrl+C или «отпустить» клавишу вызова
//   divornot-helper hook <pid программы>  забрать клавиши оценки раньше игры
//   divornot-helper watch <pid программы> сообщать, какое окно активно
//   divornot-helper grab                  копировать прямоугольник экрана в память
//   divornot-helper check                 ничего не делать (проверка, что помощнику дают запускаться)
// Ничего не пишет на диск, не ходит в сеть, память и процесс игры не трогает.
// Собирается компилятором .NET Framework, который есть в Windows (tools/build-helper.js), поэтому синтаксис C# 5.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: AssemblyTitle("DivOrNot helper")]
[assembly: AssemblyProduct("DivOrNot")]
[assembly: AssemblyDescription("Keys, active window and screen region for DivOrNot")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Native {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

  static uint namedPid;
  static string namedTitle, namedAs = "";

  // Активное окно: номер процесса, имя процесса и заголовок
  public static void Foreground(out uint pid, out string name, out string title) {
    IntPtr window = GetForegroundWindow();
    GetWindowThreadProcessId(window, out pid);
    StringBuilder text = new StringBuilder(256);
    GetWindowText(window, text, 256);
    title = text.ToString();
    // .NET ради одного имени перебирает все процессы: спрашиваем, только когда сменилось окно
    lock (typeof(Native)) {
      if (pid != namedPid || title != namedTitle) {
        namedPid = pid;
        namedTitle = title;
        namedAs = "";
        try { using (Process p = Process.GetProcessById((int)pid)) namedAs = p.ProcessName; } catch { }
      }
      name = namedAs;
    }
  }
}

// Стандартный вывод: строки и куски байтов. Закрытый канал значит, что программы больше нет.
static class Pipe {
  static readonly Stream output = Console.OpenStandardOutput();
  static readonly object gate = new object();
  public static void Line(string text) { Send(text, null, 0); }
  public static void Send(string text, byte[] data, int length) {
    byte[] head = Encoding.UTF8.GetBytes(text + "\n");
    lock (gate) {
      try {
        output.Write(head, 0, head.Length);
        if (data != null) output.Write(data, 0, length);
        output.Flush();
      } catch { Environment.Exit(0); }
    }
  }
}

// ---------- нажатие клавиш (бывший keysend.ps1): одна команда — одно нажатие ----------
static class Sender {
  // Игра читает клавиатуру по сканкодам: клавиша без сканкода для неё не та же самая, что настоящая
  static void Key(byte vk, bool up) {
    byte scan = (byte)Native.MapVirtualKey(vk, 0);
    Native.keybd_event(vk, scan, up ? 2u : 0u, UIntPtr.Zero);
  }

  public static void Run() {
    Pipe.Line("ready");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] parts = line.Trim().Split(' ');
      if (parts[0] == "warm") {
        // прогрев тем же путём, что настоящее отпускание, с кодом 0xFF (в Windows он зарезервирован и ничего не значит)
        Native.GetAsyncKeyState(0x11);
        Key(0xFF, true);
      } else if (parts[0] == "up") {
        // клавиша вызова (D из Ctrl+D) ещё зажата, а у D в игре своё действие: «отпускаем» её для игры
        int trigger = 0;
        if (parts.Length > 1) int.TryParse(parts[1], out trigger);
        if (trigger > 0 && trigger < 255) Key((byte)trigger, true);
      } else if (parts[0] == "copy") {
        // если Ctrl уже зажат (клавиша вызова Ctrl+D), отдельно его не нажимаем и не отпускаем
        bool ctrlHeld = (Native.GetAsyncKeyState(0x11) & 0x8000) != 0;
        if (!ctrlHeld) Key(0x11, false);
        Key(0x43, false);
        Thread.Sleep(15);
        Key(0x43, true);
        if (!ctrlHeld) Key(0x11, true);
      } else continue;
      Pipe.Line("ok");
    }
  }
}

// ---------- перехватчик клавиш (бывший keyhook.ps1) ----------
// Видит все нажатия (иначе Windows не умеет), но реагирует только на заданные сочетания,
// ничего не записывает и не передаёт: наружу уходит лишь строка «hit <имя клавиши>».
static class Hook {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct KBD { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr hwnd, IntPtr id, uint ms, IntPtr proc);

  class Binding { public string Id; public int Mods; public uint Vk; }
  static volatile Binding[] bindings = new Binding[0];
  static volatile bool gameOnly = true;
  static int owner;
  static readonly Dictionary<uint, int> held = new Dictionary<uint, int>(); // забранные клавиши: код и время последнего нажатия
  static readonly HookProc proc = Callback;
  static IntPtr hook = IntPtr.Zero;

  // ответ пишется из другого потока: перехватчик не должен задерживать клавиатуру
  static void Say(string line) { ThreadPool.QueueUserWorkItem(delegate { Pipe.Line(line); }); }

  static bool Down(int vk) { return (Native.GetAsyncKeyState(vk) & 0x8000) != 0; }
  static int Mods() { return (Down(0x11) ? 1 : 0) | (Down(0x12) ? 2 : 0) | (Down(0x10) ? 4 : 0) | (Down(0x5B) || Down(0x5C) ? 8 : 0); }

  // те же правила, что в game-watch.js: игра или окна самой программы
  static bool Allowed() {
    if (!gameOnly) return true;
    uint pid;
    string name, title;
    Native.Foreground(out pid, out name, out title);
    if (pid == owner) return true;
    return Regex.IsMatch(name, "^(PathOfExile|GeForceNOW)", RegexOptions.IgnoreCase) && Regex.IsMatch(title, @"^Path of Exile 2(\b|$)", RegexOptions.IgnoreCase);
  }

  static IntPtr Callback(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      KBD key = (KBD)Marshal.PtrToStructure(lParam, typeof(KBD));
      int message = wParam.ToInt32();
      if (message == 0x100 || message == 0x104) {
        int last;
        // автоповтор уже забранной клавиши тоже не отдаём; если отпускание потерялось, запись устаревает сама
        if (held.TryGetValue(key.vk, out last) && Environment.TickCount - last < 1500) { held[key.vk] = Environment.TickCount; return (IntPtr)1; }
        held.Remove(key.vk);
        Binding[] list = bindings;
        for (int i = 0; i < list.Length; i++) {
          if (list[i].Vk != key.vk || list[i].Mods != Mods() || !Allowed()) continue;
          held[key.vk] = Environment.TickCount;
          Say("hit " + list[i].Id);
          return (IntPtr)1;
        }
      }
      else if ((message == 0x101 || message == 0x105) && held.Remove(key.vk)) return (IntPtr)1;
    }
    return CallNextHookEx(hook, code, wParam, lParam);
  }

  static void Install() {
    IntPtr old = hook;
    hook = SetWindowsHookEx(13, proc, GetModuleHandle(null), 0); // WH_KEYBOARD_LL
    if (old != IntPtr.Zero) UnhookWindowsHookEx(old);
  }

  // «keys <только в игре 0/1> имя:модификаторы:код ...» (Ctrl=1, Alt=2, Shift=4)
  static void Configure(string line) {
    int at = line.IndexOf("keys ", StringComparison.Ordinal);
    if (at < 0) return;
    string[] parts = line.Substring(at).Trim().Split(' ');
    if (parts.Length < 2) return;
    gameOnly = parts[1] == "1";
    List<Binding> list = new List<Binding>();
    for (int i = 2; i < parts.Length; i++) {
      string[] p = parts[i].Split(':');
      int mods; uint vk;
      if (p.Length == 3 && int.TryParse(p[1], out mods) && uint.TryParse(p[2], out vk)) list.Add(new Binding { Id = p[0], Mods = mods, Vk = vk });
    }
    bindings = list.ToArray();
    Say("set " + list.Count);
  }

  public static void Run(int ownerPid) {
    owner = ownerPid;
    Install();
    if (hook == IntPtr.Zero) return;
    Pipe.Line("ready"); // сразу и до чтения команд: ответ на команду не должен обогнать готовность
    Thread reader = new Thread(delegate() {
      string line;
      while ((line = Console.In.ReadLine()) != null) Configure(line);
      Environment.Exit(0);
    });
    reader.IsBackground = true;
    reader.Start();
    // Windows молча снимает перехватчик, если тот однажды не успел ответить: время от времени ставим заново
    SetTimer(IntPtr.Zero, IntPtr.Zero, 10000, IntPtr.Zero);
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
      if (msg.message == 0x113 && held.Count == 0) Install(); // WM_TIMER
    }
  }
}

// ---------- активное окно (бывший fgwatch.ps1) ----------
static class Watch {
  public static void Run(int ownerPid) {
    Process owner;
    try { owner = Process.GetProcessById(ownerPid); } catch { return; }
    string last = "";
    while (!owner.HasExited) {
      uint pid;
      string name, title;
      Native.Foreground(out pid, out name, out title);
      string line = pid + "\t" + name + "\t" + title.Replace('\n', ' ').Replace('\r', ' ');
      if (line != last) { last = line; Pipe.Line(line); }
      Thread.Sleep(250);
    }
  }
}

// ---------- кусок экрана (бывший grab-worker.ps1) ----------
// «G <номер> <x> <y> <w> <h> <dw> <dh>» → «F <номер> <длина>» и столько же байт BGRA сверху вниз, либо «E <номер> <ошибка>».
// Картинка уходит только программе, на диск ничего не пишется.
static class Grab {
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

  static byte[] buffer = new byte[0]; // один на все снимки: новый на каждый взгляд раздувал бы память

  static int Region(int x, int y, int w, int h, int dw, int dh) {
    if (w <= 0 || h <= 0 || dw <= 0 || dh <= 0 || dw > 8192 || dh > 8192) throw new ArgumentException("bad size");
    IntPtr screen = GetDC(IntPtr.Zero);
    if (screen == IntPtr.Zero) throw new InvalidOperationException("no screen");
    IntPtr mem = CreateCompatibleDC(screen), bmp = IntPtr.Zero, old = IntPtr.Zero;
    try {
      BITMAPINFO bi = new BITMAPINFO(); bi.h.biSize = 40; bi.h.biWidth = dw; bi.h.biHeight = -dh; bi.h.biPlanes = 1; bi.h.biBitCount = 32;
      IntPtr bits;
      bmp = CreateDIBSection(screen, ref bi, 0, out bits, IntPtr.Zero, 0);
      if (bmp == IntPtr.Zero) throw new InvalidOperationException("no bitmap");
      old = SelectObject(mem, bmp);
      if (dw != w || dh != h) SetStretchBltMode(mem, 3); // COLORONCOLOR: быстро и без размытия
      if (!StretchBlt(mem, 0, 0, dw, dh, screen, x, y, w, h, 0x00CC0020)) throw new InvalidOperationException("copy failed");
      int length = dw * dh * 4;
      if (buffer.Length < length) buffer = new byte[length];
      Marshal.Copy(bits, buffer, 0, length);
      for (int i = 3; i < length; i += 4) buffer[i] = 255;
      return length;
    } finally {
      if (old != IntPtr.Zero) SelectObject(mem, old);
      if (bmp != IntPtr.Zero) DeleteObject(bmp);
      DeleteDC(mem);
      ReleaseDC(IntPtr.Zero, screen);
    }
  }

  public static void Run() {
    Native.SetProcessDPIAware();
    Pipe.Line("R");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] p = line.Trim().Split(' ');
      if (p.Length != 8 || p[0] != "G") continue;
      try {
        int[] n = new int[6];
        for (int i = 0; i < 6; i++) n[i] = int.Parse(p[i + 2]);
        int length = Region(n[0], n[1], n[2], n[3], n[4], n[5]);
        Pipe.Send("F " + p[1] + " " + length, buffer, length);
      } catch (Exception e) {
        Pipe.Line("E " + p[1] + " " + Regex.Replace(e.Message, @"[^\x20-\x7e]", "?"));
      }
    }
  }
}

static class Program {
  static int Main(string[] args) {
    string role = args.Length > 0 ? args[0] : "";
    int owner = 0;
    if (args.Length > 1) int.TryParse(args[1], out owner);
    if (role == "check") return 0;
    if (role == "send") Sender.Run();
    else if (role == "hook" && owner > 0) Hook.Run(owner);
    else if (role == "watch" && owner > 0) Watch.Run(owner);
    else if (role == "grab") Grab.Run();
    else return 2;
    return 0;
  }
}
