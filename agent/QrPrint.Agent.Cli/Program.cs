using System.Reflection;
using System.Runtime.InteropServices;
using QrPrint.Agent;

// The agent's Core without Windows: pretend printers, everything else real.
//   pair <6-digit code> [--origin https://print.kushal.eu.cc] [--name "Counter PC"]
//   run [--print-ms 1500] [--fail 1]       --fail: the next N jobs jam
//   status | unpair
// Data folder: $QRPRINT_DATA, else ~/.config/qrprint-agent.

var version = "cli-" + (Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0");
var dataDir = Environment.GetEnvironmentVariable("QRPRINT_DATA") is { Length: > 0 } d
    ? d
    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "qrprint-agent");
var store = new AgentStore(dataDir, NoProtection.Instance);
using var http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan }; // each call sets its own timeout

string? Option(string name) => args.SkipWhile(a => a != name).Skip(1).FirstOrDefault();
void Log(string m) => Console.WriteLine($"{DateTime.Now:HH:mm:ss} {m}");

switch (args.FirstOrDefault())
{
    case "pair":
    {
        var code = args.ElementAtOrDefault(1) ?? throw new ArgumentException("Usage: pair <6-digit code>");
        var origin = new Uri(Option("--origin") ?? Environment.GetEnvironmentVariable("QRPRINT_ORIGIN") ?? "https://print.kushal.eu.cc");
        try
        {
            var config = await store.PairAsync(http, origin, code, Option("--name") ?? "Counter PC (.NET Cli)", version);
            Log($"Paired with {config.ShopName} as \"{config.DeviceName}\". Now: run");
        }
        catch (ApiException e)
        {
            Log($"Not paired: {e.Message}");
            return 1;
        }
        return 0;
    }
    case "status":
    {
        var config = store.Load();
        Console.WriteLine(config is null ? "Not paired." : $"Paired with {config.ShopName} ({config.Origin}) as \"{config.DeviceName}\", agent {config.AgentId}");
        return 0;
    }
    case "unpair":
        store.Forget();
        Console.WriteLine("Forgot the pairing on this machine. Remove the PC on the dashboard too.");
        return 0;
    case "run":
    {
        var config = store.Load();
        if (config is null)
        {
            Console.WriteLine("Not paired. Click \"Add PC\" on the dashboard, then: pair <code>");
            return 1;
        }
        var printers = new PretendPrinters(int.TryParse(Option("--print-ms"), out var ms) ? ms : 1500, Log)
        {
            FailNext = int.TryParse(Option("--fail"), out var f) ? f : 0,
        };
        using var stop = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
        using var term = PosixSignalRegistration.Create(PosixSignal.SIGTERM, c => { c.Cancel = true; stop.Cancel(); });

        await using var agent = new PrintAgent(store, config, printers, http, version, Log);
        // Like a shop that picked its printers in the app: B/W on the laser, colour on the inkjet.
        // (With no choice the server gives everything to the default printer, which can't print colour.)
        if (config.Settings is { BwPrinter: null, ColorPrinter: null })
            await agent.UpdateSettingsAsync(config.Settings with { BwPrinter = "HP LaserJet M111w", ColorPrinter = "Epson EcoTank L3250" });
        agent.Jobs.Changed += v =>
        {
            if (v.State is JobState.Claiming or JobState.Downloading) return;
            Log($"  [{v.State}] {v.Job.Label}{(v.Message is null ? "" : $": {v.Message}")}");
        };
        agent.StateChanged += (s, _) =>
        {
            if (s == ConnectionState.Online) Log($"Connected to {config.Origin} as \"{config.DeviceName}\" ({config.ShopName}). Waiting for print jobs; Ctrl+C to stop.");
            if (s == ConnectionState.Removed) stop.Cancel();
        };
        agent.Start();
        try { await Task.Delay(Timeout.Infinite, stop.Token); } catch (OperationCanceledException) { }
        Log(agent.State == ConnectionState.Removed ? $"Stopped: {agent.StateMessage}" : "Stopping.");
        return agent.State == ConnectionState.Removed ? 2 : 0;
    }
    default:
        Console.WriteLine("Usage: pair <code> [--origin URL] [--name NAME] | run [--print-ms 1500] [--fail N] | status | unpair");
        return 1;
}

/// <summary>Printers that only pretend: they check the file and log the SumatraPDF command Windows would run.</summary>
sealed class PretendPrinters(int printMs, Action<string> log) : IPrinterBackend
{
    public int FailNext { get; set; }

    public IReadOnlyList<PrinterInfo> ListPrinters() =>
    [
        new("HP LaserJet M111w", IsDefault: true, SupportsDuplex: true, SupportsColor: false),
        new("Epson EcoTank L3250", SupportsDuplex: false, SupportsColor: true),
    ];

    public async Task PrintAsync(PrintRequest r, CancellationToken ct)
    {
        var size = new FileInfo(r.FilePath).Length;
        log($"    SumatraPDF.exe -print-to \"{r.Printer}\" -print-settings \"{r.PrintSettings}\" -silent {Path.GetFileName(r.FilePath)} ({size} bytes)");
        await Task.Delay(printMs, ct);
        if (FailNext > 0)
        {
            FailNext--;
            throw new PrintFailedException("Paper jam in tray 1");
        }
    }
}
