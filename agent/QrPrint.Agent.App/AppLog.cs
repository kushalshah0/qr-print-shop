using Microsoft.Win32;

namespace QrPrint.Agent.App;

/// <summary>A daily log file under the data folder, kept 14 days. File names and codes only, never contents.</summary>
internal sealed class AppLog(string dir)
{
    private static readonly TimeSpan Keep = TimeSpan.FromDays(14);
    private readonly object _gate = new();
    public string Dir { get; } = dir;

    public void Write(string message)
    {
        var now = DateTime.Now;
        lock (_gate)
        {
            try
            {
                Directory.CreateDirectory(Dir);
                File.AppendAllText(Path.Combine(Dir, $"agent-{now:yyyy-MM-dd}.log"), $"{now:HH:mm:ss} {message}{Environment.NewLine}");
            }
            catch (IOException)
            {
                // A full or locked disk must not stop printing.
            }
        }
    }

    public void DeleteOld()
    {
        if (!Directory.Exists(Dir)) return;
        foreach (var f in Directory.GetFiles(Dir, "agent-*.log"))
            if (DateTime.Now - File.GetLastWriteTime(f) > Keep) File.Delete(f);
    }
}

/// <summary>"Start QR Print when Windows starts": a Run entry for the current user (no admin rights needed).</summary>
internal static class Startup
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "QR Print Agent";

    private static string Command => $"\"{Environment.ProcessPath}\" --minimized";

    public static bool Enabled
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(Name) is string;
        }
        set
        {
            using var key = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) key.SetValue(Name, Command);
            else key.DeleteValue(Name, throwOnMissingValue: false);
        }
    }

    /// <summary>The app moved (reinstalled elsewhere): point the entry at this copy.</summary>
    public static void Refresh()
    {
        if (Enabled) Enabled = true;
    }
}
