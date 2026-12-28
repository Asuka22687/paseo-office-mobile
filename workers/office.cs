using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Runtime.Versioning;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Windows.Data.Pdf;
using Windows.Storage.Streams;

[assembly:DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
// Lets .NET take paths that begin with \\?\, which may be longer than 260 letters. As in files.cs.
[assembly:TargetFramework(".NETFramework,Version=v4.6.2")]

// Works with documents through the Office on this PC: reads workbooks as cells and pictures, types into them and saves,
// and draws PowerPoint and Word documents as page images, and PDFs with what Windows itself brings along.
// Office decides what the user may do with a labelled document. Nothing here takes a label off, and no unlocked
// copy is written: a workbook goes out through the standard output, page images into the folder the caller names.
//
// core/server/office/runner.ts starts it. The first line it gets says what work and what about, in JSON, the password too, so that
// none of it is ever in a file. It answers with lines of JSON: things by name, and { ok } or { error } in the end. Started with
// the name of an Office program, it has that running and waits for the line. It ends without a word when somebody comes to the PC.
static class Office {
    [ComImport, Guid("0000011C-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IOleItemContainer {
        void ParseDisplayName(IntPtr context, [MarshalAs(UnmanagedType.LPWStr)] string name, out uint eaten, out IntPtr moniker);
        [PreserveSig] int EnumObjects(uint flags, out IntPtr list);
        [PreserveSig] int LockContainer(bool locked);
        void GetObject([MarshalAs(UnmanagedType.LPWStr)] string item, uint speed, IntPtr context, ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object found);
    }

    static readonly object None = Type.Missing;
    // For a document that is not locked it means nothing. For one that is, an error instead of a question nobody sees.
    const string NoPassword = "__paseo_no_password__";
    const long MostCharacters = 150L * 1024 * 1024, MostPictures = 40L * 1024 * 1024;
    const int Visible = -1, Edit = 2, Extract = 8, Full = 64;

    static readonly TextWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    static Dictionary<string, object> asked;
    static string Asked(string name) { object value; return asked.TryGetValue(name, out value) ? Convert.ToString(value) : null; }
    static int Number(string name) { return Convert.ToInt32(asked[name]); }
    static JavaScriptSerializer Serializer() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 20 }; }
    static string Json(object value) { return Serializer().Serialize(value); }
    static void Say(object told) { var line = Json(told); lock (output) output.WriteLine(line); }
    static void Tell(object name, object told) { Say(new { name, told }); }
    static T Try<T>(Func<T> read, T otherwise) { try { return read(); } catch (Exception) { return otherwise; } }
    /// What the Office programs have and do, by its name. `dynamic` finds that out as well, but takes half a second to get going, which for
    /// a page is most of the time. This program is a new one for each document.
    static object Get(object from, string name, params object[] with) { return from.GetType().InvokeMember(name, BindingFlags.GetProperty | BindingFlags.InvokeMethod, null, from, with); }
    static void Set(object on, string name, object value) { on.GetType().InvokeMember(name, BindingFlags.SetProperty, null, on, new[] { value }); }
    static float Points(object from, string name) { return Convert.ToSingle(Get(from, name)); }
    static Exception Inner(Exception error) {
        while ((error is TargetInvocationException || error is AggregateException) && error.InnerException != null) error = error.InnerException;
        return error;
    }

    [STAThread] static void Main(string[] args) {
        new Thread(() => Listen(new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))) { IsBackground = true }.Start();
        try {
            // A PC may not have the program at all.
            if (args.Length > 0 && !GetReady(args[0]) || about.Task.Result == null) return;
            asked = (Dictionary<string, object>)Serializer().DeserializeObject(about.Task.Result);
            if (asked.ContainsKey("ahead") && wanted.IsEmpty) Hurry(false);
            switch (Asked("work")) {
                case "idle": Tell("idle", new { idle = Idle(), battery = OnBattery(), near = Near(Asked("path")) }); break;
                case "read": WithWorkbook(true, ReadWorkbook); break;
                case "save": WithWorkbook(false, TypeAndSave); break;
                case "change": WithWorkbook(true, TypeAndRead); break;
                case "shapes": WithWorkbook(true, DrawShapes); break;
                case "scale": Scale(); break;
                case "slides": With("PowerPoint", Slides); break;
                case "word": Word(); break;
                case "pdf": DrawPdf(Asked("path"), "first"); break;
            }
            Say(new { ok = true });
        } catch (Exception error) { Say(new { error = Inner(error).Message }); }
    }

    [StructLayout(LayoutKind.Sequential)] struct LastInput { public int Size, At; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput input);
    /// For how many milliseconds nobody has touched the PC.
    static int Idle() { var last = new LastInput { Size = 8 }; return GetLastInputInfo(ref last) ? unchecked(Environment.TickCount - last.At) : 0; }
    [StructLayout(LayoutKind.Sequential)] struct Power { public byte Line, Flag, Percent, Saver; public int Left, Full; }
    [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out Power now);
    static bool OnBattery() { Power now; return GetSystemPowerStatus(out now) && now.Line == 0; }
    /// Whether a file lies on a disk in this PC. To read one from a server, or that only the cloud has (offline, or recalled when opened or read), takes long.
    static bool Near(string path) { return Try(() => new DriveInfo(Path.GetPathRoot(path)).DriveType == DriveType.Fixed && ((int)File.GetAttributes(path) & 0x441000) == 0, false); }

    /// Starting an Office program takes longer than most of the work, and its first page longer than the next ones. So both are done
    /// ahead, but only while nobody is at the PC: whoever opens a document there would get it in this hidden program.
    /// "Pdf" opens no Office program at all, so somebody at the PC is not in its way. False when there is nothing to do.
    static bool GetReady(string name) {
        if (name == "Pdf") try { WarmUpPdf(); } catch (Exception) { }
        else {
            // There is only one PowerPoint. That of another presentation will close, and the user's own is left alone.
            while (name == "PowerPoint" && Running(name).Length > 0 && Idle() >= 60000) if (about.Task.Wait(500)) return true;
            if (Idle() < 60000) return false;
            var since = Stopwatch.StartNew();
            ready = Start(name);
            if (!about.Task.IsCompleted) try { WarmUp(name, ready); } catch (Exception) { }
            while (!about.Task.Wait(200) && Idle() > since.ElapsedMilliseconds);
            if (!about.Task.IsCompleted || about.Task.Result == null) { With(name, program => { }); return false; }
        }
        return true;
    }
    static readonly byte[] TinyPdf = Encoding.ASCII.GetBytes("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 16 16]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n162\n%%EOF\n");
    static void WarmUpPdf() {
        Serializer().DeserializeObject("{}");
        Compact(DrawPdfPage(Load(new MemoryStream(TinyPdf)), 1, new Size(8, 8)), true);
    }
    static void WarmUp(string name, object program) {
        string draft = Path.Combine(Path.GetTempPath(), "paseo-ready-" + Process.GetCurrentProcess().Id);
        Set(program, "AutomationSecurity", 3);
        try {
            if (name == "PowerPoint") {
                object deck = Get(Get(program, "Presentations"), "Add", 0);
                try { Get(Get(Get(deck, "Slides"), "Add", 1, 1), "Export", draft, "JPG", 900, 506); } finally { Set(deck, "Saved", -1); Get(deck, "Close"); }
            } else if (name == "Word") {
                Set(program, "DisplayAlerts", 0);
                // Stays open, as opening one takes half a second longer when there is no other.
                Set(Get(kept = Get(Get(program, "Documents"), "Add"), "Content"), "Text", "가 a 1");
                Compact(WordPage(WordPages(kept), 1, 900), true);
            } else {
                dynamic excel = program;
                excel.DisplayAlerts = false; excel.EnableEvents = false; excel.ScreenUpdating = false;
                dynamic book = excel.Workbooks.Add();
                try { book.Worksheets.Item(1).Cells[1, 1].Formula = "1"; } finally { book.Close(false); }
            }
        } finally { File.Delete(draft); }
    }

    static readonly TaskCompletionSource<string> about = new TaskCompletionSource<string>();
    static readonly ConcurrentStack<string> wanted = new ConcurrentStack<string>();
    static volatile bool stopping;
    static volatile Process started;
    /// Page images somebody waits for come in by name. The end of the input says that nobody does any more, be it that this takes
    /// too long or that the plugin is gone. Then the Office program started here must not stay behind, hidden with the document open.
    static void Listen(TextReader input) {
        about.SetResult(input.ReadLine());
        for (string line; (line = input.ReadLine()) != null;) { wanted.Push(line); Hurry(true); }
        stopping = true;
        Thread.Sleep(30000);
        // Still here, so Office hangs. One with a window is in use, or asks something on the PC.
        try { started.Refresh(); if (started.MainWindowHandle == IntPtr.Zero) started.Kill(); } catch (Exception) { }
        Process.GetCurrentProcess().Kill();
    }

    /// What nobody waits for leaves the PC to others, who may keep all of it busy. What somebody waits for does not.
    static void Hurry(bool waited) { Process.GetCurrentProcess().PriorityClass = waited ? ProcessPriorityClass.Normal : ProcessPriorityClass.BelowNormal; }

    /// Starts an Office program for `work` and quits it after, if nobody else has come to use it.
    /// What `work` takes from it stays in methods of its own, so that nothing of it is alive when the program is told to quit:
    /// afterwards every piece would wait for a program that is gone. Even comparing a dynamic with null asks the program.
    static void With(string name, Action<dynamic> work) {
        if (name == "PowerPoint") HaveAlone();
        object program = ready ?? Start(name);
        try { work(program); }
        finally {
            taken.Clear();
            GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect(); GC.WaitForPendingFinalizers();
            // There is only ever one PowerPoint, the user's own if it was open.
            try { if (kept != null) Get(kept, "Close", false); if (Documents(name, program) == 0 && (name != "PowerPoint" || !others)) Get(program, "Quit"); } catch (Exception) { }
            Marshal.FinalReleaseComObject(program);
            if (name == "PowerPoint") alone.ReleaseMutex();
            Say(new { free = true });
        }
    }
    /// The one PowerPoint has several presentations open while each is drawn by a program like this one. Who opens one has it alone
    /// until the first page is there, and from then on in turn with the others, page by page.
    static readonly Mutex alone = new Mutex(false, @"Local\paseo-office-powerpoint");
    static void HaveAlone() { try { alone.WaitOne(); } catch (AbandonedMutexException) { } }

    static int[] Running(string name) { return Process.GetProcessesByName(name == "Excel" ? "EXCEL" : name == "Word" ? "WINWORD" : "POWERPNT").Select(process => process.Id).ToArray(); }
    static object ready, kept;
    /// Whether the program was running before, which for PowerPoint means that it is somebody else's.
    static bool others;
    static object Start(string name) {
        var before = Running(name);
        others = before.Length > 0;
        object program = Activator.CreateInstance(Type.GetTypeFromProgID(name + ".Application", true));
        var now = Running(name).Except(before).ToArray();
        // Its handle keeps the number from going to another program.
        if (now.Length == 1) try { var found = Process.GetProcessById(now[0]); GC.KeepAlive(found.Handle); started = found; } catch (Exception) { }
        return program;
    }
    static int Documents(string name, object program) { return (int)Get(Get(program, name == "Excel" ? "Workbooks" : name == "Word" ? "Documents" : "Presentations"), "Count"); }

    /// What the label lets this user do, or null for a document without such limits.
    static int? Rights(object document) {
        object limits = Try(() => Get(document, "Permission"), null);
        if (limits == null || !Try(() => (bool)Get(limits, "Enabled"), false)) return null;
        int rights = 0;
        foreach (object user in (IEnumerable)limits) rights |= (int)Get(user, "Permission");
        return rights;
    }
    static bool Has(int? rights, int right) { return rights == null || (rights & (right | Full)) != 0; }
    /// Showing a document outside Office is taking its contents out, which the label has to allow.
    static void MayRead(int? rights) { if (!Has(rights, Extract)) throw new Exception("NO_RIGHT"); }

    // ---- Workbooks

    static void WithWorkbook(bool readOnly, Action<dynamic, dynamic> work) {
        With("Excel", excel => {
            excel.Visible = false; excel.DisplayAlerts = false; excel.EnableEvents = false; excel.ScreenUpdating = false;
            excel.AutomationSecurity = 3; excel.AskToUpdateLinks = false;
            // Excel took seconds to start. In a version written meanwhile the cells may be somewhere else.
            if (asked.ContainsKey("mtime") && !Try(() => { var file = new FileInfo(Asked("path")); return file.Length == Convert.ToInt64(asked["size"]) && Math.Abs((file.LastWriteTimeUtc - new DateTime(1970, 1, 1)).TotalMilliseconds - Convert.ToDouble(asked["mtime"])) < 1; }, true)) throw new Exception("CHANGED");
            dynamic book;
            // Path, links, read-only, format, password, password for writing, no advice to open it read-only.
            try { book = excel.Workbooks.Open(Asked("path"), 0, readOnly, None, Asked("password") ?? NoPassword, None, true); }
            catch (Exception error) { throw new Exception("OPEN:" + Inner(error).Message); }
            try { work(excel, book); } finally { try { book.Close(false); } catch (Exception) { } }
            Say(new { ok = true }); // Before Excel quits, which takes a while.
        });
    }

    /// Types into the cells, does what else was done to them, and saves, or changes nothing at all. Excel keeps the format, the label and the password.
    static void TypeAndSave(dynamic excel, dynamic book) {
        if ((bool)book.ReadOnly) throw new Exception("READ_ONLY");
        Work(excel, book);
        book.Save();
        if (!(bool)book.Saved) throw new Exception("NOT_SAVED");
    }
    /// Does the same to a workbook that was only opened to be read, and tells what became of it. Nothing of that is written anywhere.
    static void TypeAndRead(dynamic excel, dynamic book) {
        MayRead(Rights(book));
        Work(excel, book);
        Tell("did", did);
        ReadWorkbook(excel, book);
    }
    static void Work(dynamic excel, dynamic book) {
        // Working everything out again after each cell can take minutes for a few thousand of them. Once at the end is enough.
        int calculation = excel.Calculation;
        excel.Calculation = -4135;
        // Nor may a formula typed into the column of a table be put into all of its other cells.
        bool fills = excel.AutoCorrect.AutoFillFormulasInLists;
        excel.AutoCorrect.AutoFillFormulasInLists = false;
        percents = Try<bool>(() => (bool)excel.AutoPercentEntry, true);
        // Whoever opens the file sees the sheet that was in front, not the one that something was done to last.
        string front = Try<string>(() => (string)book.ActiveSheet.Name, null);
        try { DoAll((object)book); }
        finally { excel.Calculation = calculation; excel.AutoCorrect.AutoFillFormulasInLists = fills; } // The workbook keeps the one, and Excel the other.
        if (front != null) Try<object>(() => book.Sheets.Item(front).Activate(), null);
    }
    /// What was typed stands among the changes: 30 is typed into a cell for percents, or into one that is made one for percents later.
    static void DoAll(object book) {
        object given;
        var changes = asked.TryGetValue("changes", out given) && given != null ? (object[])given : new object[0];
        var edits = ((object[])asked["edits"]).Cast<Dictionary<string, object>>().ToLookup(edit => { object after; return edit.TryGetValue("after", out after) ? Convert.ToInt32(after) : 0; });
        for (int n = 0; ; n++) {
            if (edits.Contains(n)) TypeEdits(book, edits[n]);
            if (n == changes.Length) return;
            Change(book, (Dictionary<string, object>)changes[n]);
        }
    }
    static void Change(object on, Dictionary<string, object> change) {
        dynamic book = on, sheet = book.Worksheets.Item((string)change["sheet"]);
        string what = (string)change["do"];
        did = null;
        object areas;
        if (!change.TryGetValue("areas", out areas)) { ChangeSheet((object)book, (object)sheet, what, change); return; }
        // What is put in or taken out moves what is behind it, so the last ones come first.
        foreach (object[] area in what == "insert" || what == "remove" ? ((object[])areas).Reverse() : (object[])areas) {
            dynamic cells = CellsAt((object)sheet, area);
            if (++typed % 1000 == 0) Say(new { });
            try { ChangeCells((object)book, (object)sheet, (object)cells, what, change); }
            catch (Exception) {
                bool guarded = Try<bool>(() => (bool)sheet.ProtectContents, false);
                throw new Exception((guarded ? "PROTECTED:" : "REFUSED:" + what + ":") + (string)sheet.Name + "!" + (string)cells.Address[false, false]);
            }
        }
    }
    static object CellsAt(object on, object area) {
        dynamic sheet = on;
        int[] at = ((object[])area).Select(Convert.ToInt32).ToArray();
        // Whole columns are said to go down to the last row of today. An old workbook has fewer.
        return sheet.Range[sheet.Cells[at[0] + 1, at[1] + 1], sheet.Cells[Math.Min(at[2] + 1, (int)sheet.Rows.Count), Math.Min(at[3] + 1, (int)sheet.Columns.Count)]];
    }
    static void ChangeCells(object inside, object on, object which, string what, Dictionary<string, object> change) {
        dynamic book = inside, sheet = on, cells = which;
        object given;
        bool rows = change.TryGetValue("rows", out given) && (bool)given, down = change.TryGetValue("down", out given) && (bool)given;
        Func<dynamic> source = () => CellsAt(change.TryGetValue("on", out given) && given != null ? (object)book.Worksheets.Item((string)given) : (object)sheet, change["from"]);
        switch (what) {
            case "look": Wear((object)cells, (Dictionary<string, object>)change["look"]); break;
            case "plain": cells.ClearFormats(); break;
            case "merge": cells.Merge(); break;
            case "split": cells.UnMerge(); break;
            case "size": Resize((object)(rows ? cells.EntireRow : cells.EntireColumn), rows, Convert.ToDouble(change["px"]) * 0.75); break;
            case "show": (rows ? cells.EntireRow : cells.EntireColumn).Hidden = false; break;
            // Those that are hidden would show again.
            case "fit": { dynamic seen = (rows ? cells.EntireRow : cells.EntireColumn).SpecialCells(12); (rows ? seen.EntireRow : seen.EntireColumn).AutoFit(); break; }
            case "remove": (rows ? cells.EntireRow : cells.EntireColumn).Delete(); break;
            case "insert":
                // Of several rows Excel only puts in as many as there show of them while a filter hides others.
                if (!rows || !Try<bool>(() => (bool)sheet.FilterMode, false)) (rows ? cells.EntireRow : cells.EntireColumn).Insert();
                else { int first = cells.Row; for (int left = (int)cells.Rows.Count; left > 0; left--) sheet.Rows[first].Insert(); }
                break;
            case "freeze":
                sheet.Activate();
                dynamic window = book.Application.ActiveWindow;
                window.FreezePanes = false; window.ScrollRow = 1; window.ScrollColumn = 1; window.SplitRow = (int)cells.Row - 1; window.SplitColumn = (int)cells.Column - 1;
                if ((int)cells.Row + (int)cells.Column > 2) window.FreezePanes = true;
                break;
            case "dress":
                // Without the clipboard, which is somebody else's: on a sheet that is there only for this, and from there through both.
                string at = (string)cells.Address[false, false];
                dynamic other = book.Worksheets.Add(None, sheet);
                try { source().Copy(other.Range[at]); book.Worksheets.Item(new[] { (string)other.Name, (string)sheet.Name }).FillAcrossSheets(other.Range[at], -4122); }
                finally { other.Delete(); }
                break;
            case "copy": source().Copy(cells); break;
            case "series":
                int all = down ? (int)cells.Rows.Count : (int)cells.Columns.Count, known = 1;
                while (known < all && (string)(down ? cells.Cells[known + 1, 1] : cells.Cells[1, known + 1]).Formula != "") known++;
                // One is counted on from, and several go on as they are.
                sheet.Range[cells.Cells[1, 1], down ? cells.Cells[known, cells.Columns.Count] : cells.Cells[cells.Rows.Count, known]].AutoFill(cells, known == 1 ? 2 : 0);
                break;
            case "sort": {
                bool head;
                dynamic table = TableAt((object)sheet, (object)cells, out head);
                table.Sort(sheet.Cells[table.Row, Convert.ToInt32(change["by"]) + 1], down ? 2 : 1, None, None, 1, None, 1, head ? 1 : 2, 1, false, 1);
                did = new { area = Area((object)table, head) };
                break;
            }
            case "unique": {
                bool head;
                dynamic table = TableAt((object)sheet, (object)cells, out head);
                object by = change.TryGetValue("by", out given) && given != null ? new object[] { Convert.ToInt32(given) + 2 - (int)table.Column } : Enumerable.Range(1, (int)table.Columns.Count).Select(column => (object)column).ToArray();
                int before = LastFilled((object)table);
                int[] area = Area((object)table, head);
                table.RemoveDuplicates(by, head ? 1 : 2);
                did = new { area, gone = before - LastFilled((object)CellsAt((object)sheet, area.Cast<object>().ToArray())) };
                break;
            }
            case "replace": {
                string find = (string)change["find"];
                dynamic used = book.Application.Intersect(cells, sheet.UsedRange);
                // One cell alone is no list. What Excel looks into is what was typed.
                object inputs = used == null ? null : used.Formula;
                int found = (inputs as object[,] ?? new object[,] { { inputs } }).Cast<object>().Count(each => Convert.ToString(each).IndexOf(find, StringComparison.CurrentCultureIgnoreCase) >= 0);
                did = new { area = Area((object)cells, false), gone = found };
                // What stands for other letters in Excel does not here.
                if (found > 0) cells.Replace(Regex.Replace(find, @"[~*?]", "~$0"), (string)change["with"], 2, 1, false);
                break;
            }
            default: throw new Exception();
        }
    }
    /// What the last change went over, for those who only named a cell of it.
    static object did;
    static int[] Area(object of, bool head) { dynamic cells = of; int top = (int)cells.Row - 1, left = (int)cells.Column - 1; return new[] { head ? top + 1 : top, left, top + (int)cells.Rows.Count - 1, left + (int)cells.Columns.Count - 1 }; }
    static int LastFilled(object of) { dynamic cells = of; return Try<int>(() => (int)cells.Find("*", cells.Cells[1, 1], -4123, 2, 1, 2, false).Row, 0); }
    /// The table around a single cell, and whether its first row is `head`: one that Excel knows of, or else what stands together there. Several cells are taken as they are.
    /// Of one that Excel knows of, it always takes all, and where it is told of the rows without the headings it sorts those in.
    static object TableAt(object on, object which, out bool head) {
        dynamic sheet = on, cells = which, table = Try<object>(() => cells.ListObject, null);
        head = table != null && (bool)table.ShowHeaders;
        if (table != null) return head ? sheet.Range[table.HeaderRowRange, table.DataBodyRange] : table.DataBodyRange;
        if ((int)cells.Rows.Count > 1 || (int)cells.Columns.Count > 1) return cells;
        dynamic all = cells.CurrentRegion, filter = Try<object>(() => (bool)sheet.AutoFilterMode ? sheet.AutoFilter.Range : null, null);
        bool known = filter != null && Try<object>(() => sheet.Application.Intersect(filter, cells), null) != null;
        if (known) all = filter;
        if ((int)all.Rows.Count < 2) throw new Exception();
        head = known || HasHeadings((object)sheet, (object)all);
        // Excel would put it among the others, where it sums up what it should not.
        while (!known && (int)all.Rows.Count > (head ? 2 : 1) && IsTotal((object)all.Rows[all.Rows.Count])) all = all.Resize[(int)all.Rows.Count - 1, (int)all.Columns.Count];
        return all;
    }
    /// Whether a row sums up those above it: it says so, or has a formula for that.
    static bool IsTotal(object row) {
        dynamic cells = row;
        if (Regex.IsMatch(Convert.ToString((object)cells.Cells[1, 1].Value2), @"^\s*(합\s*계|총\s*계|총\s*합계|소\s*계|누\s*계|계|total|sum)\s*$", RegexOptions.IgnoreCase)) return true;
        for (int column = 1; column <= Math.Min(100, (int)cells.Columns.Count); column++)
            // It goes down to the row right above.
            if (Regex.IsMatch(Convert.ToString((object)cells.Cells[1, column].FormulaR1C1), @"^=(SUM|SUBTOTAL|AVERAGE|COUNT|MAX|MIN)\((\d+,)?R\[-\d+\]C:R\[-1\]C\)$")) return true;
        return false;
    }
    /// Whether the first row names what is below it: it stays in sight, or is unlike the second one.
    static bool HasHeadings(object on, object all) {
        dynamic sheet = on, cells = all;
        sheet.Activate();
        dynamic window = sheet.Application.ActiveWindow;
        if (Try<bool>(() => (bool)window.FreezePanes && (int)window.SplitRow == (int)cells.Row, false)) return true;
        for (int column = 1; column <= Math.Min(100, (int)cells.Columns.Count); column++) {
            dynamic first = cells.Cells[1, column], second = cells.Cells[2, column];
            object name = first.Value2, value = second.Value2;
            if (name is string && value != null && !(value is string)) return true;
            if (name != null && (!Equals((object)first.Font.Bold, (object)second.Font.Bold) || !Equals((object)first.Interior.Color, (object)second.Interior.Color))) return true;
        }
        return false;
    }
    static void ChangeSheet(object inside, object on, string what, Dictionary<string, object> change) {
        dynamic book = inside, sheet = on;
        string name = (string)sheet.Name;
        try {
            if (what == "add") book.Worksheets.Add(None, sheet);
            else if (what == "double") sheet.Copy(None, sheet);
            else if (what == "name") sheet.Name = (string)change["name"];
            else if (what == "drop") sheet.Delete();
            else if (change["behind"] == null) sheet.Move(book.Sheets.Item(1));
            else sheet.Move(None, book.Worksheets.Item((string)change["behind"]));
        } catch (Exception) { throw new Exception("REFUSED:" + what + ":" + name); }
    }
    /// Gives rows this height or columns this width, in points. Nothing hides them.
    static void Resize(object which, bool rows, double points) {
        dynamic lines = which;
        if (points <= 0) { lines.Hidden = true; return; }
        if (rows) { lines.RowHeight = Math.Min(409, points); return; }
        // Excel only takes it in letters of the usual font. How wide these are, and what is left beside them, is another matter in each workbook.
        dynamic one = lines.Columns[1];
        one.ColumnWidth = 10; double ten = one.Width;
        one.ColumnWidth = 20; double letter = ((double)one.Width - ten) / 10;
        lines.ColumnWidth = Math.Max(0, Math.Min(255, 10 + (points - ten) / letter));
    }
    /// The lines of some cells by Excel's numbers for them. The last two are those between the cells.
    static readonly Dictionary<string, int> Sides = new Dictionary<string, int> { { "left", 7 }, { "top", 8 }, { "bottom", 9 }, { "right", 10 }, { "down", 11 }, { "across", 12 } };
    /// Changes how cells look, as far as it is said. Null is what a cell has that nobody chose anything for.
    static void Wear(object on, Dictionary<string, object> look) {
        dynamic cells = on;
        foreach (var part in look) {
            object value = part.Value;
            string word = value as string;
            switch (part.Key) {
                case "bold": cells.Font.Bold = (bool)value; break;
                case "italic": cells.Font.Italic = (bool)value; break;
                case "underline": cells.Font.Underline = (bool)value ? 2 : -4142; break;
                case "strike": cells.Font.Strikethrough = (bool)value; break;
                case "size": cells.Font.Size = Convert.ToDouble(value); break;
                case "color": if (word == null) cells.Font.ColorIndex = -4105; else cells.Font.Color = Bgr(word); break;
                case "bg": if (word == null) cells.Interior.Pattern = -4142; else { cells.Interior.Pattern = 1; cells.Interior.Color = Bgr(word); } break;
                case "h": cells.HorizontalAlignment = word == "left" ? -4131 : word == "center" ? -4108 : word == "right" ? -4152 : 1; break;
                case "v": cells.VerticalAlignment = word == "top" ? -4160 : word == "middle" ? -4108 : -4107; break;
                case "wrap": cells.WrapText = (bool)value; break;
                // A Korean Excel calls General G/표준 here and takes no other name for it, but nothing stands for it in all of them.
                case "format": cells.NumberFormat = word == "General" ? "" : word; break;
                default:
                    int side = Sides[part.Key];
                    if (side == 11 && (int)cells.Columns.Count == 1 || side == 12 && (int)cells.Rows.Count == 1) break;
                    dynamic line = cells.Borders[side];
                    if (value == null) { line.LineStyle = -4142; break; }
                    var drawn = (object[])value;
                    int width = Convert.ToInt32(drawn[0]);
                    line.LineStyle = 1;
                    line.Weight = width == 1 ? 2 : width == 2 ? -4138 : 4;
                    if ((string)drawn[1] == "#000000") line.ColorIndex = -4105; else line.Color = Bgr((string)drawn[1]);
                    break;
            }
        }
    }
    /// A color as Office counts them, from one as people write it.
    static int Bgr(string color) { int all = Convert.ToInt32(color.Substring(1), 16); return (all & 255) << 16 | all & 0xff00 | all >> 16; }
    class Typed {
        public int Row, Column; public string Input;
        /// Whether both go in the same way. Excel takes long texts only one by one.
        public bool Goes(Typed with) { return Input.StartsWith("=") == with.Input.StartsWith("=") && Input.Length < 800 && with.Input.Length < 800; }
    }
    static bool percents;
    /// With Excel's usual setting, 30 typed into a cell for percents is 30%. Only its window sees to that.
    /// What is no number to Excel, as 1,2,3 or 30-, is text and stays as it is.
    static bool MayBePercent(string input) { decimal number; return percents && Regex.IsMatch(input, @"^ *[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d*)? *$") && Decimal.TryParse(input, NumberStyles.Number, CultureInfo.InvariantCulture, out number) && Math.Abs(number) >= 1; }
    /// Whether 0.3 shows as 30% in this format. A sign in quotes or behind a \, which a Korean Excel tells as a won sign, only stands there.
    static bool ForPercent(string format) { return Regex.Replace(format ?? "", "\"[^\"]*\"|[\\\\\u20A9_*].", "").Split(';')[0].Contains("%"); }
    /// Whether the sheet has array formulas or hidden cells, which each block is asked for only then.
    static bool arrays, hides;
    /// The formats of whole columns, null for one with several. So only the cells of those are asked for theirs.
    static readonly Dictionary<int, string> formats = new Dictionary<int, string>();
    static string FormatOf(object of, int column, object cells) {
        dynamic sheet = of;
        if (!formats.ContainsKey(column)) formats[column] = Try<string>(() => sheet.Columns[column].NumberFormat as string, null);
        return formats[column] ?? ((dynamic)cells).NumberFormat as string;
    }
    static int typed;
    /// Cells next to each other go in together, as Excel takes 3 ms for each time it is asked.
    static void TypeEdits(dynamic book, IEnumerable<Dictionary<string, object>> edits) {
        foreach (var on in edits.GroupBy(edit => (string)edit["sheet"])) {
            dynamic sheet = book.Worksheets.Item(on.Key);
            formats.Clear();
            arrays = !Try<bool>(() => false.Equals((object)sheet.UsedRange.HasArray), false);
            hides = !Try<bool>(() => sheet.UsedRange.SpecialCells(12).CountLarge == sheet.UsedRange.CountLarge, false);
            var rows = new List<List<Typed>>();
            foreach (var edit in on.Select(edit => new Typed { Row = Convert.ToInt32(edit["row"]), Column = Convert.ToInt32(edit["col"]), Input = (string)edit["input"] }).OrderBy(edit => edit.Row).ThenBy(edit => edit.Column)) {
                Typed last = rows.Count > 0 ? rows[rows.Count - 1].Last() : null;
                if (last != null && last.Row == edit.Row && last.Column + 1 == edit.Column && last.Goes(edit)) rows[rows.Count - 1].Add(edit); else rows.Add(new List<Typed> { edit });
            }
            var block = new List<List<Typed>>();
            foreach (var row in rows.OrderBy(row => row[0].Column).ThenBy(row => row.Count).ThenBy(row => row[0].Row)) {
                Typed above = block.Count > 0 ? block[block.Count - 1][0] : null;
                if (above != null && !(above.Row + 1 == row[0].Row && above.Column == row[0].Column && block[0].Count == row.Count && above.Goes(row[0]))) { TypeBlock((object)sheet, block); block.Clear(); }
                block.Add(row);
            }
            TypeBlock((object)sheet, block);
        }
    }
    static void TypeBlock(object on, List<List<Typed>> block) {
        dynamic sheet = on;
        int high = block.Count, wide = block[0].Count;
        Typed first = block[0][0];
        // For fewer it takes as many questions.
        if (high * wide > 3 && Try<bool>(() => {
            dynamic cells = sheet.Range[sheet.Cells[first.Row, first.Column], sheet.Cells[first.Row + high - 1, first.Column + wide - 1]];
            // Together they would leave out the rows that a filter hides. For only some of the cells the other is null.
            if (hides && (int)cells.SpecialCells(12).Count != high * wide || arrays && !false.Equals((object)cells.HasArray)) return false;
            var inputs = new object[high, wide];
            for (int column = 0; column < wide; column++) {
                string format = block.Any(row => MayBePercent(row[column].Input)) ? FormatOf((object)sheet, first.Column + column, (object)cells.Columns[column + 1]) : "";
                if (format == null) return false;
                for (int row = 0; row < high; row++) inputs[row, column] = block[row][column].Input + (ForPercent(format) && MayBePercent(block[row][column].Input) ? "%" : "");
            }
            Enter((object)cells, inputs, first.Input);
            return true;
        }, false)) return;
        // One by one, which also tells the cell that Excel does not take.
        foreach (var edit in block.SelectMany(row => row)) {
            dynamic cell = sheet.Cells[edit.Row, edit.Column];
            // Tens of thousands take minutes, and who hears nothing for three gives up.
            if (++typed % 1000 == 0) Say(new { });
            try {
                if (!arrays || !Try<bool>(() => (bool)cell.HasArray, false)) { Enter((object)cell, edit.Input + (MayBePercent(edit.Input) && ForPercent(FormatOf((object)sheet, edit.Column, (object)cell)) ? "%" : ""), edit.Input); continue; }
                // In newer versions of Excel a formula may fill other cells by itself, and does so again when it is changed.
                if (Try<bool>(() => (bool)cell.HasSpill, false)) { if (edit.Input.StartsWith("=")) cell.Formula2 = edit.Input; else Enter((object)cell, edit.Input, edit.Input); continue; }
                // Excel leaves the cells of an array formula as they are and does not say so. Only its first one, which has the formula, stands for all.
                dynamic all = cell.CurrentArray;
                if ((int)all.Row != edit.Row || (int)all.Column != edit.Column || (int)all.Count > 1 && !edit.Input.StartsWith("=")) throw new Exception();
                if (edit.Input.StartsWith("=")) all.FormulaArray = edit.Input; else Enter((object)cell, edit.Input, edit.Input);
            } catch (Exception) {
                bool guarded = Try<bool>(() => (bool)sheet.ProtectContents && (bool)cell.Locked, false);
                throw new Exception((guarded ? "PROTECTED:" : "BAD_CELL:") + (string)sheet.Name + "!" + (string)cell.Address[false, false]);
            }
        }
    }
    /// Formulas come and go as English Excel has them. The rest is what somebody types on this PC, where $1,000 are no won and 3시 20분 is a time.
    /// What Excel hands out is `object` here: to choose a method by it, .NET would ask Excel twice more.
    static void Enter(object on, object inputs, string first) { dynamic cells = on, typed = inputs; if (first.StartsWith("=")) cells.Formula = typed; else cells.FormulaLocal = typed; }

    /// Makes pictures and tells of each under its name as soon as it is there, what somebody waits for before the others. One that fails is null.
    static void MakePictures(IEnumerable<string> names, Func<string, byte[]> make, long most) {
        var left = names.ToList();
        for (string name = null; left.Count > 0 && !stopping && most > 0; name = null) {
            while (name == null && wanted.TryPop(out name)) if (!left.Contains(name)) name = null;
            left.Remove(name = name ?? left[0]);
            byte[] picture = Try<byte[]>(() => make(name), null);
            if (picture != null) most -= picture.Length;
            Tell(name, picture == null ? null : Convert.ToBase64String(picture));
        }
    }
    static void DrawShapes(dynamic excel, dynamic book) {
        var shapes = ((object[])asked["items"]).Cast<Dictionary<string, object>>().ToDictionary(shape => (string)shape["id"]);
        MakePictures(shapes.Keys, name => Draw(book, (string)shapes[name]["sheet"], shapes[name]["name"]), long.MaxValue);
    }

    /// Tells what is in the workbook line by line: its sheets, the cells of each, the one at `first` before the others, and then
    /// the pictures, which take longest. So the app shows a sheet while the rest is still being read.
    static void ReadWorkbook(dynamic excel, dynamic book) {
        int? rights = Rights(book);
        MayRead(rights);
        var names = new List<string>();
        foreach (dynamic sheet in book.Worksheets) if ((int)sheet.Visible == Visible) names.Add((string)sheet.Name);
        Tell("book", new { names, labelled = Labelled(book), mayEdit = Has(rights, Edit), late = Try<bool>(() => (bool)book.Date1904, false) });
        long characters = 0;
        var order = Enumerable.Range(0, names.Count).OrderBy(index => index != Number("first")).ToList();
        var shapes = new List<string>();
        foreach (int index in order) {
            if (stopping) return;
            dynamic sheet = book.Worksheets.Item(names[index]);
            List<KeyValuePair<int, RectangleF>> here = Shapes(sheet);
            shapes.AddRange(here.Select(shape => index + "-" + shape.Key));
            Tell(index, ReadSheet(excel, sheet, here, ref characters));
            // Somebody waits for these. Without them the sheet is only plainer.
            try { Dresses(book, sheet, index); } catch (Exception) { Tell(index + "+", null); }
        }
        MakePictures(shapes, name => { var at = name.Split('-').Select(int.Parse).ToArray(); return Draw(book, names[at[0]], at[1]); }, MostPictures);
    }
    /// The cells up to there in Excel's own XML for a range, 11: values, formulas, looks, merged cells and sizes.
    static string Cells(dynamic sheet, int rows, int columns) {
        object area = sheet.Range[sheet.Cells[1, 1], sheet.Cells[rows, columns]];
        return (string)area.GetType().InvokeMember("Value", BindingFlags.GetProperty, null, area, new object[] { 11 });
    }
    static int LastRow(dynamic used) { return Math.Min(Number("rows"), (int)used.Row + (int)used.Rows.Count - 1); }
    static int LastColumn(dynamic used) { return Math.Min(Number("columns"), (int)used.Column + (int)used.Columns.Count - 1); }
    /// The first row with anything, in the formulas, in part of a cell, row by row, forwards from behind the last cell.
    static int FirstFilled(dynamic used) { return Try<int>(() => (int)used.Find("*", used.Cells[used.Rows.Count, used.Columns.Count], -4123, 2, 1, 1, false).Row, 0); }
    /// Whether a cell from there on has a value or a formula, up to the last one that is used.
    static bool Beyond(object excel, object sheet, int row, int column, int lastRow, int lastColumn) {
        dynamic program = excel, on = sheet;
        return row <= lastRow && column <= lastColumn && Try<bool>(() => (double)program.WorksheetFunction.CountA(on.Range[on.Cells[row, column], on.Cells[lastRow, lastColumn]]) > 0, false);
    }
    static object ReadSheet(dynamic excel, dynamic sheet, List<KeyValuePair<int, RectangleF>> shapes, ref long characters) {
        dynamic used = sheet.UsedRange;
        int rows = LastRow(used), columns = LastColumn(used), lastRow = (int)used.Row + (int)used.Rows.Count - 1, lastColumn = (int)used.Column + (int)used.Columns.Count - 1;
        string cells = Cells(sheet, rows, columns);
        characters += cells.Length;
        if (characters > MostCharacters) throw new Exception("TOO_BIG");
        sheet.Activate();
        dynamic window = excel.ActiveWindow;
        bool frozen = Try<bool>(() => (bool)window.FreezePanes, false);
        int down = frozen ? (int)window.SplitRow : 0, across = frozen ? (int)window.SplitColumn : 0;
        return new {
            cells = Pack(cells), firstRow = (int)used.Row, firstFilled = FirstFilled(used),
            // What Dresses tells about later.
            conditions = Try<int>(() => (int)sheet.Cells.FormatConditions.Count, 0), tables = Try<int>(() => (int)sheet.ListObjects.Count, 0),
            formulas = Formulas(sheet, used, rows, columns),
            // With what Excel had scrolled past when they were frozen.
            frozenRows = down > 0 ? down + (int)window.Panes[1].ScrollRow - 1 : 0, frozenColumns = across > 0 ? across + (int)window.Panes[1].ScrollColumn - 1 : 0,
            gridLines = Try<bool>(() => (bool)window.DisplayGridlines, true), zoom = Try<int>(() => (int)window.Zoom, 100),
            moreRows = Beyond((object)excel, (object)sheet, rows + 1, 1, lastRow, lastColumn), moreColumns = Beyond((object)excel, (object)sheet, 1, columns + 1, lastRow, lastColumn),
            filter = Try<string>(() => Filter(sheet), null), filtered = Filtered(sheet),
            lists = Try<List<object>>(() => Lists(sheet), new List<object>()),
            drawings = shapes.Select(shape => new object[] { shape.Key, shape.Value.X, shape.Value.Y, shape.Value.Width, shape.Value.Height }).ToList(),
        };
    }

    /// The cells with Excel's filter buttons, or those of the first table that has them.
    static string Filter(dynamic sheet) {
        if ((bool)sheet.AutoFilterMode) return sheet.AutoFilter.Range.Address[false, false];
        // Without the row of totals, which the filter of a table itself counts in.
        foreach (dynamic table in sheet.ListObjects) if ((bool)table.ShowAutoFilter) return sheet.Range[table.HeaderRowRange, table.DataBodyRange].Address[false, false];
        return null;
    }

    static string Filtered(dynamic sheet) {
        var found = new List<string>();
        try {
            if ((bool)sheet.AutoFilterMode && (bool)sheet.AutoFilter.FilterMode) found.Add((string)sheet.AutoFilter.Range.Address[false, false]);
            foreach (dynamic table in sheet.ListObjects) if ((bool)table.ShowAutoFilter && (bool)table.AutoFilter.FilterMode) found.Add((string)table.Range.Address[false, false]);
        } catch (Exception) { }
        return String.Join(",", found);
    }

    /// The formulas as people write them, each with its row and column. Excel's XML leaves out those that look at another sheet.
    static string Formulas(dynamic sheet, dynamic used, int lastRow, int lastColumn) {
        object any = used.HasFormula; // Null for some of the cells.
        if (any is bool && !(bool)any) return null;
        var found = new List<object[]>();
        int top = used.Row, left = used.Column, height = lastRow - top + 1, width = lastColumn - left + 1;
        for (int from = 1, step = Math.Max(1, 200000 / Math.Max(1, width)); from <= height; from += step) {
            object read = sheet.Range[sheet.Cells[top + from - 1, left], sheet.Cells[Math.Min(lastRow, top + from + step - 2), lastColumn]].Formula;
            var cells = read as object[,];
            if (cells == null) { if (Convert.ToString(read).StartsWith("=")) found.Add(new[] { top + from - 1, left, read }); continue; }
            for (int row = 1; row <= cells.GetLength(0); row++) for (int column = 1; column <= cells.GetLength(1); column++) {
                var formula = cells[row, column] as string;
                if (formula != null && formula.Length > 1 && formula[0] == '=') found.Add(new object[] { top + from + row - 2, left + column - 1, formula });
            }
        }
        return Pack(Json(found));
    }

    static string Pack(string text) {
        using (var packed = new MemoryStream()) {
            using (var zip = new GZipStream(packed, CompressionLevel.Fastest)) { var bytes = Encoding.UTF8.GetBytes(text); zip.Write(bytes, 0, bytes.Length); }
            return Convert.ToBase64String(packed.ToArray());
        }
    }

    /// The company's label, which Excel wants on every workbook it saves. Older versions only know it as a property.
    static bool Labelled(dynamic book) {
        if (Try<bool>(() => !String.IsNullOrEmpty((string)book.SensitivityLabel.GetLabel().LabelId), false)) return true;
        return Try<bool>(() => {
            foreach (dynamic property in book.CustomDocumentProperties) if (((string)property.Name).StartsWith("MSIP_Label_")) return true;
            return false;
        }, false);
    }

    /// Cells whose value is picked from a list. A stretch of cells with different rules is taken apart, up to a point.
    static List<object> Lists(dynamic sheet) {
        var lists = new List<object>();
        dynamic all;
        try { all = sheet.Cells.SpecialCells(-4174); } catch (Exception) { return lists; } // None on this sheet.
        int left = 150;
        foreach (dynamic area in all.Areas) {
            if (AddList(lists, area, ref left)) continue;
            foreach (dynamic column in area.Columns) {
                if (left <= 0) return lists;
                if (AddList(lists, column, ref left)) continue;
                foreach (dynamic cell in column.Cells) { if (left <= 0) return lists; AddList(lists, cell, ref left); }
            }
        }
        return lists;
    }
    /// False when the cells do not share one rule.
    static bool AddList(List<object> lists, dynamic cells, ref int left) {
        left--;
        try {
            if ((int)cells.Validation.Type == 3) lists.Add(new { cells = (string)cells.Address[false, false], options = Options(cells.Worksheet, (string)cells.Validation.Formula1) });
            return true;
        } catch (Exception) { return false; }
    }
    static readonly Dictionary<string, List<string>> choices = new Dictionary<string, List<string>>();
    /// The choices of a list: written out, or what the cells show that it takes them from. Many lists take them from the same cells.
    static List<string> Options(dynamic sheet, string source) {
        var options = new List<string>();
        if (!source.StartsWith("=")) options.AddRange(source.Split(',').Select(option => option.Trim()));
        else try {
            dynamic cells = sheet.Evaluate(source).Cells;
            string from = cells.Address[true, true, 1, true];
            if (choices.ContainsKey(from)) return choices[from];
            choices[from] = options;
            foreach (dynamic cell in cells) { if (options.Count >= 300) break; options.Add((string)cell.Text); }
        } catch (Exception) { }
        options.RemoveAll(option => option == "");
        return options.Take(300).ToList();
    }

    // ---- What dresses the cells beyond their looks

    static readonly string[] PartsOfTable = { "wholeTable", "headerRow", "totalRow", "firstColumn", "lastColumn", "firstRowStripe", "secondRowStripe", "firstColumnStripe", "secondColumnStripe", "firstHeaderCell", "lastHeaderCell", "firstTotalCell", "lastTotalCell" };
    /// The conditional formats of a sheet and the styles of its tables, which Excel's XML leaves out. Every question to Excel takes a
    /// millisecond or more, so some thousand rules, as copying makes them, are not all told of.
    static void Dresses(dynamic book, dynamic sheet, int index) {
        int count = Try<int>(() => (int)sheet.Cells.FormatConditions.Count, 0), made = Try<int>(() => (int)sheet.ListObjects.Count, 0);
        if (count + made == 0) return;
        var since = Stopwatch.StartNew();
        var rules = new List<object>();
        var tables = new List<object>();
        var styles = new Dictionary<string, object>();
        var formulas = new List<string>();
        for (int i = 1; i <= made && i <= 50; i++) try { AddTable(sheet.ListObjects.Item(i), tables, styles); } catch (Exception) { }
        dynamic conditions = sheet.Cells.FormatConditions;
        for (int i = 1; i <= count && !stopping && since.ElapsedMilliseconds < 5000; i++) try { rules.Add(Rule(conditions.Item(i), formulas)); } catch (Exception) { }
        var names = new Dictionary<string, string>();
        var others = new Dictionary<string, object>();
        foreach (string word in formulas.SelectMany(formula => Regex.Matches(Regex.Replace(formula, "\"[^\"]*\"", ""), @"[\p{L}_\\][\p{L}\w.\\]*(?![\p{L}\w.\\(!'])").Cast<Match>()).Select(word => word.Value).Distinct().Where(word => !Regex.IsMatch(word, @"^(?:[A-Z]{1,3}\d*|TRUE|FALSE)$")).Take(100)) {
            string meant = Try<string>(() => (string)sheet.Names.Item(word).RefersTo, null) ?? Try<string>(() => (string)book.Names.Item(word).RefersTo, null);
            if (meant != null) names[word] = meant;
        }
        // Hidden sheets are not told of, but formulas may look at them.
        foreach (Match named in formulas.Concat(names.Values).SelectMany(formula => Regex.Matches(formula, @"(?:'((?:[^']|'')+)'|([\p{L}\w.]+))!").Cast<Match>())) {
            string name = named.Groups[1].Success ? named.Groups[1].Value.Replace("''", "'") : named.Groups[2].Value;
            if (!others.ContainsKey(name)) others[name] = Try<object>(() => {
                dynamic other = book.Worksheets.Item(name), used = other.UsedRange;
                return (int)other.Visible == Visible ? null : new { cells = Pack(Cells(other, LastRow(used), LastColumn(used))), firstRow = (int)used.Row, firstFilled = FirstFilled(used) };
            }, null);
        }
        var theme = made == 0 ? null : new[] { 2, 1, 4, 3, 5, 6, 7, 8, 9, 10, 11, 12 }.Select(i => Try<string>(() => Hex(book.Theme.ThemeColorScheme.Colors(i).RGB), null)).ToArray();
        Tell(index + "+", new { rules, names, others, tables, styles, theme });
    }
    /// A color as people write it, null for none.
    static string Hex(object color) {
        if (color == null || color is DBNull) return null;
        int all = Convert.ToInt32(color);
        return "#" + ((all & 255) << 16 | all & 0xff00 | all >> 16 & 255).ToString("X6");
    }
    static object Known(object value) { return value is DBNull ? null : value; }
    /// What the letters, the fill, the lines and the numbers of a cell turn into. What stays as it is is null.
    static object Dress(dynamic of, params int[] sides) {
        dynamic fill = of.Interior, font = of.Font, borders = of.Borders;
        object pattern = Known(fill.Pattern), under = Known(font.Underline);
        return new {
            fill = pattern == null && Known(fill.ColorIndex) == null ? null : new object[] { pattern, Hex(fill.Color), pattern == null ? null : Hex(fill.PatternColor) },
            color = Hex(font.Color), bold = Known(font.Bold), italic = Known(font.Italic), strike = Known(font.Strikethrough), underline = under == null ? null : (object)(Convert.ToInt32(under) != -4142),
            lines = sides.Select(side => Try<object>(() => {
                dynamic line = borders[side];
                object style = Known(line.LineStyle);
                return style == null || Convert.ToInt32(style) == -4142 ? null : new object[] { style, line.Weight, Hex(line.Color) };
            }, null)).ToArray(),
        };
    }
    static object Rule(dynamic rule, List<string> formulas) {
        int type = rule.Type;
        var told = new Dictionary<string, object> { { "type", type }, { "cells", Areas(rule.AppliesTo) } };
        if (type == 3) told["points"] = Points(rule.ColorScaleCriteria, formulas, new Func<dynamic, object>(point => Hex(point.FormatColor.Color)));
        else if (type == 6) {
            told["points"] = Points(rule.IconCriteria, formulas, new Func<dynamic, object>(point => new object[] { (int)point.Icon, (int)point.Operator }));
            told["alone"] = (bool)rule.ShowIconOnly;
        } else if (type == 4) {
            told["points"] = new[] { Point(rule.MinPoint, formulas, null), Point(rule.MaxPoint, formulas, null) };
            told["alone"] = !(bool)rule.ShowValue;
            told["bar"] = new {
                color = Hex(rule.BarColor.Color), minus = Try<string>(() => (int)rule.NegativeBarFormat.ColorType == 1 ? null : Hex(rule.NegativeBarFormat.Color.Color), null),
                gradient = (int)rule.BarFillType == 1, line = (int)rule.BarBorder.Type == 1 ? Hex(rule.BarBorder.Color.Color) : null, least = (int)rule.PercentMin, most = (int)rule.PercentMax, back = (int)rule.Direction == -5004, axis = (int)rule.AxisPosition,
            };
        } else {
            told["stop"] = (bool)rule.StopIfTrue;
            told["dress"] = Dress(rule, 3, 4, 1, 2);
            told["code"] = Known(rule.NumberFormat);
            if (type == 5) { told["rank"] = (int)rule.Rank; told["percent"] = (bool)rule.Percent; told["way"] = (int)rule.TopBottom; }
            else if (type == 8) told["way"] = (int)rule.DupeUnique;
            else if (type == 12) { told["way"] = (int)rule.AboveBelow; told["deviations"] = (int)rule.NumStdDev; }
            else {
                int way = type == 1 ? (int)rule.Operator : 0;
                told["way"] = way;
                told["formulas"] = (way == 1 || way == 2 ? new[] { (string)rule.Formula1, (string)rule.Formula2 } : new[] { (string)rule.Formula1 });
                formulas.AddRange((string[])told["formulas"]);
            }
        }
        return told;
    }
    static List<object> Points(dynamic criteria, List<string> formulas, Func<dynamic, object> more) {
        var points = new List<object>();
        foreach (dynamic point in criteria) points.Add(Point(point, formulas, more(point)));
        return points;
    }
    /// The kind of a point of a scale, its value and what else is known of it. The lowest of a set of icons has none.
    static object Point(dynamic point, List<string> formulas, object more) {
        string value = Try<string>(() => Convert.ToString((object)point.Value, System.Globalization.CultureInfo.InvariantCulture), null);
        if (value != null && value.StartsWith("=")) formulas.Add(value);
        return new object[] { Try<int>(() => (int)point.Type, 0), value, more };
    }
    /// Excel leaves an address unfinished when it gets longer than 255 letters.
    static string Areas(dynamic range) {
        int count = range.Areas.Count;
        if (count < 12) return range.Address[false, false];
        var areas = new List<string>();
        for (int i = 1; i <= Math.Min(count, 1000); i++) areas.Add((string)range.Areas.Item(i).Address[false, false]);
        return String.Join(",", areas);
    }
    static void AddTable(dynamic table, List<object> tables, Dictionary<string, object> styles) {
        dynamic style = table.TableStyle;
        string name = style is string ? (string)style : (string)style.Name;
        if (String.IsNullOrEmpty(name)) return;
        tables.Add(new {
            cells = (string)table.Range.Address[false, false], style = name, head = (bool)table.ShowHeaders, totals = (bool)table.ShowTotals,
            first = (bool)table.ShowTableStyleFirstColumn, last = (bool)table.ShowTableStyleLastColumn, rows = (bool)table.ShowTableStyleRowStripes, columns = (bool)table.ShowTableStyleColumnStripes,
        });
        if (styles.ContainsKey(name) || (bool)style.BuiltIn) return;
        var parts = new Dictionary<string, object>();
        for (int part = 0; part < PartsOfTable.Length; part++) try {
            dynamic element = style.TableStyleElements[part];
            if ((bool)element.HasFormat) parts[PartsOfTable[part]] = new { size = Try<int>(() => (int)element.StripeSize, 1), dress = Dress(element, 8, 9, 7, 10, 12, 11) };
        } catch (Exception) { }
        styles[name] = parts;
    }

    // ---- What lies on a sheet

    /// Everything on the sheet that is no cell, by its number, with its box.
    static List<KeyValuePair<int, RectangleF>> Shapes(dynamic sheet) {
        var found = new List<KeyValuePair<int, RectangleF>>();
        int count = Try<int>(() => (int)sheet.Shapes.Count, 0);
        for (int i = 1; i <= Math.Min(count, 300); i++) try {
            dynamic shape = sheet.Shapes.Item(i);
            int kind = (int)shape.Type;
            // Comments, and the buttons of a filter.
            if ((int)shape.Visible == 0 || kind == 4 || kind == 8 && Try<bool>(() => (int)shape.FormControlType == 2 && String.IsNullOrEmpty((string)shape.ControlFormat.ListFillRange), false)) continue;
            found.Add(new KeyValuePair<int, RectangleF>(i, Room(shape)));
        } catch (Exception) { }
        return found;
    }
    /// The room a shape takes on the sheet, in points from its corner.
    static RectangleF Room(dynamic shape) {
        float x = (float)shape.Left, y = (float)shape.Top, width = (float)shape.Width, height = (float)shape.Height;
        double turn = Try<double>(() => (double)shape.Rotation, 0) * Math.PI / 180;
        if (turn != 0) {
            float across = (float)(Math.Abs(width * Math.Cos(turn)) + Math.Abs(height * Math.Sin(turn))), down = (float)(Math.Abs(width * Math.Sin(turn)) + Math.Abs(height * Math.Cos(turn)));
            x += (width - across) / 2; y += (height - down) / 2; width = across; height = down;
        }
        // Arrow heads and thick lines go over it, and a straight line has no height of its own.
        if (width < 6 || height < 6 || Try<bool>(() => (int)shape.Connector != 0, false)) { x -= 5; y -= 5; width += 10; height += 10; }
        if (x < 0) { width += x; x = 0; }
        if (y < 0) { height += y; y = 0; }
        return new RectangleF(x, y, width, height);
    }

    /// The part of the sheet that a shape is on. Excel draws the cells below as it would for a document that links to
    /// them, and the box is cut out. This leaves the user's clipboard alone.
    static byte[] Draw(dynamic book, string on, object which) {
        dynamic sheet = book.Worksheets.Item(on), shape = sheet.Shapes.Item(which);
        RectangleF box = Room(shape);
        float x = box.X, y = box.Y, width = box.Width, height = box.Height;
        dynamic first = shape.TopLeftCell, last = shape.BottomRightCell;
        int top = first.Row, left = first.Column, bottom = last.Row, right = last.Column;
        while (left > 1 && (double)sheet.Cells[1, left].Left > x) left--;
        while (top > 1 && (double)sheet.Cells[top, 1].Top > y) top--;
        for (int more = 0; more < 60 && (double)sheet.Cells[1, right + 1].Left < x + width; more++) right++;
        for (int more = 0; more < 200 && (double)sheet.Cells[bottom + 1, 1].Top < y + height; more++) bottom++;
        double cellsLeft = sheet.Cells[1, left].Left, cellsTop = sheet.Cells[top, 1].Top;
        double cellsWidth = (double)sheet.Cells[1, right + 1].Left - cellsLeft, cellsHeight = (double)sheet.Cells[bottom + 1, 1].Top - cellsTop;
        // Sharp enough to zoom in on a phone, as in features/excel/server/drawings.ts.
        double scale = Math.Min(4.0 / 3 * 2.5, 1600 / Math.Max(width, height));
        using (var cells = Picture(book, on + "!R" + top + "C" + left + ":R" + bottom + "C" + right))
        using (var page = new Bitmap(Math.Max(1, (int)Math.Round(width * scale)), Math.Max(1, (int)Math.Round(height * scale)), PixelFormat.Format24bppRgb)) {
            Paint(page, cells, new RectangleF((float)((cellsLeft - x) * scale), (float)((cellsTop - y) * scale), (float)(cellsWidth * scale), (float)(cellsHeight * scale)));
            var png = Encode(page, false);
            var jpeg = png.Length > 100000 ? Encode(page, true) : null;
            return jpeg != null && jpeg.Length < png.Length * 0.7 ? jpeg : png;
        }
    }

    /// Excel closes a hidden workbook as soon as a piece taken from it like this is let go, so all are kept until it is closed.
    static readonly List<object> taken = new List<object>();
    /// A stretch of cells as Excel gives it to a document with a link to it.
    static Metafile Picture(object book, string cells) {
        var id = new Guid("0000010E-0000-0000-C000-000000000046"); // IDataObject
        object found;
        ((IOleItemContainer)book).GetObject(cells, 0, IntPtr.Zero, ref id, out found);
        taken.Add(found);
        var wanted = new FORMATETC { cfFormat = 14, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = TYMED.TYMED_ENHMF };
        STGMEDIUM given;
        ((IDataObject)found).GetData(ref wanted, out given);
        return new Metafile(given.unionmember, true);
    }

    [DllImport("gdi32.dll")] static extern bool PlayEnhMetaFile(IntPtr canvas, IntPtr picture, ref Box at);
    [DllImport("gdi32.dll")] static extern bool DeleteEnhMetaFile(IntPtr picture);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr canvas, int mode);
    [StructLayout(LayoutKind.Sequential)] struct Box { public int Left, Top, Right, Bottom; }
    /// Draws the picture, once only, as Windows itself does, as .NET gives letters rough and heavy edges, and larger, to smooth them.
    static void Paint(Bitmap page, Metafile picture, RectangleF at) {
        int more = Math.Max(1, Math.Min(3, 5000 / Math.Max(page.Width, page.Height)));
        using (var large = new Bitmap(page.Width * more, page.Height * more, PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(large)) {
                graphics.Clear(Color.White);
                var place = new Box { Left = (int)Math.Round(at.Left * more), Top = (int)Math.Round(at.Top * more), Right = (int)Math.Round(at.Right * more), Bottom = (int)Math.Round(at.Bottom * more) };
                IntPtr canvas = graphics.GetHdc(), drawing = picture.GetHenhmetafile();
                try { SetStretchBltMode(canvas, 4); PlayEnhMetaFile(canvas, drawing, ref place); }
                finally { graphics.ReleaseHdc(canvas); DeleteEnhMetaFile(drawing); }
            }
            Average(large, page, more);
        }
    }
    /// Makes one dot of every `more` by `more`, which for letters is as good as anything slower.
    static void Average(Bitmap large, Bitmap small, int more) {
        var from = large.LockBits(new Rectangle(0, 0, large.Width, large.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        var to = small.LockBits(new Rectangle(0, 0, small.Width, small.Height), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
        int width = small.Width * 3, all = more * more;
        Parallel.For(0, small.Height, () => new byte[from.Stride * more], (y, state, rows) => {
            var row = new byte[width];
            Marshal.Copy(from.Scan0 + y * more * from.Stride, rows, 0, rows.Length);
            for (int x = 0; x < width; x++) {
                int sum = all / 2, start = (x / 3 * more) * 3 + x % 3;
                for (int down = 0; down < more; down++) for (int across = 0; across < more; across++) sum += rows[start + down * from.Stride + across * 3];
                row[x] = (byte)(sum / all);
            }
            Marshal.Copy(row, 0, to.Scan0 + y * to.Stride, width);
            return rows;
        }, rows => { });
        large.UnlockBits(from); small.UnlockBits(to);
    }
    static void Shrink(Bitmap large, Bitmap small, bool onWhite) {
        using (var graphics = Graphics.FromImage(small))
        using (var edges = new ImageAttributes()) {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic; graphics.PixelOffsetMode = PixelOffsetMode.HighQuality; graphics.CompositingMode = onWhite ? CompositingMode.SourceOver : CompositingMode.SourceCopy;
            if (onWhite) graphics.Clear(Color.White);
            edges.SetWrapMode(WrapMode.TileFlipXY); // No pale line along the border.
            graphics.DrawImage(large, new Rectangle(0, 0, small.Width, small.Height), 0, 0, large.Width, large.Height, GraphicsUnit.Pixel, edges);
        }
    }
    static readonly ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(codec => codec.MimeType == "image/jpeg");
    static byte[] Encode(Bitmap page, bool jpeg) {
        using (var bytes = new MemoryStream()) {
            if (!jpeg) page.Save(bytes, ImageFormat.Png);
            else using (var options = new EncoderParameters(1)) {
                options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 88L);
                page.Save(bytes, Jpeg, options);
            }
            return bytes.ToArray();
        }
    }

    /// Copies pictures out of a workbook, no larger than a phone needs them. Metafiles and TIFF become PNG, which phones can show, and
    /// a PNG that is large for its pixels, as photos and screenshots are, becomes a JPEG.
    static void Scale() {
        var items = ((object[])asked["items"]).Cast<Dictionary<string, object>>().ToDictionary(item => (string)item["id"]);
        using (var book = new ZipArchive(Open(Asked("path")))) MakePictures(items.Keys, name => {
            var entry = book.Entries.First(part => part.FullName.Replace('\\', '/').Equals((string)items[name]["from"], StringComparison.OrdinalIgnoreCase));
            using (var bytes = new MemoryStream()) {
                using (var packed = entry.Open()) packed.CopyTo(bytes);
                using (var picture = new Bitmap(bytes)) {
                    bool jpeg = picture.RawFormat.Equals(ImageFormat.Jpeg), png = picture.RawFormat.Equals(ImageFormat.Png), photo = jpeg || png && bytes.Length > 30000 && bytes.Length > 0.6 * picture.Width * picture.Height;
                    double scale = Math.Min(1, Convert.ToDouble(items[name]["edge"]) / Math.Max(picture.Width, picture.Height));
                    // Saving it again would only make it larger.
                    if (scale == 1 && (jpeg || png && !photo)) return bytes.ToArray();
                    using (var small = new Bitmap(Math.Max(1, (int)Math.Round(picture.Width * scale)), Math.Max(1, (int)Math.Round(picture.Height * scale)))) { Shrink(picture, small, photo); return Encode(small, photo); }
                }
            }
        }, long.MaxValue);
    }

    // ---- Documents as page images

    static string Page(int number, bool large) { return "page-" + number + (large ? ".jpg" : "-lo.jpg"); }
    /// The larger side of a page image in pixels.
    static int Edge(bool large) { return Number(large ? "edge" : "light"); }
    static Size Pixels(SizeF page, int edge) {
        double scale = edge / Math.Max(page.Width, page.Height);
        return new Size(Math.Max(1, (int)Math.Round(page.Width * scale)), Math.Max(1, (int)Math.Round(page.Height * scale)));
    }
    static object Sizes(IEnumerable<SizeF> pages, bool truncated, bool more) {
        return new { pages = pages.Select(page => Pixels(page, Edge(true))).Select(size => new[] { size.Width, size.Height }).ToList(), truncated, more };
    }

    /// Written under another name first, an image that is there is whole.
    static void Write(string name, bool light, Func<Bitmap> draw) {
        string file = Path.Combine(Asked("out"), name), draft = Path.Combine(Asked("out"), "tmp-" + name);
        if (File.Exists(file)) return;
        using (var page = draw()) File.WriteAllBytes(draft, Compact(page, light));
        File.Move(draft, file);
    }
    /// A page as a file that is quick to send, whatever its name ends with. Most pages are text on plain ground. With 256 colours, each as good as
    /// its own, they make a PNG a fifth as large as a JPEG and sharper. Photos and shades have too many and make a JPEG.
    static byte[] Compact(Bitmap page, bool light) {
        int width = page.Width, height = page.Height, few = width * height / 500;
        var area = new Rectangle(0, 0, width, height);
        var colors = new int[width * height];
        var from = page.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        Marshal.Copy(from.Scan0, colors, 0, colors.Length);
        page.UnlockBits(from);
        var counts = new Dictionary<int, int>();
        for (int at = 0; at < colors.Length && counts.Count < 20000;) {
            int color = colors[at] & 0xffffff, start = at, before;
            while (at < colors.Length && (colors[at] & 0xffffff) == color) colors[at++] = color;
            counts.TryGetValue(color, out before);
            counts[color] = before + at - start;
        }
        var palette = new List<int>();
        var places = new Dictionary<int, byte>();
        int lost = counts.Count < 20000 ? 0 : colors.Length;
        foreach (var color in counts.OrderByDescending(one => one.Value)) {
            if (lost > few) break;
            int near = 0, off = 256;
            for (int i = 0; i < palette.Count && off > 3; i++) {
                int now = Math.Max(Math.Abs((palette[i] >> 16) - (color.Key >> 16)), Math.Max(Math.Abs((palette[i] >> 8 & 255) - (color.Key >> 8 & 255)), Math.Abs((palette[i] & 255) - (color.Key & 255))));
                if (now < off) { off = now; near = i; }
            }
            if (off > 3 && palette.Count < 256) { near = palette.Count; palette.Add(color.Key); }
            else if (off > 3) lost += color.Value;
            places[color.Key] = (byte)near;
        }
        byte[] made;
        if (lost > few) made = Encode(page, true);
        else using (var plain = new Bitmap(width, height, PixelFormat.Format8bppIndexed)) {
            var table = plain.Palette;
            for (int i = 0; i < 256; i++) table.Entries[i] = Color.FromArgb(255, Color.FromArgb(i < palette.Count ? palette[i] : 0));
            plain.Palette = table;
            var to = plain.LockBits(area, ImageLockMode.WriteOnly, PixelFormat.Format8bppIndexed);
            var row = new byte[width];
            for (int at = 0, last = -1, y = 0; y < height; y++) {
                byte place = 0;
                for (int x = 0; x < width; x++, at++) { if (x == 0 || colors[at] != last) place = places[last = colors[at]]; row[x] = place; }
                Marshal.Copy(row, 0, to.Scan0 + y * to.Stride, width);
            }
            plain.UnlockBits(to);
            made = Encode(plain, false);
        }
        return light ? made.Concat(Ink(colors, width, height)).ToArray() : made;
    }
    /// Which 8 by 8 squares show an edge, as letters and lines do and a plain ground does not. A byte with the number of columns, one with
    /// the rows, then a bit for each square, row by row. It goes behind the image, where nothing that shows one looks, with its length last.
    static byte[] Ink(int[] colors, int width, int height) {
        int across = (width + 7) / 8, down = (height + 7) / 8;
        var ink = new byte[2 + (across * down + 7) / 8 + 2];
        ink[0] = (byte)across; ink[1] = (byte)down;
        for (int square = 0; square < across * down; square++) {
            int least = 255, most = 0, left = square % across * 8, top = square / across * 8;
            for (int y = top; y < Math.Min(top + 8, height); y++) for (int x = left; x < Math.Min(left + 8, width); x++) {
                int green = colors[y * width + x] >> 8 & 255;
                if (green < least) least = green;
                if (green > most) most = green;
            }
            if (most - least > 32) ink[2 + square / 8] |= (byte)(128 >> square % 8);
        }
        ink[ink.Length - 2] = (byte)(ink.Length >> 8); ink[ink.Length - 1] = (byte)ink.Length;
        return ink;
    }

    /// Draws every page small and large. The document opens with the first small one, so that comes before all others, and is all there is
    /// to draw ahead. Then what somebody waits for, and from there on the small ones and the large ones. A page that cannot be drawn does
    /// not keep the others.
    static void DrawPages(string told, List<SizeF> pages, int total, Func<int, Size, Bitmap> draw) {
        if (pages.Count < 1) throw new Exception("NO_PAGES");
        var left = new[] { new SortedSet<int>(Enumerable.Range(1, pages.Count)), new SortedSet<int>(Enumerable.Range(1, pages.Count)) };
        for (int at = 1; !stopping && left[1].Count > 0;) {
            int kind = left[0].Count > 0 ? 0 : 1, page = left[kind].FirstOrDefault(number => number >= at);
            if (page == 0) page = left[kind].Min;
            string name;
            if (told == null && wanted.TryPop(out name)) {
                var number = Regex.Match(name, @"^page-(\d{1,4})(-lo)?\.jpg$");
                kind = number.Groups[2].Success ? 0 : 1;
                if (!number.Success || !left[kind].Contains(int.Parse(number.Groups[1].Value))) continue;
                page = at = int.Parse(number.Groups[1].Value);
                Hurry(true);
            } else if (told == null) Hurry(false);
            left[kind].Remove(page);
            name = Page(page, kind == 1);
            string failed = null;
            try { Write(name, kind == 0, () => draw(page, Pixels(pages[page - 1], Edge(kind == 1)))); }
            catch (Exception error) { if (told != null) throw; failed = Inner(error).Message; }
            if (told != null) {
                Tell(told, Sizes(pages, total > pages.Count, false));
                told = null;
                if (asked.ContainsKey("ahead")) return;
            }
            Tell(name, failed);
        }
    }

    static void Slides(object powerpoint) {
        string path = Asked("path"), copy = Path.Combine(Asked("out"), "copy" + Path.GetExtension(path));
        object decks = Get(powerpoint, "Presentations"), deck;
        // Macros stay off, also in a PowerPoint that was running, whose own setting comes back after.
        object macros = Get(powerpoint, "AutomationSecurity");
        Set(powerpoint, "AutomationSecurity", 3);
        try {
            int open = (int)Get(decks, "Count");
            deck = OpenDeck(decks, path);
            // One that is open on the PC comes back itself, with what is not saved yet. It is not ours to show, nor to close.
            if ((int)Get(decks, "Count") == open) {
                using (var from = Open(path)) using (var to = File.Create(copy)) from.CopyTo(to);
                deck = OpenDeck(decks, copy);
            }
        } finally { Set(powerpoint, "AutomationSecurity", macros); }
        // Somebody at the PC may have opened it meanwhile, which gives this one a window.
        try { DrawSlides(deck); } finally { try { if ((int)Get(Get(deck, "Windows"), "Count") == 0) Get(deck, "Close"); File.Delete(copy); } catch (Exception) { } }
    }
    static object OpenDeck(object decks, string path) {
        // PowerPoint takes a password after the path, and has no other way.
        string from = Asked("password") == null ? path : path + "::" + Asked("password");
        // Read-only, not untitled, no window: nothing shows on the PC.
        try { return Get(decks, "Open", from, -1, 0, 0); }
        catch (Exception error) { throw new Exception("OPEN:" + Inner(error).Message.Replace(from, path)); }
    }
    static void DrawSlides(object deck) {
        // Without a label there is nothing to ask.
        if (asked.ContainsKey("label")) MayRead(Rights(deck));
        object setup = Get(deck, "PageSetup"), slides = Get(deck, "Slides");
        int total = (int)Get(slides, "Count"), drawn = 0;
        DrawPages("first", Enumerable.Repeat(new SizeF(Points(setup, "SlideWidth"), Points(setup, "SlideHeight")), Math.Min(total, Number("most"))).ToList(), total, (page, pixels) => {
            if (drawn++ > 0) { alone.ReleaseMutex(); HaveAlone(); }
            string drawing = Path.Combine(Asked("out"), "slide.png");
            Get(Get(slides, "Item", page), "Export", drawing, "PNG", pixels.Width, pixels.Height);
            try { return new Bitmap(new MemoryStream(File.ReadAllBytes(drawing))); } finally { File.Delete(drawing); }
        });
    }

    static void Word() {
        string whole = Path.Combine(Asked("out"), "whole.pdf"), quick = Path.Combine(Asked("out"), "quick.jpg");
        With("Word", (object word) => DrawWord(word, whole, quick));
        if (!asked.ContainsKey("label")) DrawPdf(whole, "pages", allPages);
        File.Delete(whole); File.Delete(quick);
    }
    /// How many pages the Word document has, of which a very long one gives out only the first.
    static int allPages;
    static void DrawWord(object word, string whole, string quick) {
        Set(word, "Visible", false); Set(word, "DisplayAlerts", 0); Set(word, "AutomationSecurity", 3);
        object document;
        // Path, no questions about converting it, read-only, not among the recent files, password.
        try { document = Get(Get(word, "Documents"), "Open", Asked("path"), false, true, false, Asked("password") ?? NoPassword); }
        catch (Exception error) { throw new Exception("OPEN:" + Inner(error).Message); }
        try {
            bool label = asked.ContainsKey("label");
            if (label) MayRead(Rights(document));
            object pages = WordPages(document);
            // Word goes through all of a long document before it counts the pages or makes a PDF of even one. This picture is there at once,
            // though a number of pages that stands on it is the one that was saved.
            try { using (var first = WordPage(pages, 1, Edge(false))) File.WriteAllBytes(quick, Compact(first, true)); Tell("first", Sizes(new[] { WordSize(pages, 1) }, false, true)); }
            catch (Exception) { } // It comes with all the others then.
            if (label) DrawLabelled(document, pages);
            else {
                // To count them takes long with a thousand pages, and so does the PDF. A word between the two says that it goes on.
                Tell("count", allPages = (int)Get(document, "ComputeStatistics", 2));
                // PDF, not opened after, for print (for the screen takes as long and has blurred pictures), all of it or the pages that
                // are shown, only the contents, without properties, rights, bookmarks and tags.
                int most = Number("most");
                Get(document, "ExportAsFixedFormat", whole, 17, false, 0, allPages > most ? 3 : 0, 1, most, 0, false, false, 0, false);
            }
        } finally { try { Get(document, "Close", false); } catch (Exception) { } }
    }
    /// Word does not make a PDF of a document its label encrypted without asking. It hands out the pages as pictures instead,
    /// as far as the label lets this user take contents out.
    static void DrawLabelled(object document, object pages) {
        Get(document, "Repaginate");
        int total = (int)Get(pages, "Count");
        DrawPages("pages", Enumerable.Range(1, Math.Min(total, Number("most"))).Select(number => WordSize(pages, number)).ToList(), total,
            (number, pixels) => WordPage(pages, number, Math.Max(pixels.Width, pixels.Height)));
    }
    /// The pages of an open document, as printed.
    static object WordPages(object document) {
        object window = Get(Get(document, "Windows"), "Item", 1);
        Set(Get(window, "View"), "Type", 3);
        return Get(Get(Get(window, "Panes"), "Item", 1), "Pages");
    }
    static SizeF WordSize(object pages, int number) { object page = Get(pages, "Item", number); return new SizeF(Points(page, "Width"), Points(page, "Height")); }
    static Bitmap WordPage(object pages, int number, int edge) {
        var size = Pixels(WordSize(pages, number), edge);
        using (var bits = new MemoryStream((byte[])Get(Get(pages, "Item", number), "EnhMetaFileBits")))
        using (var picture = new Metafile(bits)) {
            var page = new Bitmap(size.Width, size.Height, PixelFormat.Format24bppRgb);
            Paint(page, picture, new RectangleF(0, 0, page.Width, page.Height));
            return page;
        }
    }

    /// Others can still change, move and delete the file.
    static FileStream Open(string path) {
        path = Path.GetFullPath(path);
        return new FileStream(path.StartsWith(@"\\") ? @"\\?\UNC\"+path.Substring(2) : @"\\?\"+path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
    }
    static string Tail(string path) {
        using (var file = Open(path)) {
            file.Seek(-Math.Min(file.Length, 1 << 18), SeekOrigin.End);
            return new StreamReader(file, Encoding.ASCII).ReadToEnd();
        }
    }
    static PdfDocument Load(Stream file) { return Wait(PdfDocument.LoadFromStreamAsync(ForWindows(file))); }
    static T Wait<T>(Windows.Foundation.IAsyncOperation<T> going) {
        using (var done = new ManualResetEvent(false)) { going.Completed = (_, status) => done.Set(); done.WaitOne(); }
        return going.GetResults();
    }
    /// The declaration of this method names a type that only the Windows SDK has, so it is called by name.
    static IRandomAccessStream ForWindows(Stream stream) {
        return (IRandomAccessStream)typeof(WindowsRuntimeStreamExtensions).GetMethod("AsRandomAccessStream", new[] { typeof(Stream) }).Invoke(null, new object[] { stream });
    }
    static List<SizeF> PageSizes(PdfDocument pdf, int most) {
        var sizes = new List<SizeF>();
        for (uint i = 0; i < Math.Min(pdf.PageCount, most); i++) using (var page = pdf.GetPage(i)) sizes.Add(new SizeF((float)page.Size.Width, (float)page.Size.Height));
        return sizes;
    }
    static void DrawPdf(string path, string told, int total = 0) {
        using (var file = Open(path)) {
            PdfDocument pdf;
            try { pdf = Load(file); }
            // Windows does not know the newest encryption (AES-256) and takes it for damage. The trailer names it.
            catch (Exception error) { throw error.HResult == unchecked((int)0x8007052B) || Tail(path).Contains("/Encrypt") ? new Exception("PASSWORD") : new Exception("The PDF is corrupted or can't be opened.", error); }
            DrawPages(told, PageSizes(pdf, Number("most")), Math.Max(total, (int)pdf.PageCount), (number, pixels) => DrawPdfPage(pdf, number, pixels));
        }
    }
    static Bitmap DrawPdfPage(PdfDocument pdf, int number, Size pixels) {
        var image = new MemoryStream();
        using (var page = pdf.GetPage((uint)number - 1)) {
            var drawing = page.RenderToStreamAsync(ForWindows(image), new PdfPageRenderOptions { DestinationWidth = (uint)pixels.Width, DestinationHeight = (uint)pixels.Height, BitmapEncoderId = Windows.Graphics.Imaging.BitmapEncoder.BmpEncoderId });
            using (var done = new ManualResetEvent(false)) { drawing.Completed = (_, status) => done.Set(); done.WaitOne(); }
            drawing.GetResults();
        }
        return new Bitmap(image);
    }
}
