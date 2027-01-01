# Starts a program on a Win32 desktop of its own, which nobody sees, so a script can check windows, clicks and the keyboard
# focus while somebody works at the computer. Everything started there ends with this process. One command per line comes on
# stdin, one line of JSON goes out for each (scripts/own-desktop.mjs has the commands).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/own-desktop.ps1 <program>
param([Parameter(Mandatory = $true)][string]$Program)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public static class OwnDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, xSize, ySize, xChars, yChars, fill, flags; public short show, reserved2;
    public IntPtr reserved3, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  [StructLayout(LayoutKind.Sequential)] public struct Pt { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int left, top, right, bottom; }
  delegate bool Each(IntPtr window, IntPtr data);

  [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr desktop);
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string program, StringBuilder line, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo start, out ProcessInfo made);
  [DllImport("kernel32")] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int size);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern int ResumeThread(IntPtr thread);
  [DllImport("user32")] static extern IntPtr WindowFromPoint(Pt at);
  [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window, int which);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Box box);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32")] static extern IntPtr SendMessageW(IntPtr window, int message, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, int message, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr window, Each each, IntPtr data);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern void NotifyWinEvent(int kind, IntPtr window, int o, int c);
  [DllImport("user32")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLong(IntPtr window, int index);
  [DllImport("user32")] static extern bool GetWindowDisplayAffinity(IntPtr window, out int affinity);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool GetGUIThreadInfo(int thread, ref ThreadInfo info);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [StructLayout(LayoutKind.Sequential)] struct ThreadInfo { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public Box caretBox; }

  delegate IntPtr Proc(IntPtr window, int message, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct WindowClass { public int style; public Proc proc; public int extra, windowExtra; public IntPtr instance, icon, cursor, brush; public string menu, name; }
  [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)] static extern short RegisterClassW(ref WindowClass one);
  [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowExW(int ex, string name, string title, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProcW(IntPtr window, int message, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool DestroyWindow(IntPtr window);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, int flags);
  [DllImport("user32")] static extern bool SetLayeredWindowAttributes(IntPtr window, int key, byte alpha, int flags);
  [DllImport("dwmapi")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

  static IntPtr desktop;
  static Program program;
  static readonly Proc plain = DefWindowProcW;
  static readonly HashSet<string> classes = new HashSet<string>();

  /// A program of the user: a window with a text field that has the keyboard.
  class Program : Form {
    public readonly TextBox Field = new TextBox { Text = "Tutaj", Left = 20, Top = 20, Width = 400 };
    public int Lost;
    public Program() {
      Text = "program"; StartPosition = FormStartPosition.Manual; Left = 0; Top = 0; Width = 900; Height = 700; ShowInTaskbar = false;
      Controls.Add(Field);
      Deactivate += delegate { Lost++; };
      Field.LostFocus += delegate { Lost++; };
    }
  }

  static void OnDesktop(Action run) {
    Exception failed = null;
    var thread = new Thread(delegate() {
      try { if (!SetThreadDesktop(desktop)) throw new Win32Exception(); run(); } catch (Exception e) { failed = e; }
    });
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    if (!thread.Join(15000)) throw new Exception("no answer on the desktop");
    if (failed != null) throw failed;
  }

  static IntPtr job;
  public static int Start(string file) {
    string name = "unimux-check-" + System.Diagnostics.Process.GetCurrentProcess().Id;
    desktop = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    var ready = new ManualResetEvent(false);
    var ui = new Thread(delegate() {
      if (!SetThreadDesktop(desktop)) return;
      program = new Program();
      program.Shown += delegate { ready.Set(); };
      Application.Run(program);
    });
    ui.SetApartmentState(ApartmentState.STA);
    ui.IsBackground = true;
    ui.Start();
    if (!ready.WaitOne(15000)) throw new Exception("no window on the desktop");

    // Closing the last handle, also by the end of this process, ends everything in the job.
    job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var limits = new byte[144];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    if (!SetInformationJobObject(job, 9, limits, limits.Length)) throw new Win32Exception();
    var start = new StartupInfo { desktop = "WinSta0\\" + name };
    start.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInfo made;
    if (!CreateProcessW(null, new StringBuilder("\"" + file + "\""), IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null, ref start, out made)) throw new Win32Exception();
    if (!AssignProcessToJobObject(job, made.process)) throw new Win32Exception();
    ResumeThread(made.thread);
    return made.processId;
  }

  /// Another program beside the first one, in the same job. Answers with its process id.
  public static int Run(string file, string argument) {
    var start = new StartupInfo { desktop = "WinSta0\\unimux-check-" + System.Diagnostics.Process.GetCurrentProcess().Id };
    start.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInfo made;
    if (!CreateProcessW(null, new StringBuilder("\"" + file + "\" --window \"" + argument + "\""), IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null, ref start, out made)) throw new Win32Exception();
    if (!AssignProcessToJobObject(job, made.process)) throw new Win32Exception();
    ResumeThread(made.thread);
    return made.processId;
  }

  static string Name(IntPtr window) {
    var name = new StringBuilder(128);
    GetClassNameW(window, name, 128);
    return name.ToString();
  }
  static IntPtr At(int x, int y) { return (IntPtr)((y << 16) | (x & 0xffff)); }

  /// The program comes to the front: beside the edges, over them ("wide"), filling the whole screen ("full") or at a place of
  /// its own; every other command must leave it there. Answers with the size of the screen.
  public static int[] Come(string how, int[] at) {
    bool full = how == "full" || at != null;
    var screen = Screen.PrimaryScreen.Bounds;
    program.Invoke((Action)delegate {
      program.FormBorderStyle = full ? FormBorderStyle.None : FormBorderStyle.Sizable;
      program.Bounds = at != null ? new System.Drawing.Rectangle(at[0], at[1], at[2], at[3]) : full ? screen : how == "wide" ? new System.Drawing.Rectangle(0, 0, screen.Width, screen.Height - 100) : new System.Drawing.Rectangle(0, 0, 900, 700);
      program.TopMost = full;
      program.Activate();
      SetForegroundWindow(program.Handle);
      program.Field.Focus();
      program.Lost = 0;
      // Only the desktop a person sees tells of another window in front.
      NotifyWinEvent(3, program.Handle, 0, 0);
    });
    return new int[] { screen.Width, screen.Height };
  }
  /// Another window for so long, as the ones of the system and of other programs that only pass by.
  public static long Pass(string name, int[] at, int ms, string[] how) {
    return (long)program.Invoke((Func<long>)delegate {
      // The classes of Windows itself are there already.
      if (!name.StartsWith("#") && classes.Add(name)) {
        var one = new WindowClass { proc = plain, name = name, brush = (IntPtr)6 };
        if (RegisterClassW(ref one) == 0) throw new Win32Exception();
      }
      Func<string, bool> has = delegate(string what) { return Array.IndexOf(how, what) >= 0; };
      string alpha = Array.Find(how, delegate(string what) { return what.StartsWith("alpha="); });
      int ex = (has("top") ? 8 : 0) | (has("tool") ? 0x80 : 0) | (has("glass") || alpha != null ? 0x80000 : 0);
      IntPtr window = CreateWindowExW(ex, name, "", 0x80000000, at[0], at[1], at[2], at[3], IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      if (window == IntPtr.Zero) throw new Win32Exception();
      if (alpha != null) SetLayeredWindowAttributes(window, 0, byte.Parse(alpha.Substring(6)), 2);
      int yes = 1;
      if (has("cloak")) DwmSetWindowAttribute(window, 13, ref yes, 4);
      SetWindowPos(window, IntPtr.Zero, at[0], at[1], at[2], at[3], 0x50);
      if (has("front")) NotifyWinEvent(3, window, 0, 0);
      var end = new System.Windows.Forms.Timer { Interval = ms };
      end.Tick += delegate {
        end.Dispose();
        DestroyWindow(window);
        // The program is in front again.
        if (has("front")) NotifyWinEvent(3, program.Handle, 0, 0);
      };
      end.Start();
      return window.ToInt64();
    });
  }
  public static object[] Front() {
    object[] answer = null;
    program.Invoke((Action)delegate { answer = new object[] { program.Field.Focused, program.Lost }; });
    return answer;
  }
  /// The top window a real pointer would hit there.
  public static long Hit(int x, int y) {
    IntPtr window = IntPtr.Zero;
    OnDesktop(delegate { window = GetAncestor(WindowFromPoint(new Pt { x = x, y = y }), 2); });
    return window.ToInt64();
  }
  /// Its class: `#32768` is a menu.
  public static string Over(int x, int y) {
    string name = "";
    OnDesktop(delegate { name = Name(GetAncestor(WindowFromPoint(new Pt { x = x, y = y }), 2)); });
    return name;
  }
  /// Tells of a window in front, as Windows does when one comes there, and moves none.
  public static void Stir() {
    program.Invoke((Action)delegate { NotifyWinEvent(3, program.Handle, 0, 0); });
  }
  /// A click as Windows makes one: the question first, whose answer decides whether the window comes to the front.
  public static int Click(long window, int x, int y, bool right) {
    int answer = 0;
    OnDesktop(delegate {
      IntPtr w = (IntPtr)window;
      int down = right ? 0x204 : 0x201;
      PostMessageW(w, 0x200, IntPtr.Zero, At(x, y));
      answer = SendMessageW(w, 0x21, w, (IntPtr)((down << 16) | 1)).ToInt32();
      if (answer != 3 && answer != 4) SetForegroundWindow(w);
      PostMessageW(w, down, (IntPtr)(right ? 2 : 1), At(x, y));
      PostMessageW(w, down + 1, IntPtr.Zero, At(x, y));
    });
    return answer;
  }
  public static void Post(long window, int message, long w, long l) { PostMessageW((IntPtr)window, message, (IntPtr)w, (IntPtr)l); }
  public static List<object[]> Children(long window) {
    var all = new List<object[]>();
    OnDesktop(delegate { EnumChildWindows((IntPtr)window, delegate(IntPtr w, IntPtr d) { Box box; GetWindowRect(w, out box); all.Add(new object[] { Name(w), IsWindowEnabled(w), IsWindowVisible(w), w.ToInt64(), new int[] { box.left, box.top, box.right - box.left, box.bottom - box.top } }); return true; }, IntPtr.Zero); });
    return all;
  }
  /// Every window that is shown there, the top one first: number, process, class, place, whether it stays on top, whether it is left
  /// out of pictures and whether it is cloaked. No pixel of the screen is read.
  public static List<object[]> Windows() {
    var all = new List<object[]>();
    OnDesktop(delegate { EnumWindows(delegate(IntPtr w, IntPtr d) {
      if (!IsWindowVisible(w)) return true;
      int process, affinity, cloaked;
      Box box;
      GetWindowThreadProcessId(w, out process);
      GetWindowRect(w, out box);
      if (!GetWindowDisplayAffinity(w, out affinity)) affinity = 0;
      if (DwmGetWindowAttribute(w, 14, out cloaked, 4) != 0) cloaked = 0;
      all.Add(new object[] { w.ToInt64(), process, Name(w), new int[] { box.left, box.top, box.right - box.left, box.bottom - box.top }, (GetWindowLong(w, -20).ToInt64() & 8) != 0, affinity, cloaked != 0 });
      return true;
    }, IntPtr.Zero); });
    return all;
  }
  /// The window of the thread of `window` that has the keyboard, and the one in front as Windows tells programs there (0: it tells none).
  public static long[] Keys(long window) {
    long[] answer = null;
    OnDesktop(delegate {
      int process;
      var info = new ThreadInfo();
      info.size = Marshal.SizeOf(typeof(ThreadInfo));
      bool isThere = GetGUIThreadInfo(GetWindowThreadProcessId((IntPtr)window, out process), ref info);
      answer = new long[] { isThere ? info.active.ToInt64() : 0, isThere ? info.focus.ToInt64() : 0, GetForegroundWindow().ToInt64() };
    });
    return answer;
  }
  public static long Mine() { return (long)program.Invoke((Func<long>)delegate { return program.Handle.ToInt64(); }); }
  /// What a screen reader finds in the window: the names of its buttons.
  public static List<string> Buttons(long window) {
    var all = new List<string>();
    OnDesktop(delegate { foreach (AutomationElement one in Found(window)) all.Add(one.Current.Name); });
    return all;
  }
  static AutomationElementCollection Found(long window) {
    return AutomationElement.FromHandle((IntPtr)window).FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
  }
  /// And how it presses one of them.
  public static void Press(long window, int index) {
    OnDesktop(delegate { ((InvokePattern)Found(window)[index].GetCurrentPattern(InvokePattern.Pattern)).Invoke(); });
  }
}
'@

function Send-Answer($value) {
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 6 -InputObject @{ value = $value }))
  [Console]::Out.Flush()
}

Send-Answer ([OwnDesktop]::Start($Program))
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $a = @($line -split ' ')
    switch ($a[0]) {
      'come' {
        $at = if ($a.Count -eq 5) { [int[]]$a[1..4] } else { $null }
        Send-Answer @([OwnDesktop]::Come("$($a[1])", $at))
      }
      'pass' { Send-Answer ([OwnDesktop]::Pass($a[1], [int[]]$a[2..5], $a[6], [string[]]@($a | Select-Object -Skip 7))) }
      'run' { $rest = "$line".Substring(4).Split('|'); Send-Answer ([OwnDesktop]::Run($rest[0], $rest[1])) }
      'front' { $f = [OwnDesktop]::Front(); Send-Answer @{ hasFocus = $f[0]; lost = $f[1] } }
      'hit' { Send-Answer ([OwnDesktop]::Hit($a[1], $a[2])) }
      'over' { Send-Answer ([OwnDesktop]::Over($a[1], $a[2])) }
      'stir' { [OwnDesktop]::Stir(); Send-Answer $true }
      'click' { Send-Answer ([OwnDesktop]::Click($a[1], $a[2], $a[3], ($a[4] -eq 'right'))) }
      'post' { [OwnDesktop]::Post($a[1], $a[2], $a[3], $a[4]); Send-Answer $true }
      'children' { Send-Answer @([OwnDesktop]::Children($a[1]) | ForEach-Object { @{ class = $_[0]; enabled = $_[1]; visible = $_[2]; window = $_[3]; place = $_[4] } }) }
      'windows' { Send-Answer @([OwnDesktop]::Windows() | ForEach-Object { @{ window = $_[0]; process = $_[1]; class = $_[2]; place = $_[3]; onTop = $_[4]; affinity = $_[5]; cloaked = $_[6] } }) }
      'keys' { $k = [OwnDesktop]::Keys($a[1]); Send-Answer @{ active = $k[0]; focus = $k[1]; front = $k[2] } }
      'mine' { Send-Answer ([OwnDesktop]::Mine()) }
      'buttons' { Send-Answer @([OwnDesktop]::Buttons($a[1])) }
      'press' { [OwnDesktop]::Press($a[1], $a[2]); Send-Answer $true }
      default { throw "unknown command $($a[0])" }
    }
  } catch {
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @{ error = "$($_.Exception.InnerException.Message) $($_.Exception.Message)" }))
    [Console]::Out.Flush()
  }
}
