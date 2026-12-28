using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Threading;
using Windows.Foundation;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Windows.Data.Pdf;
using Windows.Storage.Streams;

[assembly:DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
// Lets .NET take paths that begin with \\?\, which may be longer than 260 letters. As in files.cs.
[assembly:TargetFramework(".NETFramework,Version=v4.6.2")]

// Decode only the first frame, using the Windows Imaging Component's scaled decode.
class Thumbnails {
    [ThreadStatic] static int edge;
    static string Read(string path) {
        if (String.IsNullOrEmpty(path)) return "";
        switch (Path.GetExtension(path).ToLowerInvariant()) {
            case ".pdf": return Pdf(path);
            case ".xls": case ".doc": case ".dot": case ".ppt": case ".pps": case ".pot": case ".rtf": case ".ods": case ".odt": case ".odp": return "";
            case ".docx": case ".docm": case ".dotx": case ".dotm": case ".xlsx": case ".xlsm": case ".xlsb":
            case ".pptx": case ".pptm": case ".ppsx": case ".ppsm": case ".potx": case ".potm":
                // Only the embedded cover. Never start Office or run a macro.
                using (var zip = new ZipArchive(Open(path), ZipArchiveMode.Read)) {
                    var cover = zip.GetEntry("docProps/thumbnail.jpeg") ?? zip.GetEntry("docProps/thumbnail.png");
                    if (cover==null || cover.Length>4*1024*1024) return "";
                    using (var data = new MemoryStream()) {
                        using (var stream=cover.Open()) stream.CopyTo(data);
                        data.Position=0;
                        return Image(data);
                    }
                }
            case ".jpg": case ".jpeg": case ".jfif": case ".png": case ".bmp": case ".tiff":
            case ".tif": case ".gif": case ".webp": case ".heif": case ".heic": case ".avif":
                try {
                    using (var input = Open(path)) return Image(input);
                } catch (Exception) { break; }
        }
        return Shell(path);
    }

    /// Others can still change, move and delete the file.
    static FileStream Open(string path) {
        return new FileStream(path.StartsWith(@"\\") ? @"\\?\UNC\"+path.Substring(2) : @"\\?\"+path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
    }

    static void Wait(IAsyncInfo op) {
        while (op.Status==AsyncStatus.Started) Thread.Sleep(5);
        if (op.Status!=AsyncStatus.Completed) throw new IOException();
    }
    static T Result<T>(IAsyncOperation<T> op) { Wait(op); return op.GetResults(); }
    /// The declaration of this method names a type that only the Windows SDK has, so it is called by name.
    static readonly System.Reflection.MethodInfo forWindows=typeof(WindowsRuntimeStreamExtensions).GetMethod("AsRandomAccessStream",new[]{typeof(Stream)});
    static string Pdf(string path) {
        using (var file=Open(path)) return Pdf((IRandomAccessStream)forWindows.Invoke(null,new object[]{file}));
    }
    static string Pdf(IRandomAccessStream file) {
        var doc=Result(PdfDocument.LoadFromStreamAsync(file));
        if (doc.IsPasswordProtected) return "";
        using (var page=doc.GetPage(0))
        using (var output=new InMemoryRandomAccessStream()) {
            var size=page.Size;
            var ratio=edge/Math.Max(size.Width,size.Height);
            var options=new PdfPageRenderOptions {
                DestinationWidth=(uint)Math.Max(1,size.Width*ratio),
                DestinationHeight=(uint)Math.Max(1,size.Height*ratio)
            };
            Wait(page.RenderToStreamAsync(output,options));
            output.Seek(0);
            using (var reader=new DataReader(output)) {
                var bytes=new byte[Result(reader.LoadAsync((uint)output.Size))];
                reader.ReadBytes(bytes);
                using (var data=new MemoryStream(bytes)) return Image(data);
            }
        }
    }

    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IImageFactory {
        void GetImage(Size size, uint flags, out IntPtr bitmap);
    }
    [StructLayout(LayoutKind.Sequential)] struct Size { public int X, Y; }
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid id, [MarshalAs(UnmanagedType.Interface)] out IImageFactory factory);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    static string Shell(string path) {
        IImageFactory factory;
        var id=typeof(IImageFactory).GUID;
        SHCreateItemFromParsingName(path,IntPtr.Zero,ref id,out factory);
        IntPtr bitmap=IntPtr.Zero;
        try {
            factory.GetImage(new Size{X=edge,Y=edge},8,out bitmap); // SIIGBF_THUMBNAILONLY
            return Jpeg(Imaging.CreateBitmapSourceFromHBitmap(bitmap,IntPtr.Zero,System.Windows.Int32Rect.Empty,BitmapSizeOptions.FromEmptyOptions()));
        } finally {
            if (bitmap!=IntPtr.Zero) DeleteObject(bitmap);
            Marshal.ReleaseComObject(factory);
        }
    }

    static string Image(Stream input) {
            if (input.Length > 128L*1024*1024) return "";
            var frame = BitmapFrame.Create(input, BitmapCreateOptions.DelayCreation, BitmapCacheOption.None);
            int w = frame.PixelWidth, h = frame.PixelHeight, orientation = 1;
            // An A0 drawing scanned at 400 dpi and the largest phone photos still fit. They are read strip by strip.
            if (w<1 || h<1 || (long)w*h>250000000) return "";
            try {
                var meta = frame.Metadata as BitmapMetadata;
                if (meta != null) orientation = Convert.ToInt32(meta.GetQuery(frame.Decoder is TiffBitmapDecoder ? "/ifd/{ushort=274}" : "/app1/ifd/{ushort=274}"));
            } catch (Exception) {}
            var image = Enclosed(frame);
            if (image==null) {
                input.Position = 0;
                var whole = new BitmapImage();
                whole.BeginInit();
                whole.CacheOption = BitmapCacheOption.OnLoad;
                whole.StreamSource = input;
                if (w>=h) whole.DecodePixelWidth = Math.Min(w,edge);
                else whole.DecodePixelHeight = Math.Min(h,edge);
                whole.EndInit();
                image = whole;
            }
            var transform = new TransformGroup();
            if (orientation==2 || orientation==4 || orientation==5 || orientation==7) transform.Children.Add(new ScaleTransform(-1,1));
            int turn = orientation==3 || orientation==4 ? 180 : orientation==6 || orientation==7 ? 90 : orientation==5 || orientation==8 ? 270 : 0;
            if (turn>0) transform.Children.Add(new RotateTransform(turn));
            BitmapSource source = image;
            if (transform.Children.Count>0) source = new TransformedBitmap(image,transform);
            return Jpeg(source);
    }

    /// The small picture that cameras and phones put into a photo, where it is large enough. Some have black bars, and are not of the photo's shape.
    static BitmapSource Enclosed(BitmapFrame frame) {
            BitmapSource small;
            try { small = frame.Thumbnail; } catch (Exception) { return null; }
            if (small==null || Math.Max(small.PixelWidth,small.PixelHeight)<edge) return null;
            if (Math.Abs((double)small.PixelWidth*frame.PixelHeight/small.PixelHeight/frame.PixelWidth-1)>0.02) return null;
            double scale = (double)edge/Math.Max(small.PixelWidth,small.PixelHeight);
            return new TransformedBitmap(small,new ScaleTransform(scale,scale));
    }

    /// JPEG knows no transparency and would show it black, with the black lines of a drawing gone. It becomes white like paper.
    static BitmapSource OnWhite(BitmapSource source) {
            if (source.Format==PixelFormats.Bgr24 || source.Format==PixelFormats.Bgr32 || source.Format==PixelFormats.Gray8) return source;
            var clear = new FormatConvertedBitmap(source,PixelFormats.Pbgra32,null,0);
            int stride = clear.PixelWidth*4;
            var dots = new byte[stride*clear.PixelHeight];
            clear.CopyPixels(dots,stride,0);
            bool seen = false;
            for (int i=0;i<dots.Length;i+=4) {
                int rest = 255-dots[i+3];
                if (rest<255) seen = true;
                if (rest==0) continue;
                for (int part=i;part<i+3;part++) dots[part] = (byte)Math.Min(255,dots[part]+rest);
            }
            // Some previews of the shell leave the transparency out, which reads as all of it.
            return seen ? BitmapSource.Create(clear.PixelWidth,clear.PixelHeight,96,96,PixelFormats.Bgr32,null,dots,stride) : source;
    }

    static string Jpeg(BitmapSource source) {
            var encoder = new JpegBitmapEncoder {QualityLevel=78};
            encoder.Frames.Add(BitmapFrame.Create(OnWhite(source)));
            using (var output = new MemoryStream()) {
                encoder.Save(output);
                return Convert.ToBase64String(output.ToArray());
            }
    }

    struct Job { public string id, path; public int item, edge; }
    static readonly BlockingCollection<Job> jobs=new BlockingCollection<Job>();
    static readonly object output=new object();
    static int left;

    static void Work() {
        foreach (var job in jobs.GetConsumingEnumerable()) {
            string picture=null;
            edge=job.edge;
            try { picture=Read(System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(job.path))); }
            catch (Exception) {}
            lock (output) Console.Out.Write(job.id+"\t"+job.item+"\t"+picture+"\n");
            picture=null;
            // Pictures live outside the managed heap, which alone would not ask for a collection.
            if (Interlocked.Decrement(ref left)==0) GC.Collect();
        }
    }

    /// A line on stdin is an id, the longest edge and base64 paths. Each picture answers as soon as it is
    /// ready: id, its place in the request and the picture, empty when there is none. The end of stdin ends it.
    static void Main() {
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new System.Text.UTF8Encoding(false),65536){AutoFlush=true});
        for (int i=0;i<Math.Min(8,Environment.ProcessorCount);i++) {
            var thread=new Thread(Work){IsBackground=true};
            // The shell's thumbnail providers expect a single-threaded apartment.
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }
        string line;
        while ((line=Console.In.ReadLine())!=null) {
            var parts=line.Split('\t');
            if (parts.Length<3) continue;
            Interlocked.Add(ref left,parts.Length-2);
            for (int i=2;i<parts.Length;i++) jobs.Add(new Job{id=parts[0],edge=int.Parse(parts[1]),item=i-2,path=parts[i]});
        }
    }
}
