using System.Reflection;
using QrPrint.Agent.Printing;
using QrPrint.Agent.Windows;

namespace QrPrint.Agent.App;

/// <summary>
/// Owns the running agent: starts it when paired, pairs and unpairs, and hands its events to
/// the UI thread. Windows only ever talk to this.
/// </summary>
internal sealed class AgentHost : IAsyncDisposable
{
    public static readonly Uri DefaultServer = new("https://print.kushal.eu.cc");
    public static readonly string Version =
        Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0.0.0";

    private readonly SynchronizationContext _ui;
    private readonly AgentStore _store = WindowsAgent.Store();
    private readonly HttpClient _http = new() { Timeout = Timeout.InfiniteTimeSpan }; // every call sets its own
    private readonly SumatraPrinter _printer;
    private PrintAgent? _agent;

    public AgentHost(SynchronizationContext ui)
    {
        _ui = ui;
        Log = new AppLog(_store.LogDir);
        _printer = WindowsAgent.Printer(Log.Write);
    }

    public AppLog Log { get; }
    public string DataDir => _store.DataDir;
    public AgentConfig? Config => _agent?.Config ?? _store.Load();
    public bool Paired => Config is not null;
    public ConnectionState? State => _agent?.State;
    public string? StateMessage => _agent?.StateMessage;
    public JobRunner? Jobs => _agent?.Jobs;

    /// <summary>Connection or settings changed (on the UI thread).</summary>
    public event Action? Changed;
    /// <summary>A job moved on (on the UI thread).</summary>
    public event Action<JobView>? JobChanged;

    public IReadOnlyList<PrinterInfo> Printers()
    {
        try
        {
            return _printer.ListPrinters();
        }
        catch (Exception e)
        {
            Log.Write($"Could not list printers: {e.Message}");
            return [];
        }
    }

    public void Start()
    {
        Log.DeleteOld();
        var config = _store.Load();
        if (config is null || _agent is not null) return;
        Log.Write($"QR Print Agent {Version} starting for {config.ShopName} ({config.Origin})");
        _agent = new PrintAgent(_store, config, _printer, _http, Version, Log.Write);
        _agent.StateChanged += (state, message) => Post(() =>
        {
            if (state == ConnectionState.Removed) _ = OnRemovedAsync();
            Changed?.Invoke();
        });
        _agent.Jobs.Changed += view => Post(() => JobChanged?.Invoke(view));
        _agent.Start();
        Changed?.Invoke();
    }

    /// <summary>Swaps the dashboard's code for a device token, then starts printing for that shop.</summary>
    public async Task PairAsync(Uri server, string code, string deviceName)
    {
        await StopAsync();
        var config = await _store.PairAsync(_http, server, code, deviceName, Version);
        Log.Write($"Paired with {config.ShopName} as \"{config.DeviceName}\"");
        Start();
    }

    public async Task UnpairAsync()
    {
        await StopAsync();
        _store.Forget();
        Log.Write("Pairing removed on this PC");
        Changed?.Invoke();
    }

    public async Task UpdateSettingsAsync(AgentSettings settings)
    {
        if (_agent is not null) await _agent.UpdateSettingsAsync(settings);
        else if (_store.Load() is { } config) _store.Save(config with { Settings = settings });
        Changed?.Invoke();
    }

    /// <summary>Removed on the dashboard: the token is dead, so forget it and ask for a new pairing.</summary>
    private async Task OnRemovedAsync()
    {
        Log.Write($"Removed from the shop: {_agent?.StateMessage}");
        await StopAsync();
        _store.Forget();
        Removed?.Invoke();
        Changed?.Invoke();
    }

    /// <summary>The PC was removed on the dashboard (on the UI thread).</summary>
    public event Action? Removed;

    private async Task StopAsync()
    {
        var agent = _agent;
        _agent = null;
        if (agent is not null) await agent.DisposeAsync();
    }

    private void Post(Action action) => _ui.Post(_ => action(), null);

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        _http.Dispose();
    }
}
