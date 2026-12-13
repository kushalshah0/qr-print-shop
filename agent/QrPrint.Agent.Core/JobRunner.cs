using System.Collections.Concurrent;
using System.Threading.Channels;

namespace QrPrint.Agent;

public enum JobState { WaitingForApproval, Claiming, Downloading, Printing, Done, Failed, Skipped, WillRetry }

/// <summary>A job's latest state, for the job list and the log.</summary>
public sealed record JobView(AgentJob Job, JobState State, string? Message, DateTimeOffset At);

/// <summary>
/// Prints jobs one at a time. The rules (learned from the fake agent, see DECISIONS.md):
/// claim online ("sent") before printing and skip on 409; never print an unclaimed file;
/// print on the printer named in the claim answer; status reports after the claim go through
/// the outbox, so they survive a lost connection or a restart.
/// </summary>
public sealed class JobRunner
{
    public static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(30);
    public const int MaxAttempts = 5;

    private readonly ApiClient _api;
    private readonly Outbox _outbox;
    private readonly LocalCopies _copies;
    private readonly IPrinterBackend _printers;
    private readonly Func<AgentSettings> _settings;
    private readonly Action<string> _log;
    private readonly TimeProvider _clock;
    private readonly TimeSpan _retryDelay;

    private readonly Channel<AgentJob> _queue = Channel.CreateUnbounded<AgentJob>(new() { SingleReader = true });
    /// <summary>Jobs queued, waiting for approval or printing. A push and a catch-up can deliver the same job.</summary>
    private readonly ConcurrentDictionary<string, AgentJob> _active = new();
    private readonly ConcurrentDictionary<string, AgentJob> _held = new();
    private readonly ConcurrentDictionary<string, int> _attempts = new();

    public JobRunner(ApiClient api, Outbox outbox, LocalCopies copies, IPrinterBackend printers, Func<AgentSettings> settings,
        Action<string>? log = null, TimeProvider? clock = null, TimeSpan? retryDelay = null)
    {
        _api = api;
        _outbox = outbox;
        _copies = copies;
        _printers = printers;
        _settings = settings;
        _log = log ?? (_ => { });
        _clock = clock ?? TimeProvider.System;
        _retryDelay = retryDelay ?? RetryDelay;
    }

    public event Action<JobView>? Changed;

    /// <summary>Jobs waiting for "Print" because auto-print is off.</summary>
    public IReadOnlyCollection<AgentJob> Held => _held.Values.ToList();

    /// <summary>Timed retries waiting to fire, by job id. A fresh delivery of the job replaces its retry.</summary>
    private readonly ConcurrentDictionary<string, object> _retries = new();

    /// <summary>A job pushed by the server or found by the catch-up.</summary>
    public void Enqueue(AgentJob job)
    {
        // Without this, a retry timer set while offline fired after the catch-up had printed the job.
        _retries.TryRemove(job.Id, out _);
        Enqueue(job, approved: false);
    }

    private void Enqueue(AgentJob job, bool approved)
    {
        if (!_active.TryAdd(job.Id, job)) return;
        if (!approved && !_settings().AutoPrint)
        {
            _held[job.Id] = job;
            Notify(job, JobState.WaitingForApproval);
            return;
        }
        _queue.Writer.TryWrite(job);
    }

    /// <summary>"Print" on a held job.</summary>
    public bool Approve(string jobId)
    {
        if (!_held.TryRemove(jobId, out var job)) return false;
        _queue.Writer.TryWrite(job);
        return true;
    }

    /// <summary>Sends queued status reports. True when none are left.</summary>
    public Task<bool> FlushAsync(CancellationToken ct = default) =>
        _outbox.FlushAsync((id, update) => _api.ReportAsync(id, update, ct), ct);

    /// <summary>Prints queued jobs until cancelled.</summary>
    public async Task RunAsync(CancellationToken ct)
    {
        await foreach (var job in _queue.Reader.ReadAllAsync(ct))
        {
            var retry = false;
            try
            {
                retry = !await PrintOneAsync(job, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception e)
            {
                var message = e is PrintFailedException or ApiException ? e.Message : "Something went wrong on this PC while printing.";
                _log($"{job.Label}: failed: {e.Message}");
                await ReportAsync(job, StatusEvents.Failed, message, null);
                Notify(job, JobState.Failed, message);
                _attempts.TryRemove(job.Id, out _);
            }
            finally
            {
                // Finished either way; a later push of the same id is a reprint.
                _active.TryRemove(job.Id, out _);
            }
            if (retry) RetryLater(job);
        }
    }

    /// <summary>False when it could not finish for lack of a connection and should be tried again.</summary>
    private async Task<bool> PrintOneAsync(AgentJob job, CancellationToken ct)
    {
        Notify(job, JobState.Claiming);
        StatusAnswer claim;
        try
        {
            // Online, never through the outbox: two PCs must not both print it.
            claim = await _api.ReportAsync(job.Id, new StatusUpdate(StatusEvents.Sent, At: Now()), ct);
        }
        catch (ApiException e) when (e.IsRetryable)
        {
            // Not claimed, so not printed. Tried again shortly (or sooner by the catch-up after reconnecting).
            _log($"{job.Label}: not claimed ({e.Message}); trying again in {_retryDelay.TotalSeconds:0} s");
            Notify(job, JobState.WillRetry, e.Message);
            return false;
        }
        catch (ApiException e)
        {
            _log($"{job.Label}: skipped: {e.Message}");
            Notify(job, JobState.Skipped, e.Message);
            return true;
        }
        // A repeated claim answers with the file's current status: "sent" is still ours to print
        // (an earlier claim got through but its answer was lost). Printing, done or failed means
        // it was already handled; printing it again would be a second copy nobody paid for.
        if (claim.Status is { } current && current != StatusEvents.Sent)
        {
            var message = $"Already {current} on the server; not printed again.";
            _log($"{job.Label}: skipped: {message}");
            Notify(job, JobState.Skipped, message);
            return true;
        }

        byte[] bytes;
        try
        {
            Notify(job, JobState.Downloading);
            bytes = await GetFileAsync(job, ct);
        }
        catch (ApiException e) when (e.IsRetryable)
        {
            var attempt = _attempts.AddOrUpdate(job.Id, 1, (_, n) => n + 1);
            if (attempt >= MaxAttempts) throw new PrintFailedException($"The file could not be downloaded after {attempt} tries. {e.Message}");
            _log($"{job.Label}: download failed ({e.Message}); trying again in {_retryDelay.TotalSeconds:0} s");
            Notify(job, JobState.WillRetry, e.Message);
            return false;
        }
        _attempts.TryRemove(job.Id, out _);
        if (!LooksLike(job.ContentType, bytes)) throw new PrintFailedException("The downloaded file is damaged.");

        var installed = _printers.ListPrinters();
        var printerName = claim.Printer ?? job.Printer ?? ChoosePrinter(job.ColorMode, installed, _settings())?.Name;
        var printer = installed.FirstOrDefault(p => p.Name == printerName)
            ?? throw new PrintFailedException(printerName is null ? "No printer is installed on this PC." : $"The printer \"{printerName}\" is not installed on this PC.");
        var printSettings = claim.PrintSettings ?? job.PrintSettings
            ?? throw new PrintFailedException("The server did not send print settings. Update the server.");

        await ReportAsync(job, StatusEvents.Printing, null, printer.Name);
        Notify(job, JobState.Printing, $"{printer.Name}: {printSettings}");
        _log($"{job.Label}: printing on \"{printer.Name}\" with \"{printSettings}\"{(job.Reprint ? " (reprint)" : "")}");
        var path = _copies.WritePlainCopy(job.Id, bytes, job.ContentType);
        try
        {
            await _printers.PrintAsync(new PrintRequest(job, path, printer.Name, printSettings), ct);
        }
        finally
        {
            TryDelete(path);
        }
        await ReportAsync(job, StatusEvents.Done, null, printer.Name);
        Notify(job, JobState.Done, printer.Name);
        _log($"{job.Label}: done");
        return true;
    }

    private async Task<byte[]> GetFileAsync(AgentJob job, CancellationToken ct)
    {
        if (job.FileAvailable)
        {
            try
            {
                var link = await _api.FileLinkAsync(job.Id, ct);
                var bytes = await _api.DownloadAsync(link.Url, ct);
                _copies.Save(job.Id, bytes); // kept until the end of the day for reprints
                return bytes;
            }
            catch (ApiException e) when (e.Status == 410)
            {
                // Deleted on the server since the job was sent: use this PC's copy.
            }
        }
        return _copies.Load(job.Id)
            ?? throw new PrintFailedException("The file is no longer on the server and this PC has no saved copy. Ask the customer to upload it again.");
    }

    private void RetryLater(AgentJob job)
    {
        var ticket = new object();
        _retries[job.Id] = ticket;
        _ = Task.Delay(_retryDelay, _clock).ContinueWith(_ =>
        {
            // Only if nothing delivered the job again meanwhile.
            if (_retries.TryRemove(new KeyValuePair<string, object>(job.Id, ticket))) Enqueue(job, approved: true);
        }, TaskScheduler.Default);
    }

    /// <summary>Queued first, then sent if the connection is up.</summary>
    private async Task ReportAsync(AgentJob job, string evt, string? message, string? printer)
    {
        _outbox.Add(job.Id, new StatusUpdate(evt, Trim(message), Now(), printer));
        await FlushAsync();
    }

    /// <summary>For servers that don't name a printer: colour printer for colour, else B/W, else the default.</summary>
    internal static PrinterInfo? ChoosePrinter(string colorMode, IReadOnlyList<PrinterInfo> printers, AgentSettings settings)
    {
        PrinterInfo? ByName(string? n) => n is null ? null : printers.FirstOrDefault(p => p.Name == n);
        var preferred = colorMode == "color"
            ? ByName(settings.ColorPrinter) ?? ByName(settings.BwPrinter)
            : ByName(settings.BwPrinter) ?? ByName(settings.ColorPrinter);
        return preferred ?? printers.FirstOrDefault(p => p.IsDefault) ?? printers.FirstOrDefault();
    }

    /// <summary>Checks the first bytes, so a broken download never reaches the printer.</summary>
    internal static bool LooksLike(string contentType, byte[] b) => contentType switch
    {
        "application/pdf" => b.Length > 4 && b[0] == '%' && b[1] == 'P' && b[2] == 'D' && b[3] == 'F',
        "image/jpeg" => b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8,
        "image/png" => b.Length > 8 && b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G',
        _ => false,
    };

    /// <summary>ISO time in UTC with "Z": the API's validation refuses "+00:00".</summary>
    private string Now() => _clock.GetUtcNow().UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>The API takes messages up to 300 characters.</summary>
    private static string? Trim(string? m) => m is { Length: > 300 } ? m[..297] + "..." : m;

    private void Notify(AgentJob job, JobState state, string? message = null) =>
        Changed?.Invoke(new JobView(job, state, message, _clock.GetUtcNow()));

    private static void TryDelete(string path)
    {
        try { File.Delete(path); } catch (IOException) { /* removed at the next start */ }
    }
}
