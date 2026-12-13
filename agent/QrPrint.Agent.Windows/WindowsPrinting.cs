using System.Diagnostics;
using System.Security.Cryptography;
using QrPrint.Agent.Printing;

namespace QrPrint.Agent.Windows;

/// <summary>The printers Windows has installed, USB or network.</summary>
public sealed class WindowsPrinters
{
    /// <summary>Printers that never put ink on paper. Print to PDF stays: it's handy for a test print.</summary>
    private static readonly string[] Hidden = ["Fax", "XPS Document Writer", "OneNote"];
    private static readonly TimeSpan CapabilitiesFor = TimeSpan.FromMinutes(10);

    // Asking a driver about duplex and colour can take a while for network printers; the
    // heartbeat lists printers every 30 s, so answers are kept for 10 minutes.
    private readonly Dictionary<string, (bool Duplex, bool Color, IReadOnlyList<string>? Papers, DateTime At)> _capabilities = new();

    /// <summary>The paper sizes the server knows, by their Windows DMPAPER_* id.</summary>
    private static readonly Dictionary<ushort, string> PaperNames = new() { [9] = "A4", [8] = "A3", [5] = "Legal" };

    internal static IReadOnlyList<string>? PaperSizes(ushort[]? ids) =>
        ids is null ? null : ids.Where(PaperNames.ContainsKey).Select(id => PaperNames[id]).Distinct().ToList();

    public IReadOnlyList<PrinterInfo> List()
    {
        var defaultName = Winspool.DefaultPrinter();
        var list = new List<PrinterInfo>();
        foreach (var p in Winspool.Printers())
        {
            var name = p.pPrinterName;
            if (string.IsNullOrEmpty(name) || Hidden.Any(h => name.Contains(h, StringComparison.OrdinalIgnoreCase) || (p.pDriverName ?? "").Contains(h, StringComparison.OrdinalIgnoreCase))) continue;
            var (duplex, color, papers) = Capabilities(name, p.pPortName);
            list.Add(new PrinterInfo(name, IsDefault: name == defaultName, SupportsDuplex: duplex, SupportsColor: color, PaperSizes: papers));
        }
        return list.OrderByDescending(p => p.IsDefault).ThenBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private (bool Duplex, bool Color, IReadOnlyList<string>? Papers) Capabilities(string name, string? port)
    {
        lock (_capabilities)
        {
            if (_capabilities.TryGetValue(name, out var c) && DateTime.UtcNow - c.At < CapabilitiesFor) return (c.Duplex, c.Color, c.Papers);
        }
        var duplex = Winspool.Capability(name, port, Winspool.DC_DUPLEX) == 1;
        var color = Winspool.Capability(name, port, Winspool.DC_COLORDEVICE) == 1;
        var papers = PaperSizes(Winspool.Papers(name, port));
        lock (_capabilities) _capabilities[name] = (duplex, color, papers, DateTime.UtcNow);
        return (duplex, color, papers);
    }
}

/// <summary>Windows print queues through winspool.</summary>
public sealed class WindowsSpooler : ISpooler
{
    public IReadOnlyList<SpoolJob> Jobs(string printer) =>
        Winspool.Jobs(printer).Select(j => new SpoolJob((int)j.JobId, j.pDocument ?? "", j.Status)).ToList();

    public uint PrinterStatus(string printer)
    {
        var p = Winspool.Printer(printer);
        // "Use printer offline" ticked in Windows: jobs wait in the queue for ever.
        return (p.Attributes & Winspool.PRINTER_ATTRIBUTE_WORK_OFFLINE) != 0 ? p.Status | Printing.PrinterStatus.Offline : p.Status;
    }

    public void Cancel(string printer, int jobId) => Winspool.DeleteJob(printer, (uint)jobId);
}

/// <summary>Runs SumatraPDF without a window. Cancelling kills it.</summary>
public sealed class WindowsProcess : IPrintProcess
{
    public async Task<int> RunAsync(string exe, IReadOnlyList<string> args, CancellationToken ct)
    {
        var start = new ProcessStartInfo(exe) { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in args) start.ArgumentList.Add(a);
        using var process = Process.Start(start) ?? throw new PrintFailedException("SumatraPDF did not start.");
        try
        {
            await process.WaitForExitAsync(ct);
            return process.ExitCode;
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { /* already gone */ }
            throw;
        }
    }
}

/// <summary>DPAPI for the current Windows user: only this user on this PC can read the token and saved copies.</summary>
public sealed class DpapiProtector : IDataProtector
{
    private static readonly byte[] Entropy = "QrPrint.Agent.v1"u8.ToArray();
    public byte[] Protect(byte[] data) => ProtectedData.Protect(data, Entropy, DataProtectionScope.CurrentUser);
    public byte[] Unprotect(byte[] data) => ProtectedData.Unprotect(data, Entropy, DataProtectionScope.CurrentUser);
}

/// <summary>Wires the Windows pieces into the Core.</summary>
public static class WindowsAgent
{
    /// <summary>SumatraPDF ships next to the agent's own exe.</summary>
    public static string SumatraPath => Path.Combine(AppContext.BaseDirectory, "SumatraPDF.exe");

    /// <summary>%LOCALAPPDATA%\QrPrint\Agent: config, outbox, saved copies, logs.</summary>
    public static string DataDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QrPrint", "Agent");

    public static AgentStore Store() => new(DataDir, new DpapiProtector());

    public static SumatraPrinter Printer(Action<string>? log = null, string? sumatraPath = null, SumatraPrinter.Options? options = null)
    {
        var printers = new WindowsPrinters();
        return new SumatraPrinter(sumatraPath ?? SumatraPath, printers.List, new WindowsSpooler(), new WindowsProcess(), options, log: log);
    }
}
