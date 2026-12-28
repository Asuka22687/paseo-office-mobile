// Black monitors for whoever sits at the PC, while the remote viewer goes on seeing the desktop: a window over every
// monitor that Windows leaves out of captures (Windows 10 2004 and later), and no keyboard or mouse but the injected input
// of the remote program. Everything ends with this process, and it ends when its input closes. Ctrl+Alt+Del always works.
//   curtain.exe          covers all monitors, then writes "on"
//   curtain.exe --test   the same on a small square and without taking the input; writes whether captures leave it out
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class Curtain : Form {
    const uint EXCLUDED = 0x11;
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int kind, Hook hook, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

    protected override bool ShowWithoutActivation { get { return true; } }
    // Layered, clicks go through, no taskbar button, never focused, on top.
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x8000000 | 8; return p; } }
    Curtain(Rectangle area) {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        BackColor = Color.Black;
        Bounds = area;
    }
    /** Never shown unless captures leave it out: the viewer would see black too. */
    static Curtain Cover(Rectangle area) {
        var form = new Curtain(area);
        if (!SetWindowDisplayAffinity(form.Handle, EXCLUDED)) throw new Exception("affinity " + Marshal.GetLastWin32Error());
        form.Opacity = 1;
        form.Show();
        SetWindowPos(form.Handle, new IntPtr(-1), area.X, area.Y, area.Width, area.Height, 0x10);
        return form;
    }

    static readonly List<Curtain> covers = new List<Curtain>();
    static void CoverAll() {
        foreach (var form in covers) form.Dispose();
        covers.Clear();
        foreach (var screen in Screen.AllScreens) covers.Add(Cover(screen.Bounds));
    }
    // Kept in fields, or they would be collected while Windows still calls them.
    static readonly Hook keys = (code, message, data) => Local(code, message, data, 8, 0x10), mouse = (code, message, data) => Local(code, message, data, 12, 1);
    static IntPtr Local(int code, IntPtr message, IntPtr data, int flagsAt, int injected) {
        return code >= 0 && (Marshal.ReadInt32(data, flagsAt) & injected) == 0 ? new IntPtr(1) : CallNextHookEx(IntPtr.Zero, code, message, data);
    }

    [STAThread] static int Main(string[] args) {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
        try {
            if (args.Length > 0) return Test();
            var module = GetModuleHandle(null);
            if (SetWindowsHookEx(13, keys, module, 0) == IntPtr.Zero || SetWindowsHookEx(14, mouse, module, 0) == IntPtr.Zero) throw new Exception("hook " + Marshal.GetLastWin32Error());
            CoverAll();
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged += (a, b) => CoverAll();
            // Whatever opens later would lie on top.
            var top = new System.Windows.Forms.Timer { Interval = 500 };
            top.Tick += (a, b) => { foreach (var form in covers) SetWindowPos(form.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x13); };
            top.Start();
            new Thread(() => { while (Console.In.Read() >= 0) { } Environment.Exit(0); }) { IsBackground = true }.Start();
            Console.Out.WriteLine("on");
            Console.Out.Flush();
            Application.Run();
            return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
    static int Test() {
        var area = new Rectangle(Screen.PrimaryScreen.Bounds.Location, new Size(48, 48));
        using (Bitmap before = Look(area), after = new Bitmap(48, 48)) using (var form = Cover(area)) {
            form.BackColor = Color.Magenta;
            for (var i = 0; i < 20; i++) { Application.DoEvents(); Thread.Sleep(15); }
            using (var seen = Look(area)) {
                var there = 0;
                for (var i = 0; i < 48; i++) if (seen.GetPixel(i, i).ToArgb() == Color.Magenta.ToArgb()) there++;
                Console.Out.WriteLine(there == 0 ? "left out of captures" : "seen in captures");
                return there == 0 ? 0 : 2;
            }
        }
    }
    static Bitmap Look(Rectangle area) {
        var picture = new Bitmap(area.Width, area.Height);
        using (var g = Graphics.FromImage(picture)) g.CopyFromScreen(area.Location, Point.Empty, area.Size);
        return picture;
    }
}
