using QrPrint.Agent.Printing;

namespace QrPrint.Agent.Tests;

public sealed class SumatraPrinterTests : IDisposable
{
    private const string Hp = "HP LaserJet M111w";
    private readonly TempDir _dir = new();
    private readonly FakeSpooler _spooler = new();
    private readonly FakeProcess _process = new();
    private readonly List<string> _log = [];
    private readonly string _sumatra;

    public SumatraPrinterTests()
    {
        _sumatra = Path.Combine(_dir.Path, "SumatraPDF.exe");
        File.WriteAllText(_sumatra, "");
    }

    public void Dispose() => _dir.Dispose();

    private SumatraPrinter Printer(SumatraPrinter.Options? o = null, string? sumatra = null) => new(
        sumatra ?? _sumatra,
        () => [new PrinterInfo(Hp, IsDefault: true, SupportsDuplex: true)],
        _spooler,
        _process,
        o ?? new SumatraPrinter.Options { Poll = TimeSpan.FromMilliseconds(5), ProblemGrace = TimeSpan.FromMilliseconds(150), BaseBudget = TimeSpan.FromSeconds(5), PerPage = TimeSpan.Zero },
        log: _log.Add);

    private static PrintRequest Request(int pages = 3) => new(
        new AgentJob { Id = "01a2-job", PageCount = pages, Copies = 1 },
        "/tmp/printing/01a2-job.pdf", Hp, "1x,1-2,duplexlong,monochrome");

    [Fact]
    public async Task Succeeds_when_the_job_goes_through_the_queue_and_leaves_it()
    {
        var printing = Task.Run(() => Printer().PrintAsync(Request(), CancellationToken.None));
        _spooler.Set(new SpoolJob(7, @"C:\agent\printing\01a2-job.pdf", JobStatus.Spooling));
        await Task.Delay(30);
        _spooler.Set(new SpoolJob(7, "01a2-job.pdf", JobStatus.Printing));
        _process.Exit(0);
        await Task.Delay(30);
        Assert.False(printing.IsCompleted); // still printing: not done yet
        _spooler.Set();
        await printing;

        Assert.Equal(["-print-to", Hp, "-print-settings", "1x,1-2,duplexlong,monochrome", "-silent", "/tmp/printing/01a2-job.pdf"], _process.Args);
        Assert.Empty(_spooler.Cancelled);
    }

    [Fact]
    public async Task Succeeds_when_the_printer_was_quicker_than_the_first_look()
    {
        _process.Exit(0);
        await Printer().PrintAsync(Request(), CancellationToken.None);
    }

    [Fact]
    public async Task Succeeds_when_Windows_keeps_printed_documents_in_the_queue()
    {
        _spooler.Set(new SpoolJob(7, "01a2-job.pdf", JobStatus.Printed | JobStatus.Retained));
        _process.Exit(0);
        await Printer().PrintAsync(Request(), CancellationToken.None);
    }

    [Fact]
    public async Task Fails_when_SumatraPDF_fails_and_nothing_was_spooled()
    {
        _process.Exit(1);
        var e = await Assert.ThrowsAsync<PrintFailedException>(() => Printer().PrintAsync(Request(), CancellationToken.None));
        Assert.Equal($"SumatraPDF could not print the file on \"{Hp}\" (exit code 1).", e.Message);
    }

    [Fact]
    public async Task A_jam_that_lasts_cancels_the_job_so_it_cannot_print_twice()
    {
        _spooler.Set(new SpoolJob(9, "01a2-job.pdf", JobStatus.Printing | JobStatus.Error));
        _spooler.Status = PrinterStatus.PaperJam | PrinterStatus.Error;
        _process.Exit(0);
        var e = await Assert.ThrowsAsync<PrintFailedException>(() => Printer().PrintAsync(Request(), CancellationToken.None));
        Assert.Equal($"Paper jam in \"{Hp}\". Clear it, then press Reprint.", e.Message);
        Assert.Equal([9], _spooler.Cancelled);
    }

    [Fact]
    public async Task A_short_problem_fixed_in_time_does_not_fail_the_job()
    {
        _spooler.Set(new SpoolJob(9, "01a2-job.pdf", JobStatus.Printing | JobStatus.PaperOut));
        _process.Exit(0);
        var printing = Task.Run(() => Printer().PrintAsync(Request(), CancellationToken.None));
        await Task.Delay(50); // paper loaded within the grace period
        _spooler.Set(new SpoolJob(9, "01a2-job.pdf", JobStatus.Printing));
        await Task.Delay(200);
        _spooler.Set();
        await printing;
        Assert.Empty(_spooler.Cancelled);
    }

    [Fact]
    public async Task A_job_deleted_from_the_queue_by_someone_fails()
    {
        _spooler.Set(new SpoolJob(9, "01a2-job.pdf", JobStatus.Deleting));
        _process.Exit(0);
        var e = await Assert.ThrowsAsync<PrintFailedException>(() => Printer().PrintAsync(Request(), CancellationToken.None));
        Assert.StartsWith("The print job was cancelled on this PC", e.Message);
    }

    [Fact]
    public async Task A_job_that_never_finishes_is_cancelled_at_the_deadline()
    {
        _spooler.Set(new SpoolJob(4, "01a2-job.pdf", JobStatus.Printing));
        _process.Exit(0);
        var o = new SumatraPrinter.Options { Poll = TimeSpan.FromMilliseconds(5), BaseBudget = TimeSpan.FromMilliseconds(100), PerPage = TimeSpan.Zero };
        var e = await Assert.ThrowsAsync<PrintFailedException>(() => Printer(o).PrintAsync(Request(), CancellationToken.None));
        Assert.Contains("did not finish the job", e.Message);
        Assert.Equal([4], _spooler.Cancelled);
    }

    [Fact]
    public async Task A_hung_SumatraPDF_is_killed()
    {
        var o = new SumatraPrinter.Options { Poll = TimeSpan.FromMilliseconds(5), BaseBudget = TimeSpan.FromMilliseconds(100), PerPage = TimeSpan.Zero };
        await Assert.ThrowsAsync<PrintFailedException>(() => Printer(o).PrintAsync(Request(), CancellationToken.None));
        Assert.True(_process.Killed);
    }

    [Fact]
    public async Task Says_so_when_SumatraPDF_is_missing()
    {
        var e = await Assert.ThrowsAsync<PrintFailedException>(() => Printer(sumatra: "/nope/SumatraPDF.exe").PrintAsync(Request(), CancellationToken.None));
        Assert.Equal("SumatraPDF is missing from this PC. Reinstall the QR Print agent.", e.Message);
    }

    [Fact]
    public void Gives_long_jobs_more_time_up_to_an_hour()
    {
        var printer = Printer(new SumatraPrinter.Options());
        Assert.Equal(TimeSpan.FromMinutes(2) + TimeSpan.FromSeconds(15 * 20), printer.Budget(new AgentJob { Id = "a", PageCount = 10, Copies = 2 }));
        Assert.Equal(TimeSpan.FromHours(1), printer.Budget(new AgentJob { Id = "a", PageCount = 500, Copies = 3 }));
    }

    [Theory]
    [InlineData(PrinterStatus.PaperJam | PrinterStatus.Offline, 0u, "Paper jam in \"P\". Clear it, then press Reprint.")]
    [InlineData(0u, JobStatus.PaperOut, "\"P\" is out of paper. Load paper, then press Reprint.")]
    [InlineData(PrinterStatus.DoorOpen, 0u, "A door on \"P\" is open. Close it, then press Reprint.")]
    [InlineData(PrinterStatus.Offline, 0u, "\"P\" is offline. Check that it is on and connected, then press Reprint.")]
    [InlineData(0u, JobStatus.UserIntervention, "\"P\" needs attention. Check its screen, then press Reprint.")]
    [InlineData(PrinterStatus.Paused, 0u, "Printing is paused for \"P\" in Windows. Resume it in the print queue, then press Reprint.")]
    [InlineData(0u, JobStatus.Error, "\"P\" reported an error.")]
    [InlineData(0u, JobStatus.Printing | JobStatus.Spooling, null)]
    public void Describes_printer_problems_in_plain_words(uint printer, uint job, string? expected) =>
        Assert.Equal(expected, PrinterProblems.Describe("P", job, printer));

    private sealed class FakeSpooler : ISpooler
    {
        private volatile SpoolJob[] _jobs = [];
        public volatile uint Status;
        public readonly List<int> Cancelled = [];
        public void Set(params SpoolJob[] jobs) => _jobs = jobs;
        public IReadOnlyList<SpoolJob> Jobs(string printer) => _jobs;
        public uint PrinterStatus(string printer) => Status;
        public void Cancel(string printer, int jobId)
        {
            lock (Cancelled) Cancelled.Add(jobId);
            _jobs = _jobs.Where(j => j.Id != jobId).ToArray();
        }
    }

    private sealed class FakeProcess : IPrintProcess
    {
        private readonly TaskCompletionSource<int> _exit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public IReadOnlyList<string> Args = [];
        public bool Killed;
        public void Exit(int code) => _exit.TrySetResult(code);

        public async Task<int> RunAsync(string exe, IReadOnlyList<string> args, CancellationToken ct)
        {
            Args = args;
            await using var reg = ct.Register(() => { Killed = true; _exit.TrySetCanceled(); });
            return await _exit.Task;
        }
    }
}
