using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace QrPrint.Agent;

/// <summary>
/// An API call that failed. <see cref="Status"/> is null when the server was not reached
/// (no internet, timeout): such calls are retried later, never treated as an answer.
/// </summary>
public sealed class ApiException(int? status, string message) : Exception(message)
{
    public int? Status { get; } = status;
    /// <summary>No answer, or a server error: try again later.</summary>
    public bool IsRetryable => Status is null or >= 500;
}

/// <summary>
/// The agent's REST calls. Every call times out (15 s, downloads 60 s): R2 and the network
/// occasionally hang a request forever, and a hung call would block the print queue.
/// </summary>
public sealed class ApiClient
{
    public static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(15);
    public static readonly TimeSpan DownloadTimeout = TimeSpan.FromSeconds(60);

    private readonly HttpClient _http;
    private readonly Uri _api;
    private readonly string? _token;

    /// <param name="origin">The site, e.g. https://print.kushal.eu.cc (the API is under /api).</param>
    public ApiClient(HttpClient http, Uri origin, string? token)
    {
        _http = http;
        _api = new Uri(origin, "/api/");
        _token = token;
    }

    public Task<PairResult> PairAsync(string code, string deviceName, string version, CancellationToken ct = default) =>
        SendAsync<PairResult>(HttpMethod.Post, "agent/pair", new { code, deviceName, version }, ct);

    public Task<List<AgentJob>> PendingAsync(CancellationToken ct = default) =>
        SendAsync<List<AgentJob>>(HttpMethod.Get, "agent/jobs/pending", null, ct);

    public Task<FileLink> FileLinkAsync(string jobId, CancellationToken ct = default) =>
        SendAsync<FileLink>(HttpMethod.Get, $"agent/jobs/{Uri.EscapeDataString(jobId)}/file", null, ct);

    public Task<StatusAnswer> ReportAsync(string jobId, StatusUpdate update, CancellationToken ct = default) =>
        SendAsync<StatusAnswer>(HttpMethod.Post, $"agent/jobs/{Uri.EscapeDataString(jobId)}/status", update, ct);

    /// <summary>Downloads a signed R2 link. The device token is not sent there.</summary>
    public async Task<byte[]> DownloadAsync(string url, CancellationToken ct = default)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(DownloadTimeout);
        try
        {
            using var res = await _http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (!res.IsSuccessStatusCode) throw new ApiException((int)res.StatusCode, $"Download failed ({(int)res.StatusCode}).");
            return await res.Content.ReadAsByteArrayAsync(cts.Token);
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw new ApiException(null, "The download did not finish. Check the internet connection.");
        }
    }

    private async Task<T> SendAsync<T>(HttpMethod method, string path, object? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, new Uri(_api, path));
        if (_token is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
        if (body is not null) req.Content = JsonContent.Create(body, body.GetType(), options: Json.Options);

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(CallTimeout);
        HttpResponseMessage res;
        try
        {
            res = await _http.SendAsync(req, cts.Token);
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw new ApiException(null, "The server could not be reached. Check the internet connection.");
        }

        using (res)
        {
            var text = await res.Content.ReadAsStringAsync(ct);
            if (!res.IsSuccessStatusCode) throw new ApiException((int)res.StatusCode, MessageOf(text) ?? $"The server answered {(int)res.StatusCode}.");
            try
            {
                return JsonSerializer.Deserialize<T>(text, Json.Options) ?? throw new JsonException("empty body");
            }
            catch (JsonException)
            {
                throw new ApiException((int)res.StatusCode, "The server sent an answer this version can't read. Update the app.");
            }
        }
    }

    /// <summary>The API's { message } (a string, or a list from validation).</summary>
    internal static string? MessageOf(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object || !doc.RootElement.TryGetProperty("message", out var m)) return null;
            return m.ValueKind switch
            {
                JsonValueKind.String => m.GetString(),
                JsonValueKind.Array => string.Join(" ", m.EnumerateArray().Select(x => x.ToString())),
                _ => null,
            };
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
