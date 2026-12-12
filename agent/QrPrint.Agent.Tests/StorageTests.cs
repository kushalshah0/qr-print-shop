namespace QrPrint.Agent.Tests;

public sealed class OutboxTests : IDisposable
{
    private readonly TempDir _dir = new();
    private string DbPath => Path.Combine(_dir.Path, "outbox.db");

    public void Dispose() => _dir.Dispose();

    [Fact]
    public async Task Keeps_reports_across_a_restart_and_sends_them_oldest_first()
    {
        using (var outbox = new Outbox(DbPath))
        {
            outbox.Add("a", new StatusUpdate("printing"));
            outbox.Add("a", new StatusUpdate("done"));
            outbox.Add("b", new StatusUpdate("failed", "Paper jam"));
            Assert.False(await outbox.FlushAsync((_, _) => throw new ApiException(null, "offline")));
            Assert.Equal(3, outbox.Count);
        }

        using var reopened = new Outbox(DbPath);
        var sent = new List<string>();
        Assert.True(await reopened.FlushAsync((id, u) => { sent.Add($"{id}:{u.Event}:{u.Message}"); return Task.CompletedTask; }));
        Assert.Equal(["a:printing:", "a:done:", "b:failed:Paper jam"], sent);
        Assert.Equal(0, reopened.Count);
    }

    [Fact]
    public async Task Stops_at_the_first_unanswered_report_and_keeps_the_rest()
    {
        using var outbox = new Outbox(DbPath);
        outbox.Add("a", new StatusUpdate("done"));
        outbox.Add("b", new StatusUpdate("done"));
        var sent = new List<string>();
        Assert.False(await outbox.FlushAsync((id, _) =>
        {
            if (id == "b") throw new ApiException(503, "down");
            sent.Add(id);
            return Task.CompletedTask;
        }));
        Assert.Equal(["a"], sent);
        Assert.Equal(1, outbox.Count);
    }

    [Fact]
    public async Task Drops_a_report_the_server_refused()
    {
        var logged = new List<string>();
        using var outbox = new Outbox(DbPath, logged.Add);
        outbox.Add("a", new StatusUpdate("done"));
        outbox.Add("b", new StatusUpdate("done"));
        var sent = new List<string>();
        Assert.True(await outbox.FlushAsync((id, _) => id == "a" ? throw new ApiException(409, "another PC") : Task.Run(() => sent.Add(id))));
        Assert.Equal(["b"], sent);
        Assert.Contains("another PC", Assert.Single(logged));
    }

    [Fact]
    public async Task Two_flushes_at_once_send_each_report_once()
    {
        using var outbox = new Outbox(DbPath);
        for (var i = 0; i < 5; i++) outbox.Add($"job{i}", new StatusUpdate("done"));
        var sent = new System.Collections.Concurrent.ConcurrentQueue<string>();
        async Task Send(string id, StatusUpdate _) { await Task.Delay(10); sent.Enqueue(id); }

        await Task.WhenAll(outbox.FlushAsync(Send), outbox.FlushAsync(Send), outbox.FlushAsync(Send));
        Assert.Equal(["job0", "job1", "job2", "job3", "job4"], sent.ToArray());
    }
}

public sealed class LocalCopiesTests : IDisposable
{
    private readonly TempDir _dir = new();
    public void Dispose() => _dir.Dispose();

    [Fact]
    public void Keeps_copies_for_the_Kathmandu_day_and_deletes_earlier_days()
    {
        // 18:00 UTC on 12 Dec is 23:45 in Kathmandu; 18:20 UTC is already 13 Dec there.
        var clock = new FixedClock(new DateTimeOffset(2026, 12, 12, 18, 0, 0, TimeSpan.Zero));
        var copies = new LocalCopies(_dir.Path, NoProtection.Instance, clock);
        Assert.Equal("2026-12-12", copies.Today);
        copies.Save("a", Files.Pdf);
        Assert.Equal(Files.Pdf, copies.Load("a"));

        clock.Now = clock.Now.AddMinutes(20);
        Assert.Equal("2026-12-13", copies.Today);
        Assert.Null(copies.Load("a")); // reprints are same-day only
        Assert.Equal(1, copies.DeleteOldDays());
        Assert.False(Directory.Exists(Path.Combine(_dir.Path, "2026-12-12")));
    }

    [Fact]
    public void Stores_copies_through_the_protector()
    {
        var copies = new LocalCopies(_dir.Path, new XorProtector(), new FixedClock(DateTimeOffset.UtcNow));
        copies.Save("a", Files.Pdf);
        var onDisk = File.ReadAllBytes(Directory.GetFiles(Path.Combine(_dir.Path, copies.Today)).Single());
        Assert.NotEqual(Files.Pdf, onDisk);
        Assert.Equal(Files.Pdf, copies.Load("a"));
    }

    [Fact]
    public void Refuses_a_job_id_that_could_escape_the_folder()
    {
        var copies = new LocalCopies(_dir.Path, NoProtection.Instance);
        copies.Save("../../etc/passwd", Files.Pdf); // reduced to "etcpasswd" inside the day folder
        Assert.Empty(Directory.GetFiles(_dir.Path));
        Assert.Throws<ArgumentException>(() => copies.Save("../..", Files.Pdf));
    }

    private sealed class XorProtector : IDataProtector
    {
        public byte[] Protect(byte[] data) => data.Select(b => (byte)(b ^ 0x5A)).ToArray();
        public byte[] Unprotect(byte[] data) => Protect(data);
    }
}

public sealed class AgentStoreTests : IDisposable
{
    private readonly TempDir _dir = new();
    public void Dispose() => _dir.Dispose();

    [Fact]
    public async Task Pairing_saves_the_shop_and_the_token_and_keeps_earlier_printer_choices()
    {
        var server = new FakeServer
        {
            Route = (req, body) =>
            {
                Assert.Equal("/api/agent/pair", req.RequestUri!.AbsolutePath);
                Assert.Null(req.Headers.Authorization);
                Assert.Contains("\"code\":\"123456\"", body);
                return FakeServer.Reply(201, new { token = "secret-token", agentId = "agent-1", shop = new { id = "shop-1", name = "Sharma Photocopy" } });
            },
        };
        var store = new AgentStore(_dir.Path, NoProtection.Instance);
        store.Save(new AgentConfig { Origin = "http://old", AgentId = "x", Token = store.ProtectToken("old"), Settings = new AgentSettings { BwPrinter = "HP", AutoPrint = false } });

        var config = await store.PairAsync(new HttpClient(server), new Uri("https://print.example/some/path"), " 123456 ", "Counter PC", "1.0");

        Assert.Equal("https://print.example", config.Origin);
        Assert.Equal("Sharma Photocopy", store.Load()!.ShopName);
        Assert.Equal("secret-token", store.TokenOf(store.Load()!));
        Assert.Equal("HP", config.Settings.BwPrinter);
        Assert.False(config.Settings.AutoPrint);
    }

    [Fact]
    public async Task A_wrong_code_gives_the_servers_sentence()
    {
        var server = new FakeServer { Route = (_, _) => FakeServer.Reply(400, new { message = "This code is wrong or has expired. Make a new one on the dashboard." }) };
        var store = new AgentStore(_dir.Path, NoProtection.Instance);
        var e = await Assert.ThrowsAsync<ApiException>(() => store.PairAsync(new HttpClient(server), new Uri("https://print.example"), "000000", "PC", "1.0"));
        Assert.Equal(400, e.Status);
        Assert.StartsWith("This code is wrong", e.Message);
        Assert.Null(store.Load());
    }

    [Fact]
    public void Reads_validation_messages_given_as_a_list()
    {
        Assert.Equal("a b", ApiClient.MessageOf("""{"message":["a","b"]}"""));
        Assert.Null(ApiClient.MessageOf("<html>"));
    }
}
