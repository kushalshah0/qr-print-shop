using System.ComponentModel;
using System.Runtime.InteropServices;

namespace QrPrint.Agent.Windows;

/// <summary>The parts of winspool.drv the agent uses: printers, their status and their queues.</summary>
internal static class Winspool
{
    public const uint PRINTER_ENUM_LOCAL = 0x2, PRINTER_ENUM_CONNECTIONS = 0x4;
    public const uint PRINTER_ATTRIBUTE_WORK_OFFLINE = 0x400;
    public const uint JOB_CONTROL_DELETE = 5;
    public const ushort DC_PAPERS = 2, DC_DUPLEX = 7, DC_COLORDEVICE = 32;
    private const int ERROR_INSUFFICIENT_BUFFER = 122;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct PRINTER_INFO_2
    {
        public string? pServerName, pPrinterName, pShareName, pPortName, pDriverName, pComment, pLocation;
        public IntPtr pDevMode;
        public string? pSepFile, pPrintProcessor, pDatatype, pParameters;
        public IntPtr pSecurityDescriptor;
        public uint Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, cJobs, AveragePPM;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SYSTEMTIME
    {
        public ushort Year, Month, DayOfWeek, Day, Hour, Minute, Second, Milliseconds;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct JOB_INFO_1
    {
        public uint JobId;
        public string? pPrinterName, pMachineName, pUserName, pDocument, pDatatype, pStatus;
        public uint Status, Priority, Position, TotalPages, PagesPrinted;
        public SYSTEMTIME Submitted;
    }

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumPrinters(uint flags, string? name, uint level, IntPtr buffer, uint size, out uint needed, out uint returned);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr handle);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetPrinter(IntPtr handle, uint level, IntPtr buffer, uint size, out uint needed);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumJobs(IntPtr handle, uint firstJob, uint count, uint level, IntPtr buffer, uint size, out uint needed, out uint returned);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetJob(IntPtr handle, uint jobId, uint level, IntPtr job, uint command);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetDefaultPrinter(char[]? buffer, ref int size);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int DeviceCapabilities(string device, string? port, ushort capability, IntPtr output, IntPtr devMode);

    public static List<PRINTER_INFO_2> Printers()
    {
        const uint flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        EnumPrinters(flags, null, 2, IntPtr.Zero, 0, out var needed, out _);
        if (needed == 0) return [];
        var buffer = Marshal.AllocHGlobal((int)needed);
        try
        {
            if (!EnumPrinters(flags, null, 2, buffer, needed, out _, out var count)) throw new Win32Exception();
            return Read<PRINTER_INFO_2>(buffer, count);
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    public static string? DefaultPrinter()
    {
        var size = 0;
        GetDefaultPrinter(null, ref size);
        if (size == 0) return null;
        var buffer = new char[size];
        return GetDefaultPrinter(buffer, ref size) ? new string(buffer, 0, Math.Max(0, size - 1)) : null;
    }

    /// <summary>1 = yes, 0 = no, -1 = the driver didn't say.</summary>
    public static int Capability(string printer, string? port, ushort capability) => DeviceCapabilities(printer, port, capability, IntPtr.Zero, IntPtr.Zero);

    /// <summary>The DMPAPER_* ids the driver lists (DC_PAPERS), or null if it doesn't say.</summary>
    public static ushort[]? Papers(string printer, string? port)
    {
        var count = DeviceCapabilities(printer, port, DC_PAPERS, IntPtr.Zero, IntPtr.Zero);
        if (count <= 0) return null;
        var buffer = Marshal.AllocHGlobal(count * sizeof(ushort));
        try
        {
            var got = DeviceCapabilities(printer, port, DC_PAPERS, buffer, IntPtr.Zero);
            if (got <= 0) return null;
            var shorts = new short[Math.Min(got, count)];
            Marshal.Copy(buffer, shorts, 0, shorts.Length);
            return shorts.Select(v => (ushort)v).ToArray();
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    public static PRINTER_INFO_2 Printer(string name) => WithPrinter(name, h =>
    {
        GetPrinter(h, 2, IntPtr.Zero, 0, out var needed);
        if (needed == 0) throw new Win32Exception();
        var buffer = Marshal.AllocHGlobal((int)needed);
        try
        {
            if (!GetPrinter(h, 2, buffer, needed, out _)) throw new Win32Exception();
            return Marshal.PtrToStructure<PRINTER_INFO_2>(buffer);
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    });

    public static List<JOB_INFO_1> Jobs(string printer) => WithPrinter(printer, h =>
    {
        // The queue can change between the two calls; grow the buffer and ask again.
        for (var attempt = 0; attempt < 5; attempt++)
        {
            EnumJobs(h, 0, 999, 1, IntPtr.Zero, 0, out var needed, out _);
            if (needed == 0) return [];
            var buffer = Marshal.AllocHGlobal((int)needed);
            try
            {
                if (EnumJobs(h, 0, 999, 1, buffer, needed, out _, out var count)) return Read<JOB_INFO_1>(buffer, count);
                if (Marshal.GetLastWin32Error() != ERROR_INSUFFICIENT_BUFFER) throw new Win32Exception();
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        throw new Win32Exception(ERROR_INSUFFICIENT_BUFFER);
    });

    public static void DeleteJob(string printer, uint jobId) => WithPrinter(printer, h =>
    {
        if (!SetJob(h, jobId, 0, IntPtr.Zero, JOB_CONTROL_DELETE)) throw new Win32Exception();
        return true;
    });

    private static T WithPrinter<T>(string name, Func<IntPtr, T> use)
    {
        if (!OpenPrinter(name, out var h, IntPtr.Zero)) throw new Win32Exception();
        try
        {
            return use(h);
        }
        finally
        {
            ClosePrinter(h);
        }
    }

    private static List<T> Read<T>(IntPtr buffer, uint count) where T : struct
    {
        var size = Marshal.SizeOf<T>();
        var list = new List<T>((int)count);
        for (var i = 0; i < count; i++) list.Add(Marshal.PtrToStructure<T>(buffer + i * size));
        return list;
    }
}
