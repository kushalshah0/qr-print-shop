namespace QrPrint.Agent.App;

internal static class Program
{
    /// <summary>QrPrintAgent.exe [--minimized]   (--minimized: started with Windows, stay in the tray)</summary>
    [STAThread]
    private static void Main(string[] args)
    {
        // One agent per Windows user: two would claim jobs against each other.
        using var single = new Mutex(initiallyOwned: true, @"Local\QrPrint.Agent", out var first);
        if (!first)
        {
            MessageBox.Show("QR Print is already running. Look for its icon next to the clock.", Strings.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        ApplicationConfiguration.Initialize();
        // Installed before anything is built, so the agent's background events reach this thread.
        SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
        Application.Run(new TrayApp(minimized: args.Contains("--minimized") || Startup.LaunchedAtSignIn()));
    }
}
