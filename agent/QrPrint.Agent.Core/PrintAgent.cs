using System.Text.Json;
using SocketIOClient;
using SocketIOClient.Common;

namespace QrPrint.Agent;

public enum ConnectionState { Connecting, Online, Offline, Removed }

/// <summary>
/// The running agent: a Socket.IO link to /agent (outward, so the shop needs no port
/// forwarding), a heartbeat with the printer list every 30 s, the catch-up on every connect,
/// and the job runner.
/// </summary>
public sealed class PrintAgent : IAsyncDisposable
{
    public static readonly TimeSpan HeartbeatEvery = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan FlushEvery = TimeSpan.FromSeconds(5);
    public static readonly TimeSpan CleanupEvery = TimeSpan.FromHours(1);

    private readonly AgentStore _store;
    private readonly IPrinterBackend _printers;
    private readonly ApiClient _api;
    private readonly LocalCopies _copies;
    private readonly Outbox _outbox;
    private readonly string _version;
    private readonly Action<string> _log;
    private readonly SocketIO _socket;
    private readonly CancellationTokenSource _stop = new();
    private readonly List<Task> _loops = [];
    private AgentConfig _config;

    public PrintAgent(AgentStore store, AgentConfig config, IPrinterBackend printers, HttpClient http, string version, Action<string>? log = null)
    {
        _store = store;
        _config = config;
        _printers = printers;
        _version = version;
        _log = log ?? (_ => { });
        var origin = new Uri(config.Origin);
        var token = store.TokenOf(config);
        _api = new ApiClient(http, origin, token);
        _copies = new LocalCopies(store.CopiesDir, store.Protector);
        _outbox = new Outbox(store.OutboxPath, _log);
        Jobs = new JobRunner(_api, _outbox, _copies, printers, () => _config.Settings, _log);

        _socket = new SocketIO(new Uri(origin, "/agent"), new SocketIOOptions
        {
            Auth = new { token },
            Transport = TransportProtocol.WebSocket,
            AutoUpgrade = false,
            Reconnection = true,
            ReconnectionAttempts = int.MaxValue,
            ReconnectionDelayMax = 5000,
            ConnectionTimeout = TimeSpan.FromSeconds(20),
        });
        _socket.On("hello", _ => OnHelloAsync());
        _socket.On("job", ctx =>
        {
            if (ParseJob(ctx.GetValue<JsonElement>(0)) is { } job) Jobs.Enqueue(job);
            return Task.CompletedTask;
        });
        _socket.On("auth_error", ctx =>
        {
            var message = ctx.GetValue<JsonElement>(0).TryGetProperty("message", out var m) ? m.GetString() : null;
            SetState(ConnectionState.Removed, message ?? "This PC is not paired, or it was removed. Pair it again from the dashboard.");
            _stop.Cancel();
            return Task.CompletedTask;
        });
        _socket.OnDisconnected += (_, reason) =>
        {
            if (State != ConnectionState.Removed) SetState(ConnectionState.Offline, reason);
        };
        _socket.OnReconnectAttempt += (_, attempt) =>
        {
            if (State != ConnectionState.Removed) SetState(ConnectionState.Connecting, $"attempt {attempt}");
        };
    }

    public JobRunner Jobs { get; }
    public AgentConfig Config => _config;
    public ConnectionState State { get; private set; } = ConnectionState.Connecting;
    public string? StateMessage { get; private set; }
    public int QueuedReports => _outbox.Count;

    public event Action<ConnectionState, string?>? StateChanged;

    public void Start()
    {
        _copies.DeletePlainCopies();
        _loops.Add(Jobs.RunAsync(_stop.Token).ContinueWith(_ => { }, TaskScheduler.Default));
        _loops.Add(Every(HeartbeatEvery, () => State == ConnectionState.Online ? SendHeartbeatAsync() : Task.CompletedTask));
        _loops.Add(Every(FlushEvery, () => _outbox.Count > 0 ? Jobs.FlushAsync(_stop.Token) : Task.CompletedTask));
        _loops.Add(Every(CleanupEvery, () =>
        {
            var removed = _copies.DeleteOldDays();
            if (removed > 0) _log($"Deleted {removed} saved copies from earlier days");
            return Task.CompletedTask;
        }, runFirst: true));
        _loops.Add(ConnectAsync());
    }

    /// <summary>New B/W, colour or auto-print choice: saved and sent to the server at once.</summary>
    public async Task UpdateSettingsAsync(AgentSettings settings)
    {
        _config = _config with { Settings = settings };
        _store.Save(_config);
        if (State == ConnectionState.Online) await SendHeartbeatAsync();
    }

    public async Task SendHeartbeatAsync()
    {
        var s = _config.Settings;
        var payload = JsonSerializer.SerializeToNode(new
        {
            version = _version,
            printers = _printers.ListPrinters().Take(50),
            settings = new { bwPrinter = s.BwPrinter, colorPrinter = s.ColorPrinter, autoPrint = s.AutoPrint },
        }, Json.Options)!;
        try
        {
            await _socket.EmitAsync("heartbeat", [payload], _ => Task.CompletedTask);
        }
        catch (Exception e)
        {
            _log($"Heartbeat not sent: {e.Message}");
        }
    }

    private async Task ConnectAsync()
    {
        // The library reconnects after a drop; this covers the first connection failing (no internet at start).
        while (!_stop.IsCancellationRequested && !_socket.Connected)
        {
            try
            {
                SetState(ConnectionState.Connecting, null);
                await _socket.ConnectAsync(_stop.Token);
                return;
            }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested)
            {
                return;
            }
            catch (Exception e)
            {
                SetState(ConnectionState.Offline, e.Message);
                try { await Task.Delay(TimeSpan.FromSeconds(10), _stop.Token); } catch (OperationCanceledException) { return; }
            }
        }
    }

    private async Task OnHelloAsync()
    {
        SetState(ConnectionState.Online, null);
        await SendHeartbeatAsync();
        await Jobs.FlushAsync(_stop.Token);
        try
        {
            // Anything released or given to this PC while it was offline.
            foreach (var job in await _api.PendingAsync(_stop.Token)) Jobs.Enqueue(job);
        }
        catch (ApiException e)
        {
            _log($"Catch-up failed: {e.Message}");
        }
    }

    private AgentJob? ParseJob(JsonElement e)
    {
        try
        {
            return e.Deserialize<AgentJob>(Json.Options);
        }
        catch (JsonException ex)
        {
            _log($"A job from the server could not be read: {ex.Message}");
            return null;
        }
    }

    private void SetState(ConnectionState state, string? message)
    {
        if (State == state && StateMessage == message) return;
        var was = State;
        State = state;
        StateMessage = message;
        if (was != state) _log(message is null ? $"Connection: {state}" : $"Connection: {state} ({message})");
        StateChanged?.Invoke(state, message);
    }

    private async Task Every(TimeSpan interval, Func<Task> action, bool runFirst = false)
    {
        using var timer = new PeriodicTimer(interval);
        try
        {
            if (runFirst) await Safe(action);
            while (await timer.WaitForNextTickAsync(_stop.Token)) await Safe(action);
        }
        catch (OperationCanceledException)
        {
        }
    }

    private async Task Safe(Func<Task> action)
    {
        try { await action(); }
        catch (Exception e) when (e is not OperationCanceledException) { _log($"Background task failed: {e.Message}"); }
    }

    public async ValueTask DisposeAsync()
    {
        if (!_stop.IsCancellationRequested) _stop.Cancel();
        try { await _socket.DisconnectAsync(); } catch { /* closing anyway */ }
        await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(5)).ContinueWith(_ => { }, TaskScheduler.Default);
        _socket.Dispose();
        _outbox.Dispose();
        _stop.Dispose();
    }
}
