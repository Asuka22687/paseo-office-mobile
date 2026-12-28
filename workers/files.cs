using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

[assembly:DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
// Lets .NET take paths that begin with \\?\, which may be longer than 260 letters.
[assembly:TargetFramework(".NETFramework,Version=v4.6.2")]

class Files {
    const string Library = "archiveint.dll";
    [DllImport(Library)] static extern IntPtr archive_read_new();
    [DllImport(Library)] static extern int archive_read_free(IntPtr a);
    [DllImport(Library)] static extern int archive_read_support_format_by_code(IntPtr a,int code);
    [DllImport(Library)] static extern int archive_read_support_filter_by_code(IntPtr a,int code);
    [DllImport(Library)] static extern int archive_read_support_format_raw(IntPtr a);
    [DllImport(Library)] static extern int archive_format(IntPtr a);
    [DllImport(Library)] static extern int archive_errno(IntPtr a);
    [DllImport(Library)] static extern int archive_filter_code(IntPtr a,int at);
    [DllImport(Library,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int archive_read_open_filename_w(IntPtr a,string path,UIntPtr block);
    [DllImport(Library)] static extern int archive_read_next_header(IntPtr a,out IntPtr e);
    [DllImport(Library)] static extern long archive_read_data(IntPtr a,byte[] data,UIntPtr size);
    [DllImport(Library)] static extern int archive_read_set_options(IntPtr a,string options);
    [DllImport(Library)] static extern IntPtr archive_entry_pathname(IntPtr e);
    [DllImport(Library)] static extern IntPtr archive_entry_pathname_w(IntPtr e);
    [DllImport(Library)] static extern IntPtr archive_entry_hardlink_w(IntPtr e);
    [DllImport(Library)] static extern IntPtr archive_entry_symlink_w(IntPtr e);
    [DllImport(Library)] static extern int archive_entry_is_encrypted(IntPtr e);
    [DllImport(Library)] static extern int archive_entry_filetype(IntPtr e);
    [DllImport(Library)] static extern long archive_entry_size(IntPtr e);
    [DllImport(Library)] static extern int archive_entry_size_is_set(IntPtr e);
    [DllImport(Library)] static extern int archive_entry_mtime_is_set(IntPtr e);
    [DllImport(Library)] static extern long archive_entry_mtime(IntPtr e);
    [DllImport("kernel32.dll")] static extern bool SetFileTime(SafeFileHandle file,IntPtr created,IntPtr read,ref long written);

    readonly HashSet<string> names=new HashSet<string>(StringComparer.OrdinalIgnoreCase), folders=new HashSet<string>(StringComparer.OrdinalIgnoreCase), made=new HashSet<string>();
    readonly byte[] buffer=new byte[65536];
    readonly string stage;
    int chars, left;
    long remaining=4L*1024*1024*1024;
    static readonly Regex reserved=new Regex(@"^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)",RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public Files(string dir) { stage=dir; }
    /// Goes through what is in an item, and into `file` if there is one. Returns its size, which is less than 0 while the archive does not tell it.
    long Content(long size,Func<int> read,Stream file) {
        long left=size<0 ? remaining : size, all=left;
        int n;
        while ((n=read())>0) {
            if (n>left) throw new Exception("limit");
            if (file!=null) file.Write(buffer,0,n);
            left-=n;
        }
        if (n!=0 || size>=0 && left!=0) throw new InvalidDataException();
        if (size<0) remaining=left;
        return all-left;
    }
    // Archive paths never reach a shell or an archive library's filesystem extractor. What has no place in the new folder is left out and counted.
    void Entry(string name,bool directory,long size,DateTime? time,Func<int> read) {
        if (size>remaining || (chars+=name.Length)>4000000) throw new Exception("limit");
        if (size>0) remaining-=size;
        name=name.Replace('\\','/');
        while (name.StartsWith("./",StringComparison.Ordinal)) name=name.Substring(2);
        if (directory && (name=="." || name=="")) return;
        if (directory) name=name.TrimEnd('/');
        string[] parts=name.Split('/');
        if (parts.Length>64) { left++; return; }
        for (int i=0; i<parts.Length; i++) {
            var part=parts[i];
            if (part.Length>255 || part.Trim(' ','.').Length==0) { left++; return; }
            // Other systems allow names Windows does not, such as "10:30.txt".
            part=string.Join("_",part.Split(Path.GetInvalidFileNameChars()));
            if (part.TrimEnd(' ','.')!=part) part=part.TrimEnd(' ','.')+"_";
            parts[i]=reserved.IsMatch(part) ? "_"+part : part;
        }
        name="";
        for (int i=0; i<parts.Length-(directory?0:1); i++) {
            name+=(i==0 ? "" : "/")+parts[i];
            if (names.Contains(name)) { left++; return; }
            folders.Add(name);
        }
        if (!directory) {
            name=string.Join("/",parts);
            // Other systems tell Makefile from makefile, and a tar may hold a file twice.
            string own=parts[parts.Length-1], parent=name.Substring(0,name.Length-own.Length);
            for (int i=2; folders.Contains(name) || !names.Add(name); i++) { if (i>1000) throw new Exception("limit"); name=parent+Transfer.Numbered(own,i,false); }
            parts[parts.Length-1]=name.Substring(parent.Length);
        }
        if (stage==null) {
            Console.WriteLine((directory?"D":(size<0?Content(size,read,null):size).ToString())+"\t"+name);
            return;
        }
        string dest=stage;
        for (int i=0; i<parts.Length-(directory?0:1); i++) {
            dest=Path.Combine(dest,parts[i]);
            if (made.Add(dest) && (Directory.CreateDirectory(dest).Attributes & FileAttributes.ReparsePoint)!=0) throw new Exception("unsafe");
        }
        if (directory) return;
        dest=Path.Combine(dest,parts[parts.Length-1]);
        // Opened once more for its date, a virus scanner would look into it once more.
        using (var file=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None,1)) {
            Content(size,read,file);
            // Windows has no earlier date. Some programs write the year 1 for none.
            if (time>=new DateTime(1601,1,1)) { long at=time.Value.ToFileTimeUtc(); SetFileTime(file.SafeFileHandle,IntPtr.Zero,IntPtr.Zero,ref at); }
        }
    }

    // Only what the name promises, never the filters that run other programs: tar with gzip, bzip2 or xz.
    static readonly Dictionary<string,int[]> formats=new Dictionary<string,int[]>{{".zip",new[]{0x50000}},{".7z",new[]{0xe0000}},{".rar",new[]{0xd0000,0x100000}}};
    static readonly int[] tar={0x30000}, filters={1,2,6};
    /// One file that was compressed alone, as "log.txt.gz". What is a tar is taken as one also under such a name.
    const int alone=0x90000, nothing=0x60000;
    static readonly Regex single=new Regex(@"(?<!\.tar)\.(?:gz|bz2|xz)$",RegexOptions.IgnoreCase);
    /// Goes through an archive's items without reading what is in them.
    static void Each(string path,string kind,string options,Action<IntPtr,IntPtr> visit) {
        var a=archive_read_new();
        try {
            int[] codes;
            if (!formats.TryGetValue(kind,out codes)) { codes=tar; foreach (int code in filters) archive_read_support_filter_by_code(a,code); }
            foreach (int code in codes) if (archive_read_support_format_by_code(a,code)!=0) throw new Exception("unsupported");
            if (single.IsMatch(path)) { archive_read_support_format_raw(a); archive_read_support_format_by_code(a,nothing); }
            if ((options!=null && archive_read_set_options(a,options)!=0) || archive_read_open_filename_w(a,path,(UIntPtr)65536)!=0) throw new InvalidDataException();
            IntPtr e;
            int status, count=0;
            // -20 is a warning: the item can be read, though its name does not fit the asked code page.
            while ((status=archive_read_next_header(a,out e))==0 || status==-20) {
                if (++count>10000) throw new Exception("limit");
                visit(a,e);
            }
            // A file that is cut short has nothing in it either, and an error to tell.
            if (status!=1 || count==0 && archive_errno(a)!=0) throw new InvalidDataException();
            if (archive_format(a)==nothing) visit(a,IntPtr.Zero);
        } finally { archive_read_free(a); }
    }

    static readonly int ansi=Encoding.Default.CodePage==65001 ? 949 : Encoding.Default.CodePage;
    static string Decode(IntPtr e,int page) {
        var pointer=archive_entry_pathname(e);
        if (pointer==IntPtr.Zero) return null;
        int length=0;
        while (Marshal.ReadByte(pointer,length)!=0) length++;
        var raw=new byte[length];
        Marshal.Copy(pointer,raw,0,length);
        try { return Encoding.GetEncoding(page,EncoderFallback.ExceptionFallback,DecoderFallback.ExceptionFallback).GetString(raw); }
        catch (DecoderFallbackException) { return null; }
    }
    static bool Any(string name,char from) { foreach (char c in name) if (c>=from) return true; return false; }
    static string Wide(IntPtr e) { return Marshal.PtrToStringUni(archive_entry_pathname_w(e)); }

    /// Zip and tar may hold names as bytes of an unstated encoding: UTF-8 from a Mac or Linux, the
    /// system code page from older Windows programs and Explorer. The library reads those as Latin-1.
    static List<string> ZipNames(string path) {
        var system=new List<string>(); var names=new List<string>(); var unstated=new List<int>();
        // Read in the system code page, a name is the same only when the archive states its encoding.
        Each(path,".zip","zip:hdrcharset=CP"+ansi,(a,e)=>system.Add(Wide(e)));
        bool old=false, far=false;
        Each(path,".zip",null,(a,e)=>{
            string name=Wide(e);
            if (name!=null && name!=system[names.Count] && Any(name,'\x80')) {
                unstated.Add(names.Count);
                var utf8=Decode(e,65001);
                if (utf8==null) old=true; else { name=utf8; far|=Any(utf8,'\u0800'); }
            }
            names.Add(name);
        });
        // One program wrote them all. Many Korean syllables, such as those of "화풍", are UTF-8 for rare letters too.
        if (old || !far) foreach (int i in unstated) names[i]=system[i] ?? names[i];
        return names;
    }

    bool lone;
    void Archive(string path) {
        var kind=Path.GetExtension(path).ToLowerInvariant();
        var names=kind==".zip" ? ZipNames(path) : null;
        int at=0;
        Each(path,kind,null,(a,e)=>{
            // An empty file that was compressed alone, as logs are.
            if (lone=e==IntPtr.Zero) {
                if (archive_filter_code(a,0)==0) throw new InvalidDataException();
                Entry(Path.GetFileNameWithoutExtension(path),false,0,null,()=>0);
                return;
            }
            int type=archive_entry_filetype(e);
            var known=names!=null ? names[at++] : null;
            if ((type!=0x4000 && type!=0x8000) || archive_entry_hardlink_w(e)!=IntPtr.Zero ||
                archive_entry_symlink_w(e)!=IntPtr.Zero) { left++; return; }
            lone=archive_format(a)==alone;
            if (lone && archive_filter_code(a,0)==0) throw new InvalidDataException();
            var name=names!=null ? known : lone ? Path.GetFileNameWithoutExtension(path) : Wide(e);
            if (name==null || archive_entry_is_encrypted(e)>0) throw new InvalidDataException();
            if (names==null && !lone && kind!=".7z" && kind!=".rar" && Any(name,'\x80')) name=Decode(e,65001) ?? Decode(e,ansi) ?? name;
            DateTime? time=null;
            if (archive_entry_mtime_is_set(e)!=0) try { time=new DateTime(1970,1,1).AddSeconds(archive_entry_mtime(e)); } catch (ArgumentOutOfRangeException) {}
            Entry(name,type==0x4000,archive_entry_size_is_set(e)!=0 || type==0x4000 ? archive_entry_size(e) : -1,time,()=>checked((int)archive_read_data(a,buffer,(UIntPtr)buffer.Length)));
        });
    }

    public void Unpack(string path) {
        using (File.Open(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            try { Archive(path); }
            catch (TypeLoadException) { throw new Exception("unsupported"); }
        }
        if (stage==null) { if (left>0) Console.WriteLine("-\t"+left); return; }
        var name=Path.GetFileNameWithoutExtension(path);
        name=(lone ? Path.GetFileNameWithoutExtension(name) : Regex.Replace(name,@"\.tar$","",RegexOptions.IgnoreCase)).TrimEnd(' ','.');
        if (name.Length==0 || reserved.IsMatch(name)) name="Archive";
        Console.WriteLine(Transfer.Publish(stage,name));
    }
}

static class Program {
    // Read TargetPath only. Neither commands nor arguments stored in the link are executed.
    static string Target(string path) {
        object shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        for (int i=0; i<8 && path.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase) && File.Exists(path); i++) {
            object link=shell.GetType().InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{path});
            path=(string)link.GetType().InvokeMember("TargetPath",BindingFlags.GetProperty,null,link,null);
        }
        return path;
    }

    /// What to work on, one item a line with its base64 fields apart by tabs. An empty line or the end of the input ends them.
    public static IEnumerable<string[]> Rows() {
        for (string line;!String.IsNullOrEmpty(line=Console.ReadLine());)
            yield return Array.ConvertAll(line.Split('\t'),part=>Encoding.UTF8.GetString(Convert.FromBase64String(part)));
    }

    [STAThread]
    static int Main(string[] args) {
        Console.OutputEncoding=new UTF8Encoding(false);
        try {
            if (args[0]=="link") { Console.WriteLine(Target(args[1])); return 0; }
            if (args[0]=="recycle") return Recycler.Run();
            if (args[0]!="list" && args[0]!="extract") return Transfer.Run(args[0]);
            // A line at a time takes a third longer.
            if (args[0]=="list") Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false),65536));
            new Files(args.Length>2 ? Transfer.Long(args[2]) : null).Unpack(Transfer.Long(args[1]));
            Console.Out.Flush();
            return 0;
        } catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
    }
}

/// Copies, moves and renames, as Explorer would leave things. Nothing is ever overwritten.
static class Transfer {
    delegate uint Progress(long total,long moved,long size,long sent,uint stream,uint reason,IntPtr source,IntPtr target,IntPtr data);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool CopyFileEx(string from,string to,Progress progress,IntPtr data,IntPtr cancel,uint flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool MoveFileEx(string from,string to,uint flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string path,IntPtr security);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectoryEx(string like,string path,IntPtr security);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindFirstFile(string path,byte[] found);
    [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool DeviceIoControl(SafeFileHandle handle,uint code,byte[] input,int given,byte[] output,int room,out int length,IntPtr overlapped);

    public static string Long(string path) { return path.StartsWith(@"\\") ? @"\\?\UNC\"+path.Substring(2) : @"\\?\"+path; }
    static string Plain(string path) { return path.StartsWith(@"\\?\UNC\") ? @"\\"+path.Substring(8) : path.Substring(4); }

    /// "name (2).ext". A name that is as long as Windows allows gives up its end for the number.
    public static string Numbered(string name,int number,bool folder) {
        string ext=folder ? "" : Path.GetExtension(name), mark=" ("+number+")";
        if (ext.Length>100) ext="";
        int keep=Math.Min(name.Length-ext.Length,255-mark.Length-ext.Length);
        if (keep>0 && char.IsHighSurrogate(name[keep-1])) keep--;
        return name.Substring(0,keep)+mark+ext;
    }
    /// Tries `make` with the name, then with "name (2).ext" and so on while something has that name.
    static string Vacant(string dir,string name,bool folder,Func<string,bool> make) {
        for (int i=1;i<=1000;i++) {
            var path=Path.Combine(dir,i==1 ? name : Numbered(name,i,folder));
            if (make(path)) return path;
            int error=Marshal.GetLastWin32Error();
            if (error!=80 && error!=183) throw new Win32Exception(error);
        }
        throw new IOException();
    }
    /// Gives a folder that was just filled its name. A virus scanner may still be reading what is in it.
    public static string Publish(string stage,string name) {
        return Plain(Vacant(Path.GetDirectoryName(stage),name,true,path=>{
            for (int i=0;;i++) {
                if (MoveFileEx(stage,path,0)) return true;
                int error=Marshal.GetLastWin32Error();
                if (i==20 || error!=5 && error!=32) return false;
                Thread.Sleep(150);
            }
        }));
    }

    sealed class Row { public string from, dir, name, to; public bool folder, finished; public int left; public readonly List<Item> items=new List<Item>(); }
    /// A file or folder of a row. `path` is what follows the row's own.
    sealed class Item { public Row row; public string path; public FileSystemInfo info; public bool folder, link, made; public long size; }

    static volatile bool stopped;
    static readonly object gate=new object(), big=new object();
    static long total, copied;
    static int percent=-1, done;

    static void Plan(Row row,FileSystemInfo info,string path) {
        var item=new Item{row=row,path=path,info=info,folder=(info.Attributes&FileAttributes.Directory)!=0};
        if ((info.Attributes&FileAttributes.ReparsePoint)!=0) {
            // A junction or link names another place. Cloud folders have a tag too and are real ones.
            var found=new byte[592];
            FindClose(FindFirstFile(info.FullName,found));
            item.link=(found[39]&0x20)!=0;
        }
        if (!item.folder) { item.size=((FileInfo)info).Length; total+=item.size+1; row.left++; }
        row.items.Add(item);
        if (item.folder && !item.link) foreach (var inside in ((DirectoryInfo)info).EnumerateFileSystemInfos()) Plan(row,inside,path+"\\"+inside.Name);
    }

    /// The link itself, not what it leads to.
    static SafeFileHandle OpenLink(string path,uint access) { return CreateFile(path,access,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero); }
    static bool SetLink(string path,byte[] data,int size) {
        using (var made=OpenLink(path,0x40000000)) return !made.IsInvalid && DeviceIoControl(made,0x900A4,data,size,null,0,out size,IntPtr.Zero); // FSCTL_SET_REPARSE_POINT
    }
    /// Makes the new folder of a link lead where the old one does, or beside it when that is part of what is copied. Most users may not
    /// make a symbolic link, and get a junction in its place.
    static bool Lead(Item item) {
        var data=new byte[16384];
        int size;
        string to=item.row.to+item.path, from=Plain(item.row.from);
        using (var old=OpenLink(item.row.from+item.path,0)) if (old.IsInvalid || !DeviceIoControl(old,0x900A8,null,0,data,data.Length,out size,IntPtr.Zero)) return false; // FSCTL_GET_REPARSE_POINT
        bool symbolic=BitConverter.ToUInt32(data,0)==0xA000000C, beside=symbolic && data[16]==1;
        if (!symbolic && BitConverter.ToUInt32(data,0)!=0xA0000003) return SetLink(to,data,size);
        // Where it leads, after a prefix, and that place as it is shown to people.
        string goal=Encoding.Unicode.GetString(data,(symbolic ? 20 : 16)+BitConverter.ToUInt16(data,8),BitConverter.ToUInt16(data,10));
        if (beside) goal=@"\??\"+Path.GetFullPath(Path.GetDirectoryName(from+item.path)+"\\"+goal);
        bool within=(goal+"\\").StartsWith(@"\??\"+from+"\\",StringComparison.OrdinalIgnoreCase);
        if ((beside || !within) && SetLink(to,data,size)) return true;
        // A junction cannot lead to a server.
        if (symbolic && goal.StartsWith(@"\??\UNC\",StringComparison.OrdinalIgnoreCase)) return false;
        if (within) goal=@"\??\"+Plain(item.row.to)+goal.Substring(from.Length+4);
        byte[] real=Encoding.Unicode.GetBytes(goal), shown=Encoding.Unicode.GetBytes(goal.Substring(4));
        size=16+real.Length+2+shown.Length+2;
        if (size>data.Length) return false;
        Array.Clear(data,0,data.Length);
        BitConverter.GetBytes(0xA0000003).CopyTo(data,0);
        int at=4;
        foreach (int part in new[]{size-8,0,0,real.Length,real.Length+2,shown.Length}) { BitConverter.GetBytes((ushort)part).CopyTo(data,at); at+=2; }
        real.CopyTo(data,16);
        shown.CopyTo(data,16+real.Length+2);
        return SetLink(to,data,size);
    }

    static bool CopyOne(Item item,string to) {
        long before=0;
        // Copying small files side by side saves time. Large ones would only make the disk run to and fro.
        if (item.size>1<<20) Monitor.Enter(big);
        try {
            // FAIL_IF_EXISTS. A stopped copy removes its own half file.
            return item.made=CopyFileEx(item.row.from+item.path,to,(size,moved,a,b,c,d,e,f,g)=>{ Add(moved-before); before=moved; return stopped ? 1u : 0; },IntPtr.Zero,IntPtr.Zero,1);
        } finally { if (item.size>1<<20) Monitor.Exit(big); }
    }
    static void Add(long bytes) {
        lock (gate) {
            copied+=bytes;
            int now=(int)Math.Min(100,100*copied/total);
            if (now>percent) Console.WriteLine(percent=now);
        }
    }
    static void Check(bool ok) { if (!ok) throw new Win32Exception(); }

    /// With what other programs keep beside the old one (its alternate streams), where the new disk can hold that.
    static bool CreateLike(Item item,string path) {
        return !item.link && CreateDirectoryEx(item.row.from+item.path,path,IntPtr.Zero) || CreateDirectory(path,IntPtr.Zero);
    }

    /// Removes what a row holds from its old place, or what was made of it at the new one. Things that came in between stay.
    static bool Remove(string root,List<Item> items) {
        bool all=true;
        for (int i=items.Count-1;i>=0;i--) if (items[i].made) try {
            var path=root+items[i].path;
            // A read-only mark would keep it.
            if (!items[i].link) File.SetAttributes(path,FileAttributes.Normal);
            if (items[i].folder) Directory.Delete(path); else File.Delete(path);
        } catch (Exception) { all=false; }
        return all;
    }
    static void Finish(Row row,bool move) {
        if (move) {
            // Something may have been changed or opened during a long copy.
            Check(MoveFileEx(row.from,row.from,0));
            foreach (var item in row.items) if (!item.folder) {
                var now=new FileInfo(row.from+item.path);
                if (now.Length!=item.size || now.LastWriteTimeUtc!=item.info.LastWriteTimeUtc) throw new IOException();
            }
            row.finished=true;
            foreach (var item in row.items) if (!item.link) try {
                var made=item.folder ? (FileSystemInfo)new DirectoryInfo(row.to+item.path) : new FileInfo(row.to+item.path);
                made.Attributes=FileAttributes.Normal;
                made.CreationTimeUtc=item.info.CreationTimeUtc;
                made.Attributes=item.info.Attributes;
            } catch (Exception) { /* Only the date it was made is lost. */ }
            if (!Remove(row.from,row.items)) throw new IOException();
        }
        row.finished=true;
        Interlocked.Increment(ref done);
    }

    static string Rules(string dir) { return Directory.GetAccessControl(dir,AccessControlSections.Access).GetSecurityDescriptorSddlForm(AccessControlSections.Access); }
    /// As in Explorer, what is moved takes on the permissions of its new folder.
    static void Inherit(Row row) {
        var old=Path.GetDirectoryName(row.from);
        if (String.Equals(old.TrimEnd('\\'),row.dir.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)) return;
        try {
            if (Rules(old)==Rules(row.dir)) return;
            bool could=Opens(row);
            var kept=Rules(row.to);
            Ruled(row,null);
            // The new folder may keep its permissions to itself. Whoever moved it there would then be locked out.
            if (could && !Opens(row)) Ruled(row,kept);
        } catch (Exception) { /* A file server may not allow it. */ }
    }
    /// Gives an item the permissions `rules`, or without them only those its folder hands down.
    static void Ruled(Row row,string rules) {
        var next=row.folder ? (FileSystemSecurity)new DirectorySecurity() : new FileSecurity();
        // Those handed down by a folder it is no longer in (ID) only stay as its own.
        if (rules!=null) next.SetSecurityDescriptorSddlForm(Regex.Replace(rules,@"\((\w+;[A-Z]*?)ID","($1"),AccessControlSections.Access);
        next.SetAccessRuleProtection(false,false);
        if (row.folder) Directory.SetAccessControl(row.to,(DirectorySecurity)next); else File.SetAccessControl(row.to,(FileSecurity)next);
    }
    static bool Opens(Row row) {
        try {
            if (row.folder) using (var inside=Directory.EnumerateFileSystemEntries(row.to).GetEnumerator()) inside.MoveNext();
            else File.Open(row.to,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete).Dispose();
            return true;
        } catch (UnauthorizedAccessException) { return false; }
        catch (IOException) { return true; }
    }

    /// Each row on stdin has the base64 fields path, folder and name. An empty line ends them. A line after it stops the work.
    /// A copy prints how far it is. A move prints where each item is now, behind a ">". Exit code 1 puts the number of finished items on stderr.
    public static int Run(string mode) {
        bool move=mode=="move";
        var rows=new List<Row>();
        try {
            foreach (var row in Program.Rows()) rows.Add(new Row{from=Long(row[0]),dir=Long(row[1]),name=row[2],folder=Directory.Exists(Long(row[0]))});
            new Thread(()=>{ if (Console.ReadLine()!=null) stopped=true; }){IsBackground=true}.Start();
            foreach (var row in rows) {
                if (stopped) throw new OperationCanceledException();
                if (move) try {
                    row.to=Vacant(row.dir,row.name,row.folder,path=>MoveFileEx(row.from,path,0));
                    Inherit(row);
                    row.finished=true;
                    done++;
                    continue;
                } catch (Win32Exception error) {
                    // Another disk.
                    if (error.NativeErrorCode!=17) throw;
                    Check(MoveFileEx(row.from,row.from,0));
                }
                Plan(row,row.folder ? (FileSystemInfo)new DirectoryInfo(row.from) : new FileInfo(row.from),"");
            }
            var files=new List<Item>();
            foreach (var row in rows) {
                foreach (var item in row.items) {
                    if (stopped) throw new OperationCanceledException();
                    if (!item.folder) { files.Add(item); continue; }
                    if (item.path=="") row.to=Vacant(row.dir,row.name,true,path=>CreateLike(item,path)); else Check(CreateLike(item,row.to+item.path));
                    item.made=true;
                    // An empty folder in its place would look like all of it.
                    if (item.link && !Lead(item)) throw new Win32Exception();
                    // Explorer keeps a folder's own icon and look by these.
                    if (!item.link) File.SetAttributes(row.to+item.path,item.info.Attributes&(FileAttributes.ReadOnly|FileAttributes.Hidden|FileAttributes.System));
                }
                if (row.folder && row.left==0 && !row.finished) Finish(row,move);
            }
            Parallel.ForEach(files,new ParallelOptions{MaxDegreeOfParallelism=4},item=>{
                var row=item.row;
                if (item.path=="") row.to=Vacant(row.dir,row.name,false,path=>CopyOne(item,path)); else Check(CopyOne(item,row.to+item.path));
                if (Interlocked.Decrement(ref row.left)==0) Finish(row,move);
            });
            if (move) foreach (var row in rows) Console.WriteLine(">"+Convert.ToBase64String(Encoding.UTF8.GetBytes(Plain(row.to))));
            return 0;
        } catch (Exception) {
            foreach (var row in rows) if (!row.finished && row.to!=null) Remove(row.to,row.items);
            Console.Error.WriteLine(done);
            return 1;
        }
    }
}

/// Deletes through Windows' shell, which alone can fill the recycle bin. Its usual way in, IFileOperation, deletes a file for good
/// that does not fit in there, and tells of it only afterwards. This is the part that it asks first, and which then does nothing.
static class Recycler {
    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IItem {
        void BindToHandler(IntPtr context,ref Guid handler,ref Guid kind,out ITransfer transfer);
        void GetParent(out IItem parent);
        void GetDisplayName(uint form,[MarshalAs(UnmanagedType.LPWStr)] out string name);
    }
    [ComImport, Guid("00adb003-bde9-45c6-8e29-d09f9353e108"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ITransfer {
        void Advise(); void Unadvise(); void SetProperties(); void OpenItem(); void MoveItem();
        void RecycleItem(IItem item,IntPtr bin,uint flags,out IItem recycled);
    }
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path,IntPtr context,ref Guid kind,out IItem item);
    [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern void SHChangeNotify(int what,uint form,string path,IntPtr none);

    /// Each row on stdin is a base64 path. Exit code 1 puts the number of finished items on stderr.
    public static int Run() {
        Guid shellItem=typeof(IItem).GUID, transferSource=typeof(ITransfer).GUID, bhidTransfer=new Guid("d5e346a1-f753-4932-b403-4574800e2498");
        var items=new Dictionary<string,IItem>();
        int done=0;
        try {
            foreach (var row in Program.Rows()) {
                if (new DriveInfo(row[0]).DriveType!=DriveType.Fixed || (File.GetAttributes(Transfer.Long(row[0]))&FileAttributes.ReparsePoint)!=0) throw new IOException();
                IItem item;
                SHCreateItemFromParsingName(row[0],IntPtr.Zero,ref shellItem,out item);
                items.Add(row[0],item);
            }
            foreach (var item in items) {
                IItem parent, recycled; ITransfer transfer; string place;
                item.Value.GetParent(out parent);
                parent.BindToHandler(IntPtr.Zero,ref bhidTransfer,ref transferSource,out transfer);
                transfer.RecycleItem(item.Value,IntPtr.Zero,0,out recycled);
                recycled.GetDisplayName(0x80058000,out place); // SIGDN_FILESYSPATH
                done++;
                // SHCNE_DELETE and SHCNE_CREATE, by path. An open recycle bin and its picture on the desktop follow these.
                SHChangeNotify(4,5,item.Key,IntPtr.Zero);
                SHChangeNotify(2,5,place,IntPtr.Zero);
            }
            return 0;
        } catch (Exception) { Console.Error.WriteLine(done); return 1; }
    }
}
