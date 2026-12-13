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

/// <summary>
/// "Start QR Print when Windows starts". The zip install uses a Run entry for the current user
/// (no admin rights needed). The Store (MSIX) install can't: its registry writes stay inside the
/// package, so it uses the startup task declared in Package.appxmanifest instead.
/// </summary>
internal static class Startup
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "QR Print Agent";
    private const string TaskId = "QrPrintAgentStartup"; // Package.appxmanifest: desktop:StartupTask TaskId

    private static string Command => $"\"{Environment.ProcessPath}\" --minimized";

    /// <summary>Running from the MSIX package (Microsoft Store install).</summary>
    public static bool Packaged { get; } = DetectPackaged();

    /// <summary>Windows started this copy at sign-in (MSIX startup tasks can't pass --minimized).</summary>
    public static bool LaunchedAtSignIn()
    {
        if (!Packaged) return false;
        try
        {
            return global::Windows.ApplicationModel.AppInstance.GetActivatedEventArgs()?.Kind
                == global::Windows.ApplicationModel.Activation.ActivationKind.StartupTask;
        }
        catch (Exception)
        {
            return false;
        }
    }

    public static async Task<bool> EnabledAsync()
    {
        if (!Packaged)
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(Name) is string;
        }
        var task = await global::Windows.ApplicationModel.StartupTask.GetAsync(TaskId);
        return task.State is global::Windows.ApplicationModel.StartupTaskState.Enabled or global::Windows.ApplicationModel.StartupTaskState.EnabledByPolicy;
    }

    /// <summary>
    /// Turns starting with Windows on or off. Returns false when Windows keeps it off: the user
    /// switched QR Print off under Settings, Apps, Startup, and only they can switch it back on there.
    /// </summary>
    public static async Task<bool> SetAsync(bool on)
    {
        if (!Packaged)
        {
            using var key = Registry.CurrentUser.CreateSubKey(RunKey);
            if (on) key.SetValue(Name, Command);
            else key.DeleteValue(Name, throwOnMissingValue: false);
            return true;
        }
        var task = await global::Windows.ApplicationModel.StartupTask.GetAsync(TaskId);
        if (!on)
        {
            task.Disable();
            return true;
        }
        var state = await task.RequestEnableAsync();
        return state is global::Windows.ApplicationModel.StartupTaskState.Enabled or global::Windows.ApplicationModel.StartupTaskState.EnabledByPolicy;
    }

    /// <summary>The zip install moved (reinstalled elsewhere): point the Run entry at this copy.</summary>
    public static async Task RefreshAsync()
    {
        if (!Packaged && await EnabledAsync()) await SetAsync(true);
    }

    /// <summary>
    /// Where a folder under %LOCALAPPDATA% really is, for Explorer. The MSIX install's writes there
    /// land in the package's LocalCache\Local; the app sees them in place, Explorer (outside the package) doesn't.
    /// </summary>
    public static string RealPath(string dir)
    {
        if (!Packaged) return dir;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var relative = Path.GetRelativePath(local, dir);
        if (relative.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(relative)) return dir;
        try
        {
            var redirected = Path.Combine(global::Windows.Storage.ApplicationData.Current.LocalCacheFolder.Path, "Local", relative);
            return Directory.Exists(redirected) ? redirected : dir; // a folder from an earlier zip install stays where it was
        }
        catch (Exception)
        {
            return dir;
        }
    }

    private static bool DetectPackaged()
    {
        var length = 0;
        return GetCurrentPackageFullName(ref length, null) != AppModelErrorNoPackage;
    }

    private const int AppModelErrorNoPackage = 15700;

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern int GetCurrentPackageFullName(ref int length, char[]? name);
}
