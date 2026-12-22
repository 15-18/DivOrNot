# Постоянно работающий помощник: забирает клавиши оценки (Ctrl+D) раньше, чем их получит игра.
# Обычной горячей клавиши мало: PoE2 читает состояние клавиши напрямую, и персонаж идёт за буквой D.
# Перехватчик видит все нажатия (иначе Windows не умеет), но реагирует только на заданные сочетания,
# ничего не записывает и не передаёт: наружу уходит лишь строка «hit <имя клавиши>».
# Команды на вход: «keys <только в игре 0/1> имя:модификаторы:код ...» (Ctrl=1, Alt=2, Shift=4). Закрытый вход завершает помощника.
Add-Type -ReferencedAssemblies System.Windows.Forms @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

public static class KeyHook {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct KBD { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);

  class Binding { public string Id; public int Mods; public uint Vk; }
  static volatile Binding[] bindings = new Binding[0];
  static volatile bool gameOnly = true;
  static int owner;
  static readonly Dictionary<uint, int> held = new Dictionary<uint, int>(); // забранные клавиши: код и время последнего нажатия
  static readonly HookProc proc = Callback;
  static IntPtr hook = IntPtr.Zero;
  static readonly object output = new object();

  // ответ пишется из другого потока: перехватчик не должен задерживать клавиатуру
  static void Say(string line) {
    ThreadPool.QueueUserWorkItem(delegate {
      lock (output) { try { Console.Out.WriteLine(line); Console.Out.Flush(); } catch { Environment.Exit(0); } }
    });
  }

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
  static int Mods() { return (Down(0x11) ? 1 : 0) | (Down(0x12) ? 2 : 0) | (Down(0x10) ? 4 : 0) | (Down(0x5B) || Down(0x5C) ? 8 : 0); }

  // те же правила, что в game-watch.js: игра или окна самой программы
  static bool Allowed() {
    if (!gameOnly) return true;
    IntPtr window = GetForegroundWindow();
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (pid == owner) return true;
    string name = "";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch { }
    StringBuilder title = new StringBuilder(256);
    GetWindowText(window, title, 256);
    return Regex.IsMatch(name, "^(PathOfExile|GeForceNOW)", RegexOptions.IgnoreCase) && Regex.IsMatch(title.ToString(), @"^Path of Exile 2(\b|$)", RegexOptions.IgnoreCase);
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

  static void Configure(string line) {
    // перед первой командой могут прийти служебные байты кодировки: берём строку с самого слова keys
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
    Thread reader = new Thread(delegate() {
      string line;
      while ((line = Console.In.ReadLine()) != null) Configure(line);
      Environment.Exit(0);
    });
    reader.IsBackground = true;
    reader.Start();
    // Windows молча снимает перехватчик, если тот однажды не успел ответить: время от времени ставим заново
    System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    timer.Interval = 10000;
    timer.Tick += delegate { if (held.Count == 0) Install(); };
    timer.Start();
    Say("ready");
    Application.Run();
  }
}
'@
[KeyHook]::Run([int]$args[0])
