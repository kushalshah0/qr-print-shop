using System.Text.Json;

namespace QrPrint.Agent.Tests;

public sealed class JobRunnerTests : IAsyncLifetime
{
    private readonly TempDir _dir = new();
    private readonly FakeServer _server = new();
    private readonly RecordingPrinters _printers = new();
    private readonly CancellationTokenSource _stop = new();
    private AgentSettings _settings = new() { AutoPrint = true };
    private Outbox _outbox = null!;
    private LocalCopies _copies = null!;
    private JobRunner _runner = null!;
    private Task _loop = Task.CompletedTask;
    private readonly List<JobView> _views = [];

    /// <summary>Claim answers per job id: null = the default (the job's printer, "1x,simplex,monochrome").</summary>
    private readonly Dictionary<string, Func<HttpResponseMessage>> _claims = new();
    private readonly Dictionary<string, byte[]> _files = new();

    public Task InitializeAsync()
    {
        _server.Route = (req, body) =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (req.RequestUri.Host == "r2.test") return FakeServer.Bytes(_files[path.TrimStart('/')]);
            var id = path.Split('/')[^2];
            if (path.EndsWith("/status"))
            {
                var evt = JsonDocument.Parse(body).RootElement.GetProperty("event").GetString();
                if (evt == "sent" && _claims.TryGetValue(id, out var claim)) return claim();
                return FakeServer.Reply(200, new { ok = true, status = evt, printer = "HP LaserJet M111w", printSettings = "1x,simplex,monochrome", ignored = false });
            }
            if (path.EndsWith("/file"))
                return _files.ContainsKey(id) ? FakeServer.Reply(200, new { url = $"http://r2.test/{id}" }) : FakeServer.Reply(410, new { message = "This file was already deleted from the server." });
            return FakeServer.Reply(404, new { message = "no route" });
        };
        var api = new ApiClient(new HttpClient(_server), new Uri("http://api.test"), "token");
        _outbox = new Outbox(Path.Combine(_dir.Path, "outbox.db"));
        _copies = new LocalCopies(Path.Combine(_dir.Path, "copies"), NoProtection.Instance);
        _runner = new JobRunner(api, _outbox, _copies, _printers, () => _settings, retryDelay: TimeSpan.FromMilliseconds(50));
        _runner.Changed += v => { lock (_views) _views.Add(v); };
        _loop = _runner.RunAsync(_stop.Token);
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        _stop.Cancel();
        await _loop.ContinueWith(_ => { });
        _outbox.Dispose();
        _dir.Dispose();
    }

    private static AgentJob Job(string id, string printer = "HP LaserJet M111w", bool fileAvailable = true, string contentType = "application/pdf") =>
        new() { Id = id, PickupCode = "K7-42", FileName = $"{id}.pdf", ContentType = contentType, Printer = printer, PrintSettings = "1x,simplex,monochrome", FileAvailable = fileAvailable };

    private JobState[] States(string id) { lock (_views) return _views.Where(v => v.Job.Id == id).Select(v => v.State).ToArray(); }
    private string? LastMessage(string id) { lock (_views) return _views.LastOrDefault(v => v.Job.Id == id)?.Message; }

    [Fact]
    public async Task Claims_then_prints_on_the_printer_and_settings_from_the_claim_answer()
    {
        _files["a"] = Files.Pdf;
        // The server moved the file to the colour printer after sending the job: the claim answer wins.
        _claims["a"] = () => FakeServer.Reply(200, new { ok = true, status = "sent", printer = "Epson EcoTank L3250", printSettings = "2x,1-3,simplex,color", ignored = false });

        _runner.Enqueue(Job("a"));
        await Wait.Until(() => States("a").Contains(JobState.Done), "done");

        var printed = Assert.Single(_printers.Printed);
        Assert.Equal("Epson EcoTank L3250", printed.Printer);
        Assert.Equal("2x,1-3,simplex,color", printed.PrintSettings);
        Assert.Equal(Files.Pdf, Assert.Single(_printers.Contents));
        Assert.Equal(["a:sent", "a:printing", "a:done"], _server.Reports);
        Assert.Equal(0, _outbox.Count);
        Assert.False(File.Exists(printed.FilePath)); // the plain copy for the printer is gone
        Assert.Equal(Files.Pdf, _copies.Load("a")); // the saved copy stays for reprints
    }

    [Fact]
    public async Task Skips_a_job_given_to_another_PC_without_printing()
    {
        _files["b"] = Files.Pdf;
        _claims["b"] = () => FakeServer.Reply(409, new { message = "This job was given to another PC. Skip it." });

        _runner.Enqueue(Job("b"));
        await Wait.Until(() => States("b").Contains(JobState.Skipped), "skipped");

        Assert.Empty(_printers.Printed);
        Assert.Equal(["b:sent"], _server.Reports);
        Assert.Equal("This job was given to another PC. Skip it.", LastMessage("b"));
    }

    [Fact]
    public async Task Never_prints_unclaimed_when_offline_and_prints_once_after_the_connection_returns()
    {
        _files["c"] = Files.Pdf;
        var offline = true;
        _claims["c"] = () => offline ? FakeServer.Offline() : FakeServer.Reply(200, new { ok = true, status = "sent", printer = "HP LaserJet M111w", printSettings = "1x,simplex,monochrome" });

        _runner.Enqueue(Job("c"));
        await Wait.Until(() => States("c").Contains(JobState.WillRetry), "will retry");
        Assert.Empty(_printers.Printed);

        offline = false;
        _runner.Enqueue(Job("c")); // the catch-up after reconnecting delivers it again
        await Wait.Until(() => States("c").Contains(JobState.Done), "done");
        await Task.Delay(200); // the timed retry must not print it a second time
        Assert.Single(_printers.Printed);
    }

    [Fact]
    public async Task Does_not_print_again_when_the_claim_says_the_file_was_already_printed()
    {
        _files["c2"] = Files.Pdf;
        // A late delivery of a job this PC already printed: the server ignores the claim and says "done".
        _claims["c2"] = () => FakeServer.Reply(200, new { ok = true, status = "done", printer = "HP LaserJet M111w", printSettings = "1x,simplex,monochrome", ignored = true });

        _runner.Enqueue(Job("c2"));
        await Wait.Until(() => States("c2").Contains(JobState.Skipped), "skipped");
        Assert.Empty(_printers.Printed);
        Assert.Equal(["c2:sent"], _server.Reports);
    }

    [Fact]
    public async Task Prints_when_a_repeated_claim_says_the_file_is_still_sent_to_this_PC()
    {
        _files["c3"] = Files.Pdf; // the first claim got through but its answer was lost
        _claims["c3"] = () => FakeServer.Reply(200, new { ok = true, status = "sent", printer = "HP LaserJet M111w", printSettings = "1x,simplex,monochrome", ignored = true });
        _runner.Enqueue(Job("c3"));
        await Wait.Until(() => States("c3").Contains(JobState.Done), "done");
        Assert.Single(_printers.Printed);
    }

    [Fact]
    public async Task Reprint_uses_the_copy_saved_on_this_PC_when_the_server_deleted_its_own()
    {
        _copies.Save("d", Files.Pdf);
        _runner.Enqueue(Job("d", fileAvailable: false) with { Reprint = true });
        await Wait.Until(() => States("d").Contains(JobState.Done), "done");
        Assert.Equal(Files.Pdf, Assert.Single(_printers.Contents));
    }

    [Fact]
    public async Task Falls_back_to_the_saved_copy_when_the_file_was_deleted_after_the_job_was_sent()
    {
        _copies.Save("e", Files.Pdf); // printed earlier today; the server answers 410 now
        _runner.Enqueue(Job("e"));
        await Wait.Until(() => States("e").Contains(JobState.Done), "done");
        Assert.Single(_printers.Printed);
    }

    [Fact]
    public async Task Fails_with_a_sentence_when_neither_the_server_nor_the_PC_has_the_file()
    {
        _runner.Enqueue(Job("f", fileAvailable: false));
        await Wait.Until(() => States("f").Contains(JobState.Failed), "failed");
        Assert.Empty(_printers.Printed);
        Assert.Equal(["f:sent", "f:failed"], _server.Reports);
        Assert.StartsWith("The file is no longer on the server", LastMessage("f"));
    }

    [Fact]
    public async Task A_damaged_download_never_reaches_the_printer()
    {
        _files["g"] = "<html>error</html>"u8.ToArray();
        _runner.Enqueue(Job("g"));
        await Wait.Until(() => States("g").Contains(JobState.Failed), "failed");
        Assert.Empty(_printers.Contents);
        Assert.Equal("The downloaded file is damaged.", LastMessage("g"));
    }

    [Fact]
    public async Task A_printer_problem_is_reported_as_failed_with_its_message()
    {
        _files["h"] = Files.Pdf;
        _printers.FailNext = 1;
        _runner.Enqueue(Job("h"));
        await Wait.Until(() => States("h").Contains(JobState.Failed), "failed");
        Assert.Equal(["h:sent", "h:printing", "h:failed"], _server.Reports);
        var failed = _server.Requests.Last(r => r.Path.EndsWith("/status"));
        Assert.Contains("Paper jam in tray 1", failed.Body);
    }

    [Fact]
    public async Task Refuses_a_printer_that_is_not_installed()
    {
        _files["i"] = Files.Pdf;
        _claims["i"] = () => FakeServer.Reply(200, new { ok = true, status = "sent", printer = "Canon LBP2900", printSettings = "1x,simplex,monochrome" });
        _runner.Enqueue(Job("i"));
        await Wait.Until(() => States("i").Contains(JobState.Failed), "failed");
        Assert.Equal("The printer \"Canon LBP2900\" is not installed on this PC.", LastMessage("i"));
    }

    [Fact]
    public async Task The_same_job_delivered_twice_prints_once()
    {
        _files["j"] = Files.Pdf;
        _runner.Enqueue(Job("j"));
        _runner.Enqueue(Job("j")); // pushed and found by the catch-up at the same time
        await Wait.Until(() => States("j").Contains(JobState.Done), "done");
        await Task.Delay(100);
        Assert.Single(_printers.Printed);
    }

    [Fact]
    public async Task With_auto_print_off_a_job_waits_for_Print()
    {
        _settings = new AgentSettings { AutoPrint = false };
        _files["k"] = Files.Png;
        _runner.Enqueue(Job("k", contentType: "image/png"));
        await Wait.Until(() => States("k").Contains(JobState.WaitingForApproval), "held");
        await Task.Delay(100);
        Assert.Empty(_server.Reports); // not even claimed: another PC may still take it
        Assert.Single(_runner.Held);

        Assert.True(_runner.Approve("k"));
        await Wait.Until(() => States("k").Contains(JobState.Done), "done");
        Assert.Empty(_runner.Held);
        Assert.EndsWith(".png", Assert.Single(_printers.Printed).FilePath);
    }

    [Fact]
    public async Task Reports_made_while_offline_are_sent_later_in_order()
    {
        _files["l"] = Files.Pdf;
        var reportsOffline = false;
        var inner = _server.Route;
        _server.Route = (req, body) =>
            reportsOffline && req.RequestUri!.AbsolutePath.EndsWith("/status") && !body.Contains("\"sent\"") ? FakeServer.Offline() : inner(req, body);

        reportsOffline = true; // the claim gets through, then the internet drops
        _runner.Enqueue(Job("l"));
        await Wait.Until(() => States("l").Contains(JobState.Done), "printed while offline");
        Assert.Equal(2, _outbox.Count); // printing and done wait in the outbox

        reportsOffline = false;
        Assert.True(await _runner.FlushAsync());
        Assert.Equal(0, _outbox.Count);
        Assert.Equal(["l:sent", "l:printing", "l:done"], _server.Reports.Where((_, i) => true).Distinct().ToList());
    }
}
