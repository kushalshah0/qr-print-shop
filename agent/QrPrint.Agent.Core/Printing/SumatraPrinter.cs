namespace QrPrint.Agent.Printing;

/// <summary>
/// Prints with SumatraPDF and follows the job in the print queue until the printer is done.
///
/// SumatraPDF exits once the job is spooled, not printed, so the queue decides the outcome:
/// the job leaving the queue (or showing Printed/Complete) is success. A problem that lasts
/// longer than <see cref="Options.ProblemGrace"/> (jam, no paper, offline...) cancels the job
/// and fails it with a sentence. Cancelling matters: a job left in the queue would print once
/// the jam is cleared, and the shop's Reprint would then print it twice.
/// </summary>
public sealed class SumatraPrinter(
    string sumatraPath,
    Func<IReadOnlyList<PrinterInfo>> listPrinters,
    ISpooler spooler,
    IPrintProcess process,
    SumatraPrinter.Options? options = null,
    TimeProvider? clock = null,
    Action<string>? log = null) : IPrinterBackend
{
    public sealed record Options
    {
        public TimeSpan Poll { get; init; } = TimeSpan.FromMilliseconds(500);
        /// <summary>How long a problem may last before the job is cancelled (a quick paper refill doesn't fail it).</summary>
        public TimeSpan ProblemGrace { get; init; } = TimeSpan.FromSeconds(90);
        /// <summary>Time allowed: a base plus a share per sheet, so long jobs on slow printers aren't cut off.</summary>
        public TimeSpan BaseBudget { get; init; } = TimeSpan.FromMinutes(2);
        public TimeSpan PerPage { get; init; } = TimeSpan.FromSeconds(15);
        public TimeSpan MaxBudget { get; init; } = TimeSpan.FromHours(1);
    }

    private readonly Options _o = options ?? new Options();
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly Action<string> _log = log ?? (_ => { });

    public IReadOnlyList<PrinterInfo> ListPrinters() => listPrinters();

    /// <summary>SumatraPDF command line: silent print to a named printer with the server's settings.</summary>
    public static IReadOnlyList<string> Arguments(PrintRequest r) =>
        ["-print-to", r.Printer, "-print-settings", r.PrintSettings, "-silent", r.FilePath];

    public TimeSpan Budget(AgentJob job)
    {
        var sheets = Math.Max(1, job.PageCount) * Math.Max(1, job.Copies);
        var budget = _o.BaseBudget + _o.PerPage * sheets;
        return budget > _o.MaxBudget ? _o.MaxBudget : budget;
    }

    public async Task PrintAsync(PrintRequest r, CancellationToken ct)
    {
        if (!File.Exists(sumatraPath)) throw new PrintFailedException("SumatraPDF is missing from this PC. Reinstall the QR Print agent.");
        // The file is named after the job id, and SumatraPDF names the print job after the file.
        var marker = Path.GetFileNameWithoutExtension(r.FilePath);
        var started = _clock.GetUtcNow();
        var deadline = started + Budget(r.Job);

        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var run = process.RunAsync(sumatraPath, Arguments(r), stop.Token);
        SpoolJob? seen = null;
        DateTimeOffset? troubleSince = null;
        try
        {
            while (true)
            {
                var job = spooler.Jobs(r.Printer).FirstOrDefault(j => j.Document.Contains(marker, StringComparison.OrdinalIgnoreCase));
                var now = _clock.GetUtcNow();
                if (job is not null)
                {
                    seen = job;
                    if ((job.Status & (JobStatus.Printed | JobStatus.Complete)) != 0 && run.IsCompleted) return;
                    if ((job.Status & (JobStatus.Deleting | JobStatus.Deleted)) != 0)
                        throw new PrintFailedException($"The print job was cancelled on this PC (\"{r.Printer}\" queue). Press Reprint to print it again.");

                    var problem = PrinterProblems.Describe(r.Printer, job.Status, spooler.PrinterStatus(r.Printer));
                    if (problem is null) troubleSince = null;
                    else if ((troubleSince ??= now) + _o.ProblemGrace <= now)
                    {
                        Cancel(r.Printer, job.Id);
                        throw new PrintFailedException(problem);
                    }
                }
                else if (run.IsCompleted)
                {
                    var exit = await run;
                    // Spooled and gone from the queue: the printer has it all. (Never seen: it was quicker than the first look.)
                    if (exit == 0 || seen is not null) return;
                    throw new PrintFailedException($"SumatraPDF could not print the file on \"{r.Printer}\" (exit code {exit}).");
                }

                if (now >= deadline)
                {
                    if (seen is not null) Cancel(r.Printer, seen.Id);
                    var problem = PrinterProblems.Describe(r.Printer, seen?.Status ?? 0, spooler.PrinterStatus(r.Printer));
                    throw new PrintFailedException(problem ?? $"\"{r.Printer}\" did not finish the job in {(now - started).TotalMinutes:0} minutes. Check the printer, then press Reprint.");
                }
                await Task.Delay(_o.Poll, _clock, ct);
            }
        }
        finally
        {
            if (!run.IsCompleted)
            {
                stop.Cancel(); // kills SumatraPDF
                try { await run; } catch { /* already failing */ }
            }
        }
    }

    private void Cancel(string printer, int jobId)
    {
        try
        {
            spooler.Cancel(printer, jobId);
            _log($"Cancelled print job {jobId} on \"{printer}\" so it can't print later by itself");
        }
        catch (Exception e)
        {
            _log($"Could not cancel print job {jobId} on \"{printer}\": {e.Message}");
        }
    }
}
