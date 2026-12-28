// Windows x64. Resolve DXGI adapters by LUID, not by WMI enumeration order.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using P = System.IntPtr;
using M = System.Runtime.InteropServices.Marshal;

class Monitor {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Desc {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Name;
        public uint Vendor, Device, Subsystem, Revision;
        public ulong Dedicated, System, Shared;
        public uint Low, High;
        public string Key { get { return String.Format("luid_0x{0:x8}_0x{1:x8}_phys_0", High, Low); } }
    }
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory(ref Guid id, out P factory);
    delegate int EnumAdapters(P factory, int index, out P adapter);
    delegate int GetDesc(P adapter, out Desc desc);
    static T Method<T>(P obj, int slot) where T:class {
        return M.GetDelegateForFunctionPointer(M.ReadIntPtr(M.ReadIntPtr(obj), slot*8),typeof(T)) as T;
    }
    static IEnumerable<Desc> Adapters() {
        var id = new Guid("7b7166ec-21c7-44ae-b21a-c9ae321ae369");
        P f, a;
        if (CreateDXGIFactory(ref id,out f)!=0) yield break;
        try {
            var next = Method<EnumAdapters>(f,7);
            for(int i=0; next(f,i,out a)==0; i++) {
                Desc d;
                try {
                    if (Method<GetDesc>(a,8)(a,out d)==0 && d.Vendor!=0x1414) yield return d;
                } finally { M.Release(a); }
            }
        } finally { M.Release(f); }
    }

    [DllImport("pdh.dll")] static extern uint PdhOpenQueryW(P source,P data,out P query);
    [DllImport("pdh.dll",CharSet=CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(P q,string path,P data,out P c);
    [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(P q);
    [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(P c,uint format,ref uint size,out int count,P items);
    static P Counter(P query,string path) {
        P c;
        return PdhAddEnglishCounterW(query,path,P.Zero,out c)==0 ? c : P.Zero;
    }
    // PDH_FMT_COUNTERVALUE_ITEM_W is 24 bytes on 64-bit Windows.
    static List<KeyValuePair<string,double>> Rows(P c,uint format) {
        var rows = new List<KeyValuePair<string,double>>();
        uint size=0;
        int count;
        if (c==P.Zero || PdhGetFormattedCounterArrayW(c,format,ref size,out count,P.Zero)!=0x800007d2 || size>16777216) return rows;
        P buf=M.AllocHGlobal((int)size);
        try {
            if(PdhGetFormattedCounterArrayW(c,format,ref size,out count,buf)==0)
                for(int i=0; i<count; i++) {
                    P row=buf+i*24;
                    if(M.ReadInt32(row,8)>1) continue;
                    var v=BitConverter.Int64BitsToDouble(M.ReadInt64(row,16));
                    if(v>=0 && !Double.IsInfinity(v)) rows.Add(new KeyValuePair<string,double>(M.PtrToStringUni(M.ReadIntPtr(row)),v));
                }
        } finally { M.FreeHGlobal(buf); }
        return rows;
    }
    static Dictionary<string,double> Values(P c) {
        var values = new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase);
        foreach(var row in Rows(c,512)) values[row.Key]=row.Value;
        return values;
    }
    /** The programs that take the most of `whole`, all that run under one name together. The format lets one have more than a single core. */
    static void Most(string kind,P c,int count,int whole) {
        var none=new[] {"_Total","Idle","Memory Compression"};
        foreach(var most in Rows(c,512|0x8000).Where(x=>!none.Contains(x.Key)).GroupBy(x=>x.Key)
            .Select(g=>new { name=g.Key, value=g.Sum(x=>x.Value)/whole }).OrderByDescending(x=>x.value).Take(count))
            Console.WriteLine("{0}|{1}|{2}",kind,most.name,Math.Round(most.value));
    }

    static double? Usage(Dictionary<string,double> values, string key) {
        double v;
        return values.TryGetValue(key,out v) ? (double?)v : null;
    }
    static readonly Regex virtualNic = new Regex("loopback|isatap|teredo|6to4|tailscale|wireguard|vethernet|hyper-v|virtual|miniport|vpn|tap-|zerotier|vmware",RegexOptions.IgnoreCase);
    static double? Rate(P c) {
        var rates=Values(c).Where(x=>!virtualNic.IsMatch(x.Key)).Select(x=>x.Value);
        return rates.Any() ? (double?)Math.Round(rates.Sum()) : null;
    }
    static void Main() {
        System.Threading.Thread.CurrentThread.CurrentCulture=System.Globalization.CultureInfo.InvariantCulture;
        Console.OutputEncoding=new UTF8Encoding(false);
        P query, programs=P.Zero, cpu=P.Zero, memory=P.Zero;
        PdhOpenQueryW(P.Zero,P.Zero,out query);
        var eng=Counter(query,@"\GPU Engine(*)\Utilization Percentage");
        var dedicated=Counter(query,@"\GPU Adapter Memory(*)\Dedicated Usage");
        var shared=Counter(query,@"\GPU Adapter Memory(*)\Shared Usage");
        var rx=Counter(query,@"\Network Interface(*)\Bytes Received/sec");
        var tx=Counter(query,@"\Network Interface(*)\Bytes Sent/sec");
        var adapters = new Desc[0];
        int tick=0;
        bool before=false;
        string asked;
        while((asked=Console.ReadLine())!=null) {
            if(tick++%15==0) {
                try { adapters=Adapters().ToArray(); } catch(COMException) {}
                Console.WriteLine("D");
                foreach(var d in DriveInfo.GetDrives()) try {
                    if(d.DriveType==DriveType.Fixed && d.IsReady)
                        Console.WriteLine("D|{0}|{1}|{2}",d.Name,d.TotalSize,d.TotalFreeSpace);
                } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
            PdhCollectQueryData(query);
            var engines=Values(eng);
            var vram=Values(dedicated);
            var ram=Values(shared);
            foreach(var a in adapters) {
                // Sum processes sharing a physical engine, then take the busiest engine.
                var loads=engines.Where(x=>x.Key.IndexOf(a.Key+"_eng_",StringComparison.OrdinalIgnoreCase)>=0)
                    .GroupBy(x=>x.Key.Substring(x.Key.IndexOf("_eng_",StringComparison.OrdinalIgnoreCase)).ToLowerInvariant())
                    .Select(g=>new { name=g.Key, value=Math.Min(100,Math.Round(g.Sum(x=>x.Value),1)) }).ToArray();
                Func<string,double?> peak = kind=>loads.Where(g=>g.name.Contains(kind)).Max(g=>(double?)g.value);
                Console.WriteLine("G|{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}|{8}",a.Name,a.Low,peak(""),
                    Usage(vram,a.Key),a.Dedicated,Usage(ram,a.Key),a.Shared,peak("encode"),peak("decode"));
            }
            // Only while somebody looks at them: half a second at first, then some milliseconds each time.
            bool look=asked=="p";
            if(look) {
                if(programs==P.Zero) {
                    PdhOpenQueryW(P.Zero,P.Zero,out programs);
                    cpu=Counter(programs,@"\Process(*)\% Processor Time");
                    memory=Counter(programs,@"\Process(*)\Working Set - Private");
                }
                PdhCollectQueryData(programs);
                // The first one tells of all the time since somebody looked last.
                if(before) { Most("C",cpu,2,Environment.ProcessorCount); Most("R",memory,1,1); }
            }
            before=look;
            Console.WriteLine("N|{0}|{1}",Rate(rx),Rate(tx));
            Console.Out.Flush();
        }
    }
}
