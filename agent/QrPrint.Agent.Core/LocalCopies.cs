namespace QrPrint.Agent;

/// <summary>
/// Same-day copies of printed files, for reprints after the server deleted its copy.
/// Kept encrypted under a folder per Kathmandu day; earlier days are deleted.
/// </summary>
public sealed class LocalCopies(string root, IDataProtector protector, TimeProvider? clock = null)
{
    /// <summary>Nepal has no daylight saving: always UTC+05:45.</summary>
    private static readonly TimeSpan Kathmandu = new(5, 45, 0);
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public string Today => _clock.GetUtcNow().ToOffset(Kathmandu).ToString("yyyy-MM-dd");

    private string DayDir => Path.Combine(root, Today);
    private string PathOf(string jobId) => Path.Combine(DayDir, SafeName(jobId));

    public void Save(string jobId, byte[] bytes)
    {
        Directory.CreateDirectory(DayDir);
        var target = PathOf(jobId);
        var temp = target + ".tmp";
        File.WriteAllBytes(temp, protector.Protect(bytes));
        File.Move(temp, target, overwrite: true);
    }

    /// <summary>Today's copy, or null.</summary>
    public byte[]? Load(string jobId)
    {
        var path = PathOf(jobId);
        return File.Exists(path) ? protector.Unprotect(File.ReadAllBytes(path)) : null;
    }

    /// <summary>Deletes copies from earlier days. Returns how many files went.</summary>
    public int DeleteOldDays()
    {
        if (!Directory.Exists(root)) return 0;
        var removed = 0;
        foreach (var dir in Directory.GetDirectories(root))
        {
            if (Path.GetFileName(dir) == Today) continue;
            removed += Directory.GetFiles(dir).Length;
            Directory.Delete(dir, recursive: true);
        }
        return removed;
    }

    /// <summary>
    /// Writes a plain copy for the printer program, which can't read the encrypted one.
    /// The caller deletes it right after printing.
    /// </summary>
    public string WritePlainCopy(string jobId, byte[] bytes, string contentType)
    {
        var dir = Path.Combine(root, "printing");
        Directory.CreateDirectory(dir);
        var ext = contentType switch { "image/jpeg" => ".jpg", "image/png" => ".png", _ => ".pdf" };
        var path = Path.Combine(dir, SafeName(jobId) + ext);
        File.WriteAllBytes(path, bytes);
        return path;
    }

    /// <summary>Plain copies left behind by a crash mid-print.</summary>
    public void DeletePlainCopies()
    {
        var dir = Path.Combine(root, "printing");
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
    }

    private static string SafeName(string id) =>
        string.Concat(id.Where(c => char.IsAsciiLetterOrDigit(c) || c == '-')) is { Length: > 0 } s ? s : throw new ArgumentException("bad job id");
}
