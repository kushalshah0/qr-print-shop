using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json;

namespace QrPrint.Agent.Tests;

/// <summary>Stands in for the API and R2: routes requests to a function and records them.</summary>
sealed class FakeServer : HttpMessageHandler
{
    public readonly ConcurrentQueue<(string Method, string Path, string Body)> Requests = new();
    public Func<HttpRequestMessage, string, HttpResponseMessage> Route { get; set; } = (_, _) => Reply(404, new { message = "no route" });

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        var body = req.Content is null ? "" : await req.Content.ReadAsStringAsync(ct);
        Requests.Enqueue((req.Method.Method, req.RequestUri!.AbsolutePath, body));
        return Route(req, body);
    }

    /// <summary>Status reports sent, as "jobId:event".</summary>
    public List<string> Reports => Requests
        .Where(r => r.Method == "POST" && r.Path.EndsWith("/status"))
        .Select(r => $"{r.Path.Split('/')[^2]}:{JsonDocument.Parse(r.Body).RootElement.GetProperty("event").GetString()}")
        .ToList();

    public static HttpResponseMessage Reply(int status, object body) =>
        new((HttpStatusCode)status) { Content = new StringContent(JsonSerializer.Serialize(body, Json.Options), Encoding.UTF8, "application/json") };

    public static HttpResponseMessage Bytes(byte[] bytes) => new(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };

    /// <summary>The connection fails, as with no internet.</summary>
    public static HttpResponseMessage Offline() => throw new HttpRequestException("network down");
}

sealed class RecordingPrinters : IPrinterBackend
{
    public readonly ConcurrentQueue<PrintRequest> Printed = new();
    public readonly ConcurrentQueue<byte[]> Contents = new();
    public int FailNext;
    public List<PrinterInfo> Installed { get; } =
    [
        new("HP LaserJet M111w", IsDefault: true, SupportsDuplex: true),
        new("Epson EcoTank L3250", SupportsColor: true),
    ];

    public IReadOnlyList<PrinterInfo> ListPrinters() => Installed;

    public Task PrintAsync(PrintRequest request, CancellationToken ct)
    {
        Contents.Enqueue(File.ReadAllBytes(request.FilePath));
        if (FailNext > 0)
        {
            FailNext--;
            throw new PrintFailedException("Paper jam in tray 1");
        }
        Printed.Enqueue(request);
        return Task.CompletedTask;
    }
}

sealed class FixedClock(DateTimeOffset now) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = now;
    public override DateTimeOffset GetUtcNow() => Now;
}

sealed class TempDir : IDisposable
{
    public string Path { get; } = Directory.CreateTempSubdirectory("qrprint-test-").FullName;
    public void Dispose() => Directory.Delete(Path, recursive: true);
}

static class Wait
{
    public static async Task Until(Func<bool> condition, string what, int ms = 5000)
    {
        var until = DateTime.UtcNow.AddMilliseconds(ms);
        while (!condition())
        {
            if (DateTime.UtcNow > until) throw new TimeoutException($"Timed out waiting for: {what}");
            await Task.Delay(10);
        }
    }
}

static class Files
{
    public static readonly byte[] Pdf = Encoding.ASCII.GetBytes("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    public static readonly byte[] Png = [0x89, (byte)'P', (byte)'N', (byte)'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0];
}
