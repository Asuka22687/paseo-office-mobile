using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

[assembly:DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

// Finds files by name. Names are read once into an index; each question is answered from it while
// a walk behind it adds what is new. Windows tells of each change on a drive of this PC, so that one walk is
// enough there. The indexes are kept on disk for the next time.

/// One folder's content as last read. Never changed, only replaced, so searches need no lock.
sealed class Listing {
    /// Every name followed by a line break. Folders come first, in the order of `subs`.
    public string names; public int[] ends;
    /// What is searched: `names`, or the same with letters and their marks joined when a Mac wrote them apart. That also makes one of signs
    /// that Unicode has twice, as a Korean keyboard writes them: 李 under 이 and under 리, the ohm and the Greek letter.
    public string look; public int[] lookEnds;
    public long[] sizes, times;
    public Folder[] subs;
    public static readonly Listing Empty=new Listing("",new int[0],new long[0],new long[0],new Folder[0]);
    public Listing(string names,int[] ends,long[] sizes,long[] times,Folder[] subs) {
        this.names=look=names; this.ends=lookEnds=ends; this.sizes=sizes; this.times=times; this.subs=subs;
        bool apart=false;
        foreach (char c in names) if (c>='\u0300' && (c<='\u036f' || c>='\u1100' && c<='\u11ff' || c>='\u2126' && c<='\u212b' || c=='\u3099' || c=='\u309a' || c>='\uf900' && c<='\ufaff')) { apart=true; break; }
        if (!apart) return;
        var text=new StringBuilder(names.Length); lookEnds=new int[ends.Length];
        for (int i=0;i<ends.Length;i++) { text.Append(Joined(Name(i))).Append('\n'); lookEnds[i]=text.Length-1; }
        look=text.ToString();
    }
    /// Letters with their marks as one. A name that was cut in the middle of an emoji is no valid text and stays as it is.
    public static string Joined(string text) { try { return text.Normalize(); } catch (ArgumentException) { return text; } }
    public int Start(int i) { return i==0 ? 0 : ends[i-1]+1; }
    public string Name(int i) { int from=Start(i); return names.Substring(from,ends[i]-from); }
}

sealed class Folder {
    /// How often any list was replaced.
    public static int changes;
    public string name;
    Listing read; public Listing list { get { return read; } set { if (read!=value) { read=value; Interlocked.Increment(ref changes); } } }
    /// The folder's own modified time when it was read. A share changes it with every name in it.
    public long time;
    /// When everything below was last checked.
    public long done;
    /// The last walk that queued it.
    public int mark;
    /// When a folder of this PC was made. Another one that takes its name was made at another time.
    public long born;
    /// A link, or one of `Disk.Closed`. It is found by name and not entered.
    public bool closed;
    public Folder Sub(string name) {
        if (list!=null) foreach (var sub in list.subs) if (!sub.closed && String.Equals(sub.name,name,StringComparison.OrdinalIgnoreCase)) return sub;
        return null;
    }
}

/// A drive or a share.
sealed class Unit {
    public string path; public bool remote; public readonly Folder root=new Folder{name=""};
    /// What its index is kept under, null for a drive that comes and goes.
    public string id; public Watch watch;
    /// Folders searched before the ones above them were read. They join the tree when those are.
    public readonly Dictionary<string,Folder> loose=new Dictionary<string,Folder>(StringComparer.OrdinalIgnoreCase);
    public volatile bool dirty; public long saved, saving;
    bool? exact;
    /// Whether the time of a folder in the list above it tells of a change in it.
    public bool Exact { get { if (exact==null) exact=Disk.Exact(path); return exact.Value; } }

    /// The indexed folder of a path, null when nothing was read there. `make` notes it down then.
    public Target At(string path,bool make) {
        var folder=root; string at=this.path; long done=folder.done;
        var parts=path.Substring(at.Length).Split(new[]{'\\'},StringSplitOptions.RemoveEmptyEntries);
        for (int i=0;i<parts.Length;i++) {
            at+="\\"+parts[i];
            // One that searches from above do not enter is searched by itself, and their last look says nothing of it.
            var next=folder==null ? null : folder.Sub(parts[i]);
            if (next==null) {
                done=0;
                lock (loose) if (!loose.TryGetValue(at,out next) && make && i==parts.Length-1) loose[at]=next=new Folder{name=parts[i]};
            }
            folder=next;
            if (folder!=null) done=Math.Max(done,folder.done);
        }
        return folder==null ? null : new Target{unit=this,folder=folder,path=at,done=done};
    }
}

sealed class Target { public Unit unit; public Folder folder; public string path, shown=""; public long done; }

sealed class Job { public Unit unit; public Folder folder; public string path; public long time; }

/// Hears of each folder of a drive in which something changes.
sealed class Watch {
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadDirectoryChangesW(SafeFileHandle folder,IntPtr buffer,int size,bool below,uint what,IntPtr length,IntPtr state,IntPtr done);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetOverlappedResult(SafeFileHandle folder,IntPtr state,out int length,bool wait);
    const int Room=1<<18, Most=20000;
    readonly HashSet<string> changed=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    readonly ManualResetEvent ready=new ManualResetEvent(false);
    long since;
    /// From when on it knows of every change, 0 when it does not.
    public long Since { get { return Interlocked.Read(ref since); } }
    public Watch(Unit unit) {
        new Thread(()=>{ try { Listen(unit); } catch (Exception) { } Interlocked.Exchange(ref since,0); ready.Set(); },262144){IsBackground=true}.Start();
        ready.WaitOne(2000);
    }
    void Listen(Unit unit) {
        // Only the top is held open. A folder that is cannot be renamed, nor those above it.
        using (var top=Disk.CreateFile(unit.path+"\\",1,7,IntPtr.Zero,3,0x42000000,IntPtr.Zero)) {
            IntPtr buffer=Marshal.AllocHGlobal(Room), state=Marshal.AllocHGlobal(32);
            for (;;) {
                for (int i=0;i<32;i+=8) Marshal.WriteInt64(state,i,0);
                // Names of files and folders, sizes and times of writing.
                if (top.IsInvalid || !ReadDirectoryChangesW(top,buffer,Room,true,0x1b,IntPtr.Zero,state,IntPtr.Zero)) return;
                Interlocked.CompareExchange(ref since,DateTime.UtcNow.Ticks,0); ready.Set();
                int length;
                // 1022: there was more than has room, as with a length of 0.
                if (!GetOverlappedResult(top,state,out length,true)) { if (Marshal.GetLastWin32Error()!=1022) return; length=0; }
                var parents=new List<string>();
                for (int at=0, next=length==0 ? 0 : -1;next!=0;at+=next) {
                    next=Marshal.ReadInt32(buffer,at);
                    string name=Marshal.PtrToStringUni(buffer+at+12,Marshal.ReadInt32(buffer,at+8)/2);
                    string parent=name.Substring(0,Math.Max(0,name.LastIndexOf('\\')));
                    // Some programs still name a folder in the old short way, "LONGNA~1". Windows tells of a change by the name that was used for it.
                    if (parent.IndexOf('~')>=0) { string whole=Disk.Whole(unit.path+"\\"+parent).Substring(unit.path.Length+1); name=whole+name.Substring(parent.Length); parent=whole; }
                    parents.Add(parent);
                    // Added, or renamed to this. What was known under the name is another folder, even one that was made at the same moment.
                    int what=Marshal.ReadInt32(buffer,at+4); var known=what==1 || what==5 ? unit.At(unit.path+"\\"+name,false) : null;
                    if (known!=null && !known.folder.closed) lock (known.folder) known.folder.list=null;
                }
                lock (changed) {
                    if (length==0 || changed.Count>Most) { changed.Clear(); Interlocked.Exchange(ref since,0); continue; }
                    changed.UnionWith(parents);
                }
            }
        }
    }
    public void Again(Job job) { lock (changed) changed.Add(job.path.Substring(Math.Min(3,job.path.Length))); }
    /// The known folders of the drive that changed below `top` since they were read. They are not named again.
    public List<Job> Take(Unit unit,string top) {
        var jobs=new List<Job>(); var gone=new List<string>();
        lock (changed) {
            foreach (var path in changed) if (top.Length<3 || (path+"\\").StartsWith(top.Substring(3)+"\\",StringComparison.OrdinalIgnoreCase)) gone.Add(path);
            foreach (var path in gone) changed.Remove(path);
        }
        foreach (var path in gone) {
            var known=unit.At(unit.path+"\\"+path,false);
            // One that was not read yet will be.
            if (known!=null && known.folder.list!=null) jobs.Add(new Job{unit=unit,folder=known.folder,path=known.path});
        }
        return jobs;
    }
}

static class Disk {
    /// Generated files, and what file servers keep beside the real ones: every file again for each snapshot, thumbnails and deleted files.
    static readonly HashSet<string> Closed=new HashSet<string>(StringComparer.OrdinalIgnoreCase){"node_modules",".git","$RECYCLE.BIN","@Recently-Snapshot","@Recycle","#snapshot","#recycle",".snapshot","@eaDir",".@__thumb"};
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode,Pack=4)] struct Found {
        public uint attributes; public long created, accessed, written; public uint sizeHigh, sizeLow, tag, reserved;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string name;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)] public string shortName;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr FindFirstFileEx(string path,int info,out Found found,int op,IntPtr filter,int flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool FindNextFile(IntPtr handle,out Found found);
    [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool GetVolumeInformation(string root,IntPtr name,int size,out uint serial,IntPtr longest,out uint flags,IntPtr kind,int length);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] static extern bool DeviceIoControl(SafeFileHandle handle,uint code,byte[] input,int given,byte[] output,int room,out int length,IntPtr overlapped);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetFinalPathNameByHandle(SafeFileHandle folder,StringBuilder path,int length,int how);
    [DllImport("kernel32.dll")] static extern bool GetFileTime(SafeFileHandle folder,out long made,IntPtr accessed,IntPtr written);
    [DllImport("mpr.dll",CharSet=CharSet.Unicode)] static extern int WNetGetConnection(string drive,StringBuilder path,ref int length);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Share { public string name; public uint type; public string remark; }
    [DllImport("netapi32.dll",CharSet=CharSet.Unicode)] static extern int NetShareEnum(string server,int level,out IntPtr buffer,int max,out int read,out int total,IntPtr resume);
    [DllImport("netapi32.dll")] static extern int NetApiBufferFree(IntPtr buffer);

    public static string Native(string path) { return path.StartsWith(@"\\") ? @"\\?\UNC\"+path.Substring(2) : @"\\?\"+path; }

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern int GetLongPathName(string path,StringBuilder whole,int length);
    /// The path without short names, or the same one when it is not there any more.
    public static string Whole(string path) {
        var whole=new StringBuilder(32768); int length=GetLongPathName(Native(path),whole,whole.Capacity);
        return length>0 && length<whole.Capacity ? whole.ToString().Substring(4) : path;
    }

    static long Size(Found item) { return ((long)item.sizeHigh<<32)|item.sizeLow; }
    /// Junctions and symbolic links name another place. Cloud folders have a tag too and are real ones.
    static bool Link(Found item) { return (item.attributes&1024)!=0 && (item.tag&0x20000000)!=0; }
    /// One folder with sizes and times, which arrive with the names. Returns a Windows error, 0 when all went well.
    static int Entries(string path,List<Found> dirs,List<Found> files) {
        Found found;
        IntPtr handle=FindFirstFileEx(Native(path)+@"\*",1,out found,0,IntPtr.Zero,2);
        int last;
        if (handle==new IntPtr(-1)) last=Marshal.GetLastWin32Error();
        else try {
            do { if (found.name!="." && found.name!="..") ((found.attributes&16)!=0 ? dirs : files).Add(found); } while (FindNextFile(handle,out found));
            last=Marshal.GetLastWin32Error();
        } finally { FindClose(handle); }
        // An empty drive has nothing, and the last file no next one.
        return last==2 || last==18 ? 0 : last;
    }

    /// When a folder of this PC was made, 0 when there is none. Below 0 when its path leads through a link, and changes are told of where that leads.
    public static long Born(string path) {
        long made=-1; var real=new StringBuilder(32768);
        // FILE_READ_ATTRIBUTES, and FILE_FLAG_BACKUP_SEMANTICS for a folder.
        using (var folder=CreateFile(Native(path)+"\\",0x80,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
            if (folder.IsInvalid) { int error=Marshal.GetLastWin32Error(); return error==2 || error==3 ? 0 : -1; }
            if (GetFinalPathNameByHandle(folder,real,real.Capacity,0)==0 || !String.Equals(real.ToString().TrimEnd('\\'),Native(path),StringComparison.OrdinalIgnoreCase)) return -1;
            return GetFileTime(folder,out made,IntPtr.Zero,IntPtr.Zero) ? made : -1;
        }
    }
    /// Reads one folder and returns a Windows error, 0 when all went well.
    public static int Read(string path,Folder folder,Unit unit,out Listing result) {
        result=null;
        var dirs=new List<Found>(); var files=new List<Found>(); int error=Entries(path,dirs,files);
        if (error!=0) return error;
        int folders=dirs.Count; dirs.AddRange(files);
        int count=dirs.Count, length=0;
        foreach (var item in dirs) length+=item.name.Length+1;
        var names=new StringBuilder(length); var ends=new int[count]; var sizes=new long[count]; var times=new long[count];
        var subs=folders==0 ? Listing.Empty.subs : new Folder[folders];
        var before=folder.list; Dictionary<string,Folder> known=null; bool same=before!=null && before.ends.Length==count && before.subs.Length==folders;
        for (int i=0;i<count;i++) {
            var item=dirs[i];
            names.Append(item.name); ends[i]=names.Length; names.Append('\n');
            times[i]=item.written;
            if (i>=folders) sizes[i]=Size(item);
            same=same && before.times[i]==times[i] && before.sizes[i]==sizes[i] && before.ends[i]==ends[i];
            if (i>=folders) continue;
            Folder sub=null; bool closed=Link(item) || Closed.Contains(item.name);
            // Usually nothing moved and the same folder is in the same place.
            if (before!=null && i<before.subs.Length && before.subs[i].name==item.name) sub=before.subs[i];
            else if (before!=null && before.subs.Length>0) {
                if (known==null) { known=new Dictionary<string,Folder>(StringComparer.Ordinal); foreach (var old in before.subs) known[old.name]=old; }
                known.TryGetValue(item.name,out sub);
            }
            // A server that makes the time up from the others changes it now and then.
            if (sub!=null && !unit.remote && sub.born!=0 && sub.born!=item.created) sub=null;
            if (sub==null && !closed && unit.loose.Count>0) lock (unit.loose) { string at=path+"\\"+item.name; if (unit.loose.TryGetValue(at,out sub)) { unit.loose.Remove(at); sub.name=item.name; if (unit.watch!=null) sub.list=null; } }
            if (sub==null) sub=new Folder{name=item.name};
            sub.closed=closed; sub.born=item.created;
            if (closed) sub.list=Listing.Empty;
            subs[i]=sub; same=same && before.subs[i]==sub;
        }
        // Mostly nothing is new, and what was made of the old one stays right.
        result=same && before.names==names.ToString() ? before : new Listing(names.ToString(),ends,sizes,times,subs);
        return 0;
    }

    /// Reads a folder into the index and returns a Windows error. What was known of a server that is away stays.
    public static int Renew(Job job) {
        Folder folder=job.folder; Unit unit=job.unit; Listing list;
        // Of two that read the same one the later has the newer names.
        lock (folder) {
            int error=Read(job.path,folder,unit,out list);
            if (error!=0) {
                if (unit.remote && Lost(error)) return error;
                list=Listing.Empty;
                // Its time says nothing of what is in it then, and is not to be taken for a reason to leave it unread.
                folder.time=-1;
                if (unit.watch!=null && error!=5 && !Missing(error)) unit.watch.Again(job);
            } else if (folder.time!=job.time) { folder.time=job.time; unit.dirty=true; }
            if (folder.list!=list) { folder.list=list; unit.dirty=true; }
            return error;
        }
    }

    /// The time of a file in milliseconds, added up as Node does it: what is less than a quarter of a microsecond below the next one is that one there.
    public static long Milliseconds(long written) {
        long since=written-116444736000000000, second=since/10000000, rest=since%10000000;
        if (rest<0) { second--; rest+=10000000; }
        return (long)Math.Floor(second*1000.0+rest*100/1e6);
    }
    /// One folder for the screen, in one trip to the server instead of one for each file.
    public static void List(StringBuilder o,string path) {
        var dirs=new List<Found>(); var files=new List<Found>(); int error=Entries(path,dirs,files);
        if (error!=0) throw new Failure(Missing(error) ? "missing" : error==5 ? "denied" : Lost(error) ? "offline" : "failed");
        int count=dirs.Count; dirs.AddRange(files);
        var names=new StringBuilder(); var sizes=new StringBuilder(); var times=new StringBuilder(); var links=new StringBuilder();
        for (int i=0;i<dirs.Count;i++) {
            var item=dirs[i];
            if (i>0) { names.Append('/'); sizes.Append(','); times.Append(','); }
            names.Append(item.name); times.Append(Milliseconds(item.written));
            sizes.Append(i<count ? 0 : Size(item));
            if (Link(item)) { if (links.Length>0) links.Append(','); links.Append(i); }
        }
        o.Append("{\"folders\":").Append(count).Append(",\"names\":"); Program.Quote(o,names.ToString());
        o.Append(",\"sizes\":[").Append(sizes).Append("],\"times\":[").Append(times).Append("],\"links\":[").Append(links).Append("]}");
    }
    /// What a folder holds in all, without links and what cannot be read in time.
    public static void Total(StringBuilder o,string path,int limit) {
        var clock=Stopwatch.StartNew(); long size=0; int files=0, folders=0; bool partial=false;
        for (var level=new List<string>{path};level.Count>0;) {
            var next=new List<string>();
            Parallel.ForEach(level,new ParallelOptions{MaxDegreeOfParallelism=16},at=>{
                var dirs=new List<Found>(); var items=new List<Found>(); var inside=new List<string>(); long sum=0; int links=0;
                if (clock.ElapsedMilliseconds>limit || Entries(at,dirs,items)!=0) { partial=true; return; }
                foreach (var item in items) if (Link(item)) links++; else sum+=Size(item);
                foreach (var item in dirs) if (Link(item)) links++; else inside.Add(at+"\\"+item.name);
                lock (next) { size+=sum; files+=items.Count+dirs.Count-links-inside.Count; folders+=inside.Count; partial|=links>0; next.AddRange(inside); }
            });
            level=next;
        }
        o.Append("{\"size\":").Append(size).Append(",\"files\":").Append(files).Append(",\"directories\":").Append(folders).Append(",\"partial\":").Append(partial ? "true}" : "false}");
    }
    /// Windows, as a server, brings the time of a folder up to date in the list above it only when somebody opens that folder. It is
    /// told by its hard links (FILE_SUPPORTS_HARD_LINKS). A NAS, which runs Samba, names none and always has the right time.
    public static bool Exact(string share) { uint serial, flags; return !GetVolumeInformation(share+"\\",IntPtr.Zero,0,out serial,IntPtr.Zero,out flags,IntPtr.Zero,0) || (flags&0x400000)==0; }
    static readonly int[] inner={1,3,8,10,11,16,17};
    /// The number of the volume when the drive is built into this PC, or null. One that can be taken out is not held open.
    public static string Volume(string drive) {
        var about=new byte[1024]; int length; uint serial, flags;
        // IOCTL_STORAGE_QUERY_PROPERTY for the device, whose bus is SCSI, ATA, RAID, SAS, SATA, storage spaces or NVMe. A letter for a folder (subst) is no device.
        using (var device=CreateFile(@"\\.\"+drive,0,7,IntPtr.Zero,3,0,IntPtr.Zero))
            if (device.IsInvalid || !DeviceIoControl(device,0x2D1400,new byte[12],12,about,about.Length,out length,IntPtr.Zero) || about[10]!=0 || Array.IndexOf(inner,BitConverter.ToInt32(about,28))<0) return null;
        return GetVolumeInformation(drive+"\\",IntPtr.Zero,0,out serial,IntPtr.Zero,out flags,IntPtr.Zero,0) ? serial.ToString("x") : null;
    }
    static readonly int[] lost={51,53,54,55,59,64,67,121,1231,1232,1236};
    /// Bad path, name or connection: the server is gone, not the files.
    public static bool Lost(int error) { return Array.IndexOf(lost,error)>=0; }
    public static bool Missing(int error) { return error==2 || error==3 || error==267; }

    /// The share behind a drive letter, or null.
    public static string Mapped(string drive) {
        int length=1024; var path=new StringBuilder(length);
        return WNetGetConnection(drive,path,ref length)==0 ? path.ToString() : null;
    }

    public static List<string> Shares(string server) {
        IntPtr buffer; int read,total; var names=new List<string>();
        int error=NetShareEnum(server,1,out buffer,-1,out read,out total,IntPtr.Zero);
        if (error!=0) throw new Failure(error==5 ? "denied" : "offline");
        try {
            for (int i=0;i<read;i++) {
                var share=(Share)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64()+(long)i*Marshal.SizeOf(typeof(Share))),typeof(Share));
                if ((share.type&0x0fffffff)==0 && !share.name.EndsWith("$")) names.Add(share.name);
            }
        } finally { NetApiBufferFree(buffer); }
        return names;
    }
}

sealed class Failure : Exception { public Failure(string code) : base(code) {} }

/// Reads everything below some folders. A server's own disks set the pace: more requests at once than this gain nothing there.
sealed class Walk {
    static int count;
    readonly int id=Interlocked.Increment(ref count);
    readonly Target[] targets; readonly List<Job> changed;
    // New folders go before those already known, so unfinished places fill up first.
    readonly Queue<Job> fresh=new Queue<Job>(), known;
    readonly object gate=new object();
    int live, threads, broken; volatile bool stopped;
    public readonly bool refreshing; public int looked; public string problem="";
    public readonly ManualResetEvent finished=new ManualResetEvent(false);
    public readonly Stopwatch clock=Stopwatch.StartNew(); public long asked=Stopwatch.GetTimestamp();
    readonly long began=DateTime.UtcNow.Ticks;
    public int Left { get { lock (gate) return fresh.Count+known.Count+live; } }
    public bool Running { get { return !stopped && !finished.WaitOne(0); } }

    /// Reads what the tree has not read yet, and `again` what it has, or only what is known to have changed.
    public Walk(Tree tree,bool again,List<Job> changed) {
        targets=tree.targets; refreshing=again; this.changed=changed; known=new Queue<Job>(changed);
        if (again) foreach (var target in targets) if (target.folder.list!=null) Queue(known,target.unit,target.folder,target.path,0);
        // Shallow ones first: what people look for is seldom at the bottom.
        for (int i=0;i<tree.nodes.Count;i++) if (tree.nodes[i].list==null) Queue(fresh,tree.targets[tree.nodes[i].top].unit,tree.nodes[i].folder,tree.PathOf(i,true),0);
    }
    public void Begin() {
        // More at once let a hard disk choose the order it reads in, and leave less for whoever types meanwhile.
        int most=Array.Exists(targets,target=>target.unit.remote) ? 16 : 8;
        if (!refreshing) most=Math.Max(4,Math.Min(most,fresh.Count+known.Count));
        threads=most;
        for (int i=0;i<most;i++) new Thread(Work,262144){IsBackground=true}.Start();
    }
    void Queue(Queue<Job> queue,Unit unit,Folder folder,string path,long time) {
        if (folder.mark==id) return;
        folder.mark=id;
        queue.Enqueue(new Job{unit=unit,folder=folder,path=path,time=time});
    }
    public void Stop() {
        lock (gate) {
            // What Windows tells once must not get lost.
            if (!stopped) foreach (var job in changed) job.unit.watch.Again(job);
            stopped=true; fresh.Clear(); known.Clear(); Monitor.PulseAll(gate);
        }
    }

    void Work() {
        for (;;) {
            Job next;
            lock (gate) {
                while (fresh.Count+known.Count==0 && live>0 && !stopped) Monitor.Wait(gate);
                if (stopped || fresh.Count+known.Count==0) { Monitor.PulseAll(gate); if (--threads==0) Finish(); return; }
                next=(fresh.Count>0 ? fresh : known).Dequeue();
                live++;
            }
            try { Visit(next); }
            catch (Exception) { }
            lock (gate) {
                live--; looked++;
                if (live+fresh.Count+known.Count==0) Monitor.PulseAll(gate);
            }
            Store.SaveSometimes(next.unit);
        }
    }
    void Visit(Job job) {
        Folder folder=job.folder; Unit unit=job.unit; int error=Disk.Renew(job);
        if (error!=0) {
            bool top=targets.Length==1 && folder==targets[0].folder;
            if (unit.remote && Disk.Lost(error)) { if (Interlocked.Increment(ref broken)>=8 || top) { problem="offline"; Stop(); } }
            else if (top) problem=Disk.Missing(error) ? "missing" : "denied";
            return;
        }
        broken=0;
        var list=folder.list;
        if (list.subs.Length==0) return;
        bool exact=refreshing && unit.remote && unit.Exact;
        lock (gate) {
            if (stopped) return;
            int added=0;
            for (int i=0;i<list.subs.Length;i++) {
                var sub=list.subs[i];
                if (sub.closed) continue;
                if (sub.list==null) Queue(fresh,unit,sub,job.path+"\\"+sub.name,list.times[i]);
                else if (!refreshing) continue;
                // On most shares an unchanged time means unchanged names. With no folders inside, nothing can be new.
                else if (exact && sub.time==list.times[i] && sub.list.subs.Length==0) { looked++; continue; }
                else Queue(known,unit,sub,job.path+"\\"+sub.name,list.times[i]);
                added++;
            }
            if (added>0) Monitor.PulseAll(gate);
        }
    }
    void Finish() {
        clock.Stop();
        foreach (var target in targets) {
            if (!stopped && problem=="" && (refreshing || target.folder.done==0)) { target.folder.done=began; if (target.unit.remote) target.unit.dirty=true; }
        }
        finished.Set();
        // A quick one is done again as quickly, should the program end before it saves all.
        if (refreshing && clock.ElapsedMilliseconds>5000) foreach (var target in targets) { var unit=target.unit; ThreadPool.QueueUserWorkItem(_=>Store.Save(unit)); }
    }
}

/// The indexes, in memory and on disk.
static class Store {
    const int Version=2;
    public static string directory;
    static readonly Dictionary<string,Unit> units=new Dictionary<string,Unit>(StringComparer.OrdinalIgnoreCase);
    /// What changed on shares whose index was not asked for yet.
    static readonly HashSet<string> early=new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    static string FileOf(string path) {
        ulong hash=14695981039346656037;
        foreach (char c in path.ToUpperInvariant()) hash=(hash^c)*1099511628211;
        return Path.Combine(directory,hash.ToString("x16")+".names");
    }
    static Unit UnitOf(string path) {
        Unit unit;
        lock (units) {
            if (!units.TryGetValue(path,out unit)) units[path]=unit=new Unit{path=path,remote=path.StartsWith(@"\\"),saved=-1};
        }
        if (unit.saved<0) lock (unit) if (unit.saved<0) {
            string volume=unit.remote ? "" : Disk.Volume(path);
            if (volume!=null) { unit.id=(path+" "+volume).TrimEnd(); Load(unit); }
            if (volume!=null && !unit.remote) unit.watch=new Watch(unit);
            unit.saved=DateTime.UtcNow.Ticks;
            List<string> late; lock (units) late=new List<string>(early);
            foreach (var at in late) if (at.StartsWith(path+"\\",StringComparison.OrdinalIgnoreCase)) { Changed(at); lock (units) early.Remove(at); }
        }
        return unit;
    }

    /// The indexed folder for a path such as C:\a, Y:\a or \\server\share\a.
    public static Target Find(string path,bool make) {
        path=path.TrimEnd('\\');
        if (path.Length>=2 && path[1]==':') { string far=Disk.Mapped(path.Substring(0,2)); if (far!=null) path=far.TrimEnd('\\')+path.Substring(2); }
        int top=path.StartsWith(@"\\") ? path.IndexOf('\\',path.IndexOf('\\',2)+1) : 2;
        string share=top<0 ? path : path.Substring(0,top);
        if (!make) lock (units) if (!units.ContainsKey(share)) { if (share.StartsWith(@"\\")) early.Add(path); return null; }
        var unit=UnitOf(share);
        return unit.At(path,make);
    }

    /// The plugin changed something in this folder. It is read again at once.
    public static void Changed(string path) {
        var target=Find(path,false);
        if (target!=null && target.folder.list!=null) Disk.Renew(new Job{unit=target.unit,folder=target.folder,path=target.path});
    }

    public static void SaveSometimes(Unit unit) {
        long now=DateTime.UtcNow.Ticks, last=Interlocked.Read(ref unit.saved);
        // A minute apart, more when saving itself takes long. A drive of this PC is read again sooner than that.
        if (!unit.remote || now-last<Math.Max(600000000,unit.saving*30) || Interlocked.CompareExchange(ref unit.saved,now,last)!=last) return;
        ThreadPool.QueueUserWorkItem(_=>Save(unit));
    }
    public static void Save(Unit unit) {
        lock (unit) {
            if (!unit.dirty || unit.id==null) return;
            unit.dirty=false;
            var clock=Stopwatch.StartNew(); string file=FileOf(unit.id), draft=file+".tmp";
            try {
                Directory.CreateDirectory(directory);
                using (var o=new BinaryWriter(new FileStream(draft,FileMode.Create,FileAccess.Write,FileShare.None,1<<20))) {
                    o.Write(Version); o.Write(unit.id);
                    Write(o,unit.root);
                    List<KeyValuePair<string,Folder>> loose;
                    lock (unit.loose) loose=new List<KeyValuePair<string,Folder>>(unit.loose);
                    o.Write(loose.Count);
                    foreach (var item in loose) { o.Write(Valid(item.Key)); Write(o,item.Value); }
                    o.Write(Version);
                }
                if (File.Exists(file)) File.Replace(draft,file,null); else File.Move(draft,file);
            } catch (Exception) { unit.dirty=true; }
            Interlocked.Exchange(ref unit.saved,DateTime.UtcNow.Ticks); unit.saving=clock.Elapsed.Ticks;
        }
    }
    /// Half an emoji, as a name that was cut short has it, is no valid text, and one of them would keep the whole index from being written.
    /// Another letter stands for it then, behind a sign that no name can have.
    static readonly Regex half=new Regex(@"[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]"), stand=new Regex(@"\x01([\u2800-\u2fff])");
    static string Valid(string text) {
        foreach (char c in text) if (Char.IsSurrogate(c)) return half.Replace(text,found=>"\x0001"+(char)(found.Value[0]-0xb000));
        return text;
    }
    static string Text(BinaryReader o) {
        string text=o.ReadString();
        return text.IndexOf('\x0001')<0 ? text : stand.Replace(text,found=>((char)(found.Value[1]+0xb000)).ToString());
    }
    static void Write(BinaryWriter o,Folder folder) {
        var list=folder.list;
        o.Write(Valid(folder.name)); o.Write(folder.time); o.Write(folder.done);
        o.Write((byte)((list==null ? 0 : 1)|(folder.closed ? 2 : 0)));
        if (list==null) return;
        o.Write(Valid(list.names)); o.Write(list.ends.Length); o.Write(list.subs.Length);
        for (int i=0;i<list.ends.Length;i++) { o.Write(list.times[i]); if (i>=list.subs.Length) o.Write(list.sizes[i]); }
        foreach (var sub in list.subs) Write(o,sub);
    }
    static void Load(Unit unit) {
        string file=FileOf(unit.id);
        try {
            if (!File.Exists(file)) return;
            var root=new Folder(); var loose=new List<KeyValuePair<string,Folder>>();
            using (var o=new BinaryReader(new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read,1<<20))) {
                if (o.ReadInt32()!=Version || !String.Equals(o.ReadString(),unit.id,StringComparison.OrdinalIgnoreCase)) return;
                Read(o,root);
                for (int n=o.ReadInt32();n>0;n--) { string at=Text(o); var folder=new Folder(); Read(o,folder); loose.Add(new KeyValuePair<string,Folder>(at,folder)); }
                if (o.ReadInt32()!=Version) return;
            }
            unit.root.list=root.list; unit.root.time=root.time; unit.root.done=root.done;
            foreach (var item in loose) unit.loose[item.Key]=item.Value;
            File.SetLastWriteTimeUtc(file,DateTime.UtcNow);
        } catch (Exception) { }
    }
    static void Read(BinaryReader o,Folder folder) {
        folder.name=Text(o); folder.time=o.ReadInt64(); folder.done=o.ReadInt64();
        int flags=o.ReadByte(); folder.closed=(flags&2)!=0;
        if ((flags&1)==0) return;
        string names=Text(o); int count=o.ReadInt32(), dirs=o.ReadInt32();
        if (count==0) { folder.list=Listing.Empty; return; }
        var ends=new int[count]; var sizes=new long[count]; var times=new long[count]; var subs=dirs==0 ? Listing.Empty.subs : new Folder[dirs];
        for (int i=0,at=-1;i<count;i++) { ends[i]=at=names.IndexOf('\n',at+1); times[i]=o.ReadInt64(); if (i>=dirs) sizes[i]=o.ReadInt64(); }
        for (int i=0;i<dirs;i++) Read(o,subs[i]=new Folder());
        folder.list=new Listing(names,ends,sizes,times,subs);
    }
    public static void SaveAll() { List<Unit> all; lock (units) all=new List<Unit>(units.Values); foreach (var unit in all) Save(unit); }
}

/// What to find: any of the terms, each of which needs all its words in the name.
sealed class Query {
    static readonly char[] fold=Folding();
    static char[] Folding() { var table=new char[65536]; for (int i=0;i<65536;i++) table[i]=Char.ToUpperInvariant((char)i); return table; }
    static string Fold(string text) { var chars=text.ToCharArray(); for (int i=0;i<chars.Length;i++) chars[i]=fold[chars[i]]; return new string(chars); }

    public sealed class Term { public int index; public string key; public string[] names, paths; }
    public readonly Term[] terms;
    /// For each letter a term's key can begin with, in either case, the terms to try there.
    readonly ushort[] start=new ushort[65536]; readonly List<List<Term>> tries=new List<List<Term>>{null};
    public Query(string[] texts) {
        terms=new Term[texts.Length];
        var slots=new Dictionary<char,ushort>();
        for (int i=0;i<texts.Length;i++) {
            var names=new List<string>(); var paths=new List<string>(); string key="";
            foreach (var word in Fold(Listing.Joined(texts[i])).Split(new[]{' ','\t'},StringSplitOptions.RemoveEmptyEntries)) {
                string part=word.Replace('\\','/').TrimEnd('/');
                if (part.IndexOf('/')<0) { if (part!="") names.Add(part); continue; }
                paths.Add(part); names.Add(part.Substring(part.LastIndexOf('/')+1));
            }
            foreach (var name in names) if (name.Length>key.Length) key=name;
            names.Remove(key);
            terms[i]=new Term{index=i,key=key,names=names.ToArray(),paths=paths.ToArray()};
            if (key=="") continue;
            if (!slots.ContainsKey(key[0])) { slots[key[0]]=(ushort)tries.Count; tries.Add(new List<Term>()); }
            tries[slots[key[0]]].Add(terms[i]);
        }
        for (int c=0;c<65536;c++) { ushort slot; if (slots.TryGetValue(fold[c],out slot)) start[c]=slot; }
    }
    static bool At(string text,int at,int end,string word) {
        if (at+word.Length>end) return false;
        for (int i=0;i<word.Length;i++) if (fold[text[at+i]]!=word[i]) return false;
        return true;
    }
    static bool Has(string text,int from,int end,string word) {
        for (int at=from;at+word.Length<=end;at++) if (At(text,at,end,word)) return true;
        return false;
    }

    public struct Hit { public int folder, item; public int rank, length; public long key; }
    /// The best ones of a term. Once there are enough of them, `worst` is what another has to be better than.
    public sealed class Best { public readonly List<Hit> hits=new List<Hit>(); public Hit worst; public bool full; }
    public sealed class Found { public int[] counts, seen; public int total, stamp; public Best[] best; }
    int keep; string sort; bool descending;
    int Compare(Hit a,Hit b) {
        int order=sort=="name" ? 0 : descending ? b.key.CompareTo(a.key) : a.key.CompareTo(b.key);
        if (order==0) order=a.rank-b.rank;
        if (order==0) order=a.length-b.length;
        if (order==0) order=a.folder-b.folder;
        return order!=0 ? order : a.item-b.item;
    }
    void Add(Best best,Hit hit) {
        if (best.full && Compare(hit,best.worst)>=0) return;
        best.hits.Add(hit);
        if (best.hits.Count<keep*2+64) return;
        best.hits.Sort(Compare); best.hits.RemoveRange(keep,best.hits.Count-keep);
        best.worst=best.hits[keep-1]; best.full=true;
    }

    /// Goes through a folder's names once, whatever the number of terms.
    void Scan(Found found,Tree tree,int number,int only,bool hidden) {
        var list=tree.nodes[number].list; string text=list.look; var ends=list.lookEnds; int item=0, from=0, end=ends.Length>0 ? ends[0] : 0;
        if (ends.Length==0) return;
        bool shown=hidden || Tree.Shown(text,0,end), any=false; string path=null; found.stamp++;
        for (int at=0;at<text.Length;at++) {
            if (at==end) {
                if (++item==ends.Length) break;
                from=at+1; end=ends[item]; any=false; found.stamp++; shown=hidden || Tree.Shown(text,from,end);
                continue;
            }
            int slot=start[text[at]];
            if (slot==0 || !shown) continue;
            foreach (var term in tries[slot]) {
                int n=term.index;
                if (found.seen[n]==found.stamp || !At(text,at,end,term.key)) continue;
                found.seen[n]=found.stamp;
                bool all=true;
                foreach (var word in term.names) if (!Has(text,from,end,word)) { all=false; break; }
                if (all && term.paths.Length>0) {
                    if (path==null) path=Fold(Listing.Joined(tree.PathOf(number,false).Replace('\\','/')));
                    string full=(path=="" ? "" : path+"/")+Fold(text.Substring(from,end-from));
                    foreach (var word in term.paths) if (full.IndexOf(word,StringComparison.Ordinal)<0) { all=false; break; }
                }
                if (!all) continue;
                found.counts[n]++;
                if (!any) { any=true; found.total++; }
                if (only>=0 && only!=n) continue;
                Add(found.best[n],new Hit{folder=number,item=item,rank=at==from ? 0 : 1,length=tree.nodes[number].length+end-from,
                    key=sort=="size" ? list.sizes[item] : list.times[item]});
            }
        }
    }
    Found Nothing() {
        var found=new Found{counts=new int[terms.Length],seen=new int[terms.Length],best=new Best[terms.Length]};
        for (int i=0;i<terms.Length;i++) found.best[i]=new Best();
        return found;
    }
    public Found Run(Tree tree,int only,int limit,string sort,bool descending,bool hidden,out List<Hit> best) {
        this.sort=sort; this.descending=descending;
        // Several terms share the page, so one with thousands of files does not push the others out.
        keep=only>=0 || terms.Length==1 ? limit : Math.Max(5,limit/terms.Length);
        var all=Nothing(); int next=0, count=tree.nodes.Count, chunk=64;
        Parallel.For(0,Math.Min(Environment.ProcessorCount,count/chunk+1),_=>{
            var mine=Nothing();
            for (int from;(from=Interlocked.Add(ref next,chunk)-chunk)<count;)
                for (int i=from;i<Math.Min(from+chunk,count);i++) if (tree.nodes[i].list!=null && (hidden || !tree.nodes[i].hidden)) Scan(mine,tree,i,only,hidden);
            lock (all) {
                all.total+=mine.total;
                for (int i=0;i<terms.Length;i++) { all.counts[i]+=mine.counts[i]; all.best[i].hits.AddRange(mine.best[i].hits); }
            }
        });
        best=new List<Hit>(); var taken=new HashSet<long>();
        foreach (var term in all.best) {
            term.hits.Sort(Compare); int n=0;
            foreach (var hit in term.hits) { if (n==keep) break; if (taken.Add(((long)hit.folder<<32)|(uint)hit.item)) { best.Add(hit); n++; } }
        }
        return all;
    }
}

/// The folders under a search's root in a row, shallow ones first, with their lists as they were when it was made. A walk may replace those meanwhile.
sealed class Tree {
    public struct Node { public Folder folder; public Listing list; public string name; public int parent, top, length; public bool hidden; }
    public readonly Target[] targets; public readonly List<Node> nodes; readonly int made=Folder.changes;
    /// Of all folders, and of those that are not hidden.
    public readonly int[] unread=new int[2]; public readonly long[] files=new long[2];
    public static bool Shown(string text,int from,int end) { return text[from]!='.' || String.Compare(text,Math.Max(from,end-4),".ini",0,4,StringComparison.OrdinalIgnoreCase)==0; }
    public Tree(Target[] targets,int room) {
        this.targets=targets; nodes=new List<Node>(room);
        for (int i=0;i<targets.Length;i++) Add(targets[i].folder,-1,i,targets[i].shown,targets[i].shown.Length+1,false);
        for (int i=0;i<nodes.Count;i++) {
            var node=nodes[i];
            for (int shown=node.hidden ? 0 : 1;shown>=0;shown--) if (node.list==null) unread[shown]++; else files[shown]+=node.list.ends.Length;
            if (node.list!=null) foreach (var sub in node.list.subs) if (!sub.closed) Add(sub,i,node.top,sub.name,node.length+sub.name.Length+1,node.hidden || sub.name[0]=='.');
        }
    }
    void Add(Folder folder,int parent,int top,string name,int length,bool hidden) { nodes.Add(new Node{folder=folder,list=folder.list,name=name,parent=parent,top=top,length=length,hidden=hidden}); }
    /// Below the root of the search, or where it is on this PC or a server.
    public string PathOf(int i,bool whole) {
        string path="";
        for (;nodes[i].parent>=0;i=nodes[i].parent) path="\\"+nodes[i].name+path;
        return whole ? targets[nodes[i].top].path+path : (nodes[i].name+path).TrimStart('\\');
    }
    /// The same again, unless something was read since or it is about another place.
    public Tree Now(Target[] targets) {
        bool same=made==Folder.changes && this.targets.Length==targets.Length;
        for (int i=0;same && i<targets.Length;i++) same=this.targets[i].folder==targets[i].folder;
        return same ? this : new Tree(targets,nodes.Count+64);
    }
}

static class Program {
    static readonly Stream output=Console.OpenStandardOutput();
    static readonly Dictionary<string,Walk> walks=new Dictionary<string,Walk>(StringComparer.OrdinalIgnoreCase);
    /// Of the last search, for the next letter.
    static Tree last=new Tree(new Target[0],0);
    static readonly Dictionary<string,KeyValuePair<long,List<string>>> servers=new Dictionary<string,KeyValuePair<long,List<string>>>(StringComparer.OrdinalIgnoreCase);
    const long Second=10000000;
    /// Changes still being read. A search asked after them waits, but not for a server that is away.
    static int changing;

    static void Main(string[] args) {
        Store.directory=args[0];
        ThreadPool.SetMinThreads(16,4);
        var input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false),false,65536);
        for (string line;(line=input.ReadLine())!=null;) {
            var parts=line.Split('\t');
            if (parts[1]=="changed") Interlocked.Increment(ref changing);
            ThreadPool.QueueUserWorkItem(_=>Answer(parts));
        }
        lock (walks) foreach (var walk in walks.Values) walk.Stop();
        Store.SaveAll();
    }
    static string Text(string value) { return Encoding.UTF8.GetString(Convert.FromBase64String(value)); }
    public static void Quote(StringBuilder o,string text) {
        o.Append('"');
        foreach (char c in text) {
            if (c=='"' || c=='\\') o.Append('\\').Append(c);
            // Node ends a line at U+2028 and U+2029 too, which a file name may contain.
            else if (c<32 || c==0x2028 || c==0x2029 || Char.IsSurrogate(c)) o.Append("\\u").Append(((int)c).ToString("x4"));
            else o.Append(c);
        }
        o.Append('"');
    }
    static void Answer(string[] parts) {
        var o=new StringBuilder(); o.Append("{\"id\":").Append(parts[0]);
        int plain=o.Length; Walk later=null;
        try {
            o.Append(",\"result\":");
            if (parts[1]=="find") Find(o,parts,ref later);
            else if (parts[1]=="list") Disk.List(o,Text(parts[2]).TrimEnd('\\'));
            else if (parts[1]=="total") Disk.Total(o,Text(parts[2]).TrimEnd('\\'),int.Parse(parts[3]));
            else if (parts[1]=="shares") {
                o.Append('['); foreach (var name in Shares(Text(parts[2]),0)) { if (o[o.Length-1]!='[') o.Append(','); Quote(o,name); } o.Append(']');
            } else { try { for (int i=2;i<parts.Length;i++) Store.Changed(Text(parts[i])); } finally { Interlocked.Decrement(ref changing); } o.Append("true"); }
        } catch (Exception error) {
            o.Length=plain; o.Append(",\"error\":"); Quote(o,error is Failure ? error.Message : "failed: "+error.GetType().Name+" "+error.Message);
        }
        var bytes=new UTF8Encoding(false).GetBytes(o.Append("}\n").ToString());
        lock (output) { output.Write(bytes,0,bytes.Length); output.Flush(); }
        if (later!=null) later.Begin();
    }
    static List<string> Shares(string server,int seconds) {
        KeyValuePair<long,List<string>> kept;
        lock (servers) if (servers.TryGetValue(server,out kept) && DateTime.UtcNow.Ticks-kept.Key<seconds*Second) return kept.Value;
        var names=Disk.Shares(server);
        lock (servers) servers[server]=new KeyValuePair<long,List<string>>(DateTime.UtcNow.Ticks,names);
        return names;
    }
    static void Find(StringBuilder o,string[] parts,ref Walk later) {
        SpinWait.SpinUntil(()=>Volatile.Read(ref changing)<=0,1000);
        string root=Text(parts[2]).TrimEnd('\\'), sort=parts[6]; var query=new Query(Text(parts[3]).Split('\n'));
        int only=int.Parse(parts[4]), limit=int.Parse(parts[5]);
        bool descending=parts[7]=="1", hidden=parts[8]=="1", stop=parts[9]=="stop", again=parts[9]=="again";
        Target[] targets;
        if (root.StartsWith(@"\\") && root.IndexOf('\\',2)<0) {
            var names=Shares(root,600); targets=new Target[names.Count];
            Parallel.For(0,names.Count,i=>{ targets[i]=Store.Find(root+"\\"+names[i],true); targets[i].shown=names[i]; });
        } else targets=new[]{Store.Find(root,true)};
        Walk walk, next=null; Tree tree;
        lock (walks) {
            walks.TryGetValue(root,out walk);
            if (stop) { if (walk!=null) walk.Stop(); }
            else if (walk==null || !walk.Running) {
                bool stale=again; var changed=new List<Job>();
                foreach (var target in targets) {
                    var watch=target.unit.watch; long born=watch==null || watch.Since==0 ? -1 : Disk.Born(target.path);
                    if (born>=0) {
                        // Before it was watched anything may have changed. After that another folder can have taken its name, or none has it now.
                        if (target.done<watch.Since) stale=true; else if (born!=target.folder.born) target.folder.list=null;
                        target.folder.born=born;
                        if (!again) changed.AddRange(watch.Take(target.unit,target.path));
                        continue;
                    }
                    // A share is asked again after ten minutes, a disk that comes and goes after seconds, both after what the look itself took.
                    long took=walk==null ? 0 : walk.clock.Elapsed.Ticks, life=target.unit.remote ? 600*Second : Math.Max(3*Second,Math.Min(60*Second,took*4));
                    if (DateTime.UtcNow.Ticks-target.done>took+life) stale=true;
                }
                // A few are read sooner than a walk begins.
                if (!stale && changed.Count<=16) { foreach (var job in changed) Disk.Renew(job); changed.Clear(); }
                tree=last=last.Now(targets);
                if (tree.unread[0]>0 || stale || changed.Count>0) {
                    // The user has gone elsewhere. That place keeps what it has and goes on when asked again.
                    foreach (var other in walks.Values) if (other.Running && Stopwatch.GetTimestamp()-other.asked>5*Stopwatch.Frequency) other.Stop();
                    walks[root]=walk=next=new Walk(tree,stale,changed);
                }
                // What was missing has come, and a look from above has read it.
                else if (walk!=null && walk.problem=="missing" && Disk.Born(targets[0].path)!=0) { walks.Remove(root); walk=null; }
            }
            if (!stop && walk!=null) walk.asked=Stopwatch.GetTimestamp();
            tree=last=last.Now(targets);
        }
        // Where all has been seen before, what is known answers first. Another look at it comes after that.
        bool known=walk!=null && walk.refreshing && !again && tree.unread[0]==0;
        if (known) later=next; else if (next!=null) next.Begin();
        if (walk!=null && walk.Running && !known) walk.finished.WaitOne(int.Parse(parts[10]));
        bool running=walk!=null && walk.Running; int part=hidden ? 0 : 1;
        lock (walks) tree=last=last.Now(targets);
        if (walk!=null && !running && walk.problem!="" && tree.files[part]==0) throw new Failure(walk.problem);
        List<Query.Hit> best;
        var found=query.Run(tree,only,limit,sort,descending,hidden,out best);
        o.Append("{\"matches\":[");
        for (int i=0;i<best.Count;i++) {
            var hit=best[i]; var list=tree.nodes[hit.folder].list;
            if (i>0) o.Append(',');
            o.Append("{\"name\":"); Quote(o,list.Name(hit.item));
            o.Append(",\"directory\":"); Quote(o,tree.PathOf(hit.folder,false).Replace('\\','/'));
            o.Append(",\"kind\":").Append(hit.item<list.subs.Length ? "\"directory\"" : "\"file\"");
            o.Append(",\"size\":").Append(list.sizes[hit.item]);
            o.Append(",\"modifiedAt\":").Append(list.times[hit.item]==0 ? 0 : Disk.Milliseconds(list.times[hit.item])).Append('}');
        }
        o.Append("],\"counts\":[").Append(String.Join(",",found.counts)).Append("],\"total\":").Append(found.total);
        o.Append(",\"files\":").Append(tree.files[part]).Append(",\"looked\":").Append(running ? walk.looked : 0);
        o.Append(",\"left\":").Append(running ? walk.Left : tree.unread[part]).Append(",\"refreshing\":").Append(running && walk.refreshing && walk.Left>0 && tree.unread[part]==0 ? "true" : "false");
        o.Append(",\"done\":").Append(running ? "false" : "true").Append(",\"offline\":").Append(walk!=null && walk.problem=="offline" ? "true" : "false").Append('}');
    }
}
