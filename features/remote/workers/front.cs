// Says when Windows throws away the clicks and keys of ordinary programs, TailRemote's among them: while a program with
// more rights is in front, or the lock screen or an admin prompt is shown. SendInput reports success all the same.
// Writes a line at the start and whenever it changes: "free", "secure" or "program <name>". Ends when its input closes.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class Front {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    struct LastInput { public uint Size, Tick; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public Mouse Mouse; }

    /** The integrity level. What may not even be looked at has more rights than this program. */
    static int Level(uint process) {
        IntPtr handle = OpenProcess(0x1000, false, process), token, data = IntPtr.Zero;
        if (handle == IntPtr.Zero) return int.MaxValue;
        try {
            if (!OpenProcessToken(handle, 8, out token)) return int.MaxValue;
            try {
                int size;
                GetTokenInformation(token, 25, IntPtr.Zero, 0, out size);
                data = Marshal.AllocHGlobal(size);
                if (!GetTokenInformation(token, 25, data, size, out size)) return int.MaxValue;
                var sid = Marshal.ReadIntPtr(data);
                return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)Marshal.ReadByte(GetSidSubAuthorityCount(sid)) - 1));
            } finally { CloseHandle(token); Marshal.FreeHGlobal(data); }
        } finally { CloseHandle(handle); }
    }
    static uint Last() { var info = new LastInput { Size = 8 }; GetLastInputInfo(ref info); return info.Tick; }
    /** A mouse move by nothing. Where it counts as input it was let through. Null while someone uses the PC's own mouse or keys. */
    static bool? Dropped() {
        var before = Last();
        if (unchecked((uint)Environment.TickCount - before) < 100) return null;
        SendInput(1, new[] { new Input { Mouse = new Mouse { Flags = 1 } } }, Marshal.SizeOf(typeof(Input)));
        Thread.Sleep(60);
        return Last() == before;
    }

    static int Main() {
        new Thread(() => { while (Console.In.Read() >= 0) { } Environment.Exit(0); }) { IsBackground = true }.Start();
        var own = Level((uint)Process.GetCurrentProcess().Id);
        string said = null;
        for (var seen = IntPtr.Zero; ; Thread.Sleep(400)) {
            var now = "free";
            var desktop = OpenInputDesktop(0, false, 1);
            if (desktop == IntPtr.Zero) now = "secure";
            else {
                CloseDesktop(desktop);
                uint process;
                var window = GetForegroundWindow();
                if (window != IntPtr.Zero && GetWindowThreadProcessId(window, out process) != 0 && Level(process) > own) {
                    var dropped = Dropped();
                    if (dropped == null && window == seen) continue;
                    if (dropped == true) try { now = "program " + Process.GetProcessById((int)process).ProcessName; } catch (Exception) { continue; } // Gone by now.
                }
                seen = window;
            }
            if (now == said) continue;
            Console.Out.WriteLine(said = now);
            Console.Out.Flush();
        }
    }
}
