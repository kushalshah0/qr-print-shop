using System.Text.Json;
using System.Text.Json.Serialization;

namespace QrPrint.Agent;

/// <summary>JSON as the API speaks it: camelCase, nulls left out.</summary>
public static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>For files a person may open (the config).</summary>
    public static readonly JsonSerializerOptions Indented = new(Options) { WriteIndented = true };
}

/// <summary>One order file to print, as the server sends it (packages/shared/src/agent.ts AgentJob).</summary>
public sealed record AgentJob
{
    public required string Id { get; init; }
    public string OrderId { get; init; } = "";
    public string PickupCode { get; init; } = "";
    public string FileName { get; init; } = "";
    /// <summary>"pdf" or "photo".</summary>
    public string Kind { get; init; } = "pdf";
    public string ContentType { get; init; } = "application/pdf";
    public int PageCount { get; init; }
    /// <summary>SumatraPDF page list such as "1-3,5", or null for every page.</summary>
    public string? Pages { get; init; }
    public int Copies { get; init; } = 1;
    /// <summary>"bw" or "color".</summary>
    public string ColorMode { get; init; } = "bw";
    public string Sides { get; init; } = "single";
    public string PaperSize { get; init; } = "A4";
    /// <summary>The installed printer the server chose.</summary>
    public string? Printer { get; init; }
    /// <summary>SumatraPDF -print-settings for that printer, built by the server.</summary>
    public string? PrintSettings { get; init; }
    /// <summary>False once the server deleted the file: print the copy saved on this PC.</summary>
    public bool FileAvailable { get; init; } = true;
    public bool Reprint { get; init; }
    public string? ReleasedAt { get; init; }

    /// <summary>"K7-42 notes.pdf" for logs and the job list.</summary>
    public string Label => $"{PickupCode} {FileName}";
}

/// <param name="PaperSizes">A4, A3, Legal as the driver lists them; null when the driver doesn't say (the server then allows any size).</param>
public sealed record PrinterInfo(string Name, bool IsDefault = false, bool SupportsDuplex = false, bool SupportsColor = false, IReadOnlyList<string>? PaperSizes = null);

/// <summary>Chosen on this PC. The dashboard's printer roles, when set, take precedence on the server.</summary>
public sealed record AgentSettings
{
    public string? BwPrinter { get; init; }
    public string? ColorPrinter { get; init; }
    public bool AutoPrint { get; init; } = true;
}

public sealed record PairShop(string Id, string Name);
public sealed record PairResult(string Token, string AgentId, PairShop? Shop);

/// <summary>The server's answer to a status report. For "sent" (the claim) it names the printer to use now.</summary>
public sealed record StatusAnswer(bool Ok, string? Status, string? Printer, string? PrintSettings, bool Ignored);

public sealed record FileLink(string Url, string? ContentType, long? SizeBytes, string? FileName);

/// <summary>A status report: sent, printing, done or failed.</summary>
public sealed record StatusUpdate(string Event, string? Message = null, string? At = null, string? Printer = null);

public static class StatusEvents
{
    public const string Sent = "sent";
    public const string Printing = "printing";
    public const string Done = "done";
    public const string Failed = "failed";
}
