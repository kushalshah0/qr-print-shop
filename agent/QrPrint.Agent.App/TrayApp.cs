using System.Diagnostics;

namespace QrPrint.Agent.App;

/// <summary>
/// Lives in the tray. The icon's dot is the connection: cyan connected, yellow reconnecting,
/// magenta not paired or removed. A balloon tells the counter when a print fails or waits for Print.
/// </summary>
internal sealed class TrayApp : ApplicationContext
{
    private readonly AgentHost _host;
    private readonly NotifyIcon _tray;
    private readonly MainWindow _main;
    private readonly ToolStripMenuItem _autoPrint;
    private readonly Dictionary<Color, Icon> _icons = new();
    private bool _quitting;

    public TrayApp(bool minimized)
    {
        var ui = SynchronizationContext.Current ?? throw new InvalidOperationException("Install the WinForms context first (Program.Main).");
        _host = new AgentHost(ui);
        _main = new MainWindow(_host);
        _main.OpenSettings += OpenSettings;
        _main.OpenLogs += OpenLogs;

        _autoPrint = new ToolStripMenuItem(Strings.TrayAutoPrint) { CheckOnClick = true };
        _autoPrint.Click += async (_, _) =>
        {
            if (_host.Config is { } c) await _host.UpdateSettingsAsync(c.Settings with { AutoPrint = _autoPrint.Checked });
        };
        var menu = new ContextMenuStrip();
        menu.Items.Add(new ToolStripMenuItem(Strings.TrayOpen, null, (_, _) => ShowMain()) { Font = new Font(menu.Font, FontStyle.Bold) });
        menu.Items.Add(_autoPrint);
        menu.Items.Add(Strings.TraySettings, null, (_, _) => OpenSettings());
        menu.Items.Add(Strings.TrayLogs, null, (_, _) => OpenLogs());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Strings.TrayQuit, null, (_, _) => Quit());

        _tray = new NotifyIcon { ContextMenuStrip = menu, Visible = true, Text = Strings.AppName };
        _tray.DoubleClick += (_, _) => ShowMain();
        _tray.BalloonTipClicked += (_, _) => ShowMain();

        _host.Changed += Refresh;
        _host.JobChanged += OnJob;
        _host.Removed += () => AskToPair(Strings.Removed + ". " + Strings.PairHelp);
        Refresh();

        // Runs once the message loop is up: quitting from the pairing dialog before
        // Application.Run would leave an invisible process behind.
        ui.Post(_ => Begin(minimized), null);
    }

    private void Begin(bool minimized)
    {
        if (_host.Paired)
        {
            _ = Quietly(Startup.RefreshAsync());
            _host.Start();
            if (!minimized) ShowMain();
        }
        else
        {
            AskToPair();
        }
    }

    private void Refresh()
    {
        var color = _host.Paired ? Theme.For(_host.State) : Theme.Magenta;
        if (!_icons.TryGetValue(color, out var icon)) _icons[color] = icon = Theme.TrayIcon(color);
        _tray.Icon = icon;
        var status = !_host.Paired ? Strings.NotPaired : _host.State switch
        {
            ConnectionState.Online => Strings.Online,
            ConnectionState.Offline => Strings.Offline,
            _ => Strings.Connecting,
        };
        var text = $"{Strings.AppName}: {status}";
        _tray.Text = text.Length > 63 ? text[..63] : text; // Windows limit
        _autoPrint.Enabled = _host.Paired;
        _autoPrint.Checked = _host.Config?.Settings.AutoPrint ?? true;
        _main.RefreshStatus();
    }

    private void OnJob(JobView view)
    {
        _main.ShowJob(view);
        if (view.State == JobState.Failed)
            _tray.ShowBalloonTip(10_000, $"{Strings.BalloonFailed}: {view.Job.PickupCode}", $"{view.Job.FileName}\n{view.Message}", ToolTipIcon.Warning);
        else if (view.State == JobState.WaitingForApproval)
            _tray.ShowBalloonTip(5_000, $"{view.Job.PickupCode}: {Strings.BalloonWaiting}", view.Job.FileName, ToolTipIcon.Info);
    }

    private void AskToPair(string? message = null)
    {
        using var pair = new PairWindow(_host, message);
        if (pair.ShowDialog() == DialogResult.OK)
        {
            // A shop PC should come back after a restart without anyone touching it.
            _ = Quietly(Startup.SetAsync(true));
            ShowMain();
        }
        else if (!_host.Paired)
        {
            Quit(confirm: false); // nothing to do without a shop
        }
    }

    /// <summary>Starting with Windows is a convenience: if Windows refuses, log it and keep printing.</summary>
    private async Task Quietly(Task startup)
    {
        try
        {
            await startup;
        }
        catch (Exception e)
        {
            _host.Log.Write($"Start with Windows: {e.Message}");
        }
    }

    private void ShowMain()
    {
        _main.Show();
        if (_main.WindowState == FormWindowState.Minimized) _main.WindowState = FormWindowState.Normal;
        _main.Activate();
    }

    private void OpenSettings()
    {
        using var settings = new SettingsWindow(_host);
        var result = _main.Visible ? settings.ShowDialog(_main) : settings.ShowDialog();
        if (result == DialogResult.Abort) AskToPair(); // pairing removed
    }

    private void OpenLogs()
    {
        Directory.CreateDirectory(_host.Log.Dir);
        Process.Start(new ProcessStartInfo("explorer.exe", $"\"{Startup.RealPath(_host.Log.Dir)}\"") { UseShellExecute = true });
    }

    private async void Quit(bool confirm = true)
    {
        if (_quitting) return;
        if (confirm && _host.Paired && MessageBox.Show(Strings.QuitConfirm, Strings.AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        _quitting = true;
        _tray.Visible = false;
        await _host.DisposeAsync();
        _main.Dispose();
        _tray.Dispose();
        foreach (var icon in _icons.Values) icon.Dispose();
        ExitThread();
    }
}
