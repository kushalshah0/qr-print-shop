namespace QrPrint.Agent.App;

/// <summary>
/// Status at the top (shop, connection, printers), today's jobs below, one row per file,
/// updated in place. Closing it hides it: the agent keeps printing from the tray.
/// File names and pickup codes only, never previews (plan.md: staff see metadata only).
/// </summary>
internal sealed class MainWindow : Form
{
    private const int MaxRows = 300;
    private readonly AgentHost _host;
    private readonly Panel _dot = new() { Size = new Size(12, 12), Margin = new Padding(0, 7, 8, 0) };
    private readonly Label _status = new() { AutoSize = true, Font = Theme.Strong };
    private readonly Label _shop = new() { AutoSize = true, Font = Theme.Heading };
    private readonly Label _printers = new() { AutoSize = true, ForeColor = Theme.Graphite };
    private readonly ListView _jobs = new()
    {
        View = View.Details, FullRowSelect = true, MultiSelect = true, HeaderStyle = ColumnHeaderStyle.Nonclickable,
        Dock = DockStyle.Fill, BorderStyle = BorderStyle.None, Font = Theme.Body,
    };
    private readonly Label _empty = new() { Text = Strings.NoJobsYet, AutoSize = true, ForeColor = Theme.Graphite, Margin = new Padding(0, 8, 0, 8) };
    private readonly Button _print = new() { Text = Strings.PrintSelected, Enabled = false };
    private readonly Dictionary<string, ListViewItem> _rows = new();

    public MainWindow(AgentHost host)
    {
        _host = host;
        Text = Strings.AppName;
        Icon = Theme.TrayIcon(Theme.For(host.State));
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Size = new Size(860, 520);
        MinimumSize = new Size(600, 360);
        BackColor = Theme.Paper;
        ForeColor = Theme.Toner;
        Font = Theme.Body;

        _dot.Paint += (_, e) =>
        {
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using var b = new SolidBrush(Theme.For(_host.State));
            e.Graphics.FillEllipse(b, 0, 0, _dot.Width - 1, _dot.Height - 1);
        };

        _jobs.Columns.Add(Strings.ColTime, 70);
        _jobs.Columns.Add(Strings.ColCode, 70);
        _jobs.Columns.Add(Strings.ColFile, 230);
        _jobs.Columns.Add(Strings.ColStatus, 130);
        _jobs.Columns.Add(Strings.ColDetails, 320);
        _jobs.SelectedIndexChanged += (_, _) => _print.Enabled = SelectedHeld().Any();
        _jobs.DoubleClick += (_, _) => PrintSelected();

        Theme.Style(_print, primary: true);
        _print.Click += (_, _) => PrintSelected();
        var settings = new Button { Text = Strings.TraySettings };
        var logs = new Button { Text = Strings.TrayLogs };
        Theme.Style(settings);
        Theme.Style(logs);
        settings.Click += (_, _) => OpenSettings?.Invoke();
        logs.Click += (_, _) => OpenLogs?.Invoke();

        var statusRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 4, 0, 0) };
        statusRow.Controls.AddRange([_dot, _status]);
        var header = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Dock = DockStyle.Top, BackColor = Theme.Sheet, Padding = new Padding(20, 16, 20, 14) };
        header.Controls.AddRange([_shop, statusRow, _printers]);

        var jobsTitle = new Label { Text = Strings.JobsHeader, Font = Theme.Strong, AutoSize = true, Dock = DockStyle.Top, Padding = new Padding(0, 0, 0, 6) };
        var jobsPanel = new Panel { Dock = DockStyle.Fill, Padding = new Padding(20, 14, 20, 8) };
        _empty.Dock = DockStyle.Top;
        jobsPanel.Controls.Add(_jobs);
        jobsPanel.Controls.Add(_empty);
        jobsPanel.Controls.Add(jobsTitle);

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(16, 4, 16, 14) };
        buttons.Controls.AddRange([_print, settings, logs]);

        Controls.Add(jobsPanel);
        Controls.Add(buttons);
        Controls.Add(header);

        FormClosing += (_, e) =>
        {
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true; // keep printing in the tray
            Hide();
        };
        RefreshStatus();
    }

    public event Action? OpenSettings;
    public event Action? OpenLogs;

    public void RefreshStatus()
    {
        var config = _host.Config;
        _shop.Text = config is null ? Strings.AppName : $"{config.ShopName} · {config.DeviceName}";
        _status.Text = !_host.Paired ? Strings.NotPaired : _host.State switch
        {
            ConnectionState.Online => $"{Strings.Online} to {new Uri(config!.Origin).Host}",
            ConnectionState.Offline => Strings.Offline,
            ConnectionState.Removed => Strings.Removed,
            _ => Strings.Connecting,
        };
        _status.ForeColor = _host.State == ConnectionState.Removed || !_host.Paired ? Theme.Magenta : Theme.Toner;
        var s = config?.Settings ?? new AgentSettings();
        _printers.Text = $"{Strings.BwLabel}: {s.BwPrinter ?? Strings.NotChosen}    {Strings.ColourLabel}: {s.ColorPrinter ?? Strings.NotChosen}    {(s.AutoPrint ? Strings.AutoPrintOn : Strings.AutoPrintOff)}";
        Icon = Theme.TrayIcon(Theme.For(_host.State));
        _dot.Invalidate();
    }

    public void ShowJob(JobView view)
    {
        if (view.State is JobState.Claiming) return; // too brief to be worth a flicker
        if (!_rows.TryGetValue(view.Job.Id, out var row))
        {
            row = new ListViewItem(["", view.Job.PickupCode, view.Job.FileName, "", ""]) { Tag = view.Job };
            _rows[view.Job.Id] = row;
            _jobs.Items.Insert(0, row);
            while (_jobs.Items.Count > MaxRows)
            {
                var last = _jobs.Items[^1];
                _rows.Remove(((AgentJob)last.Tag!).Id);
                _jobs.Items.Remove(last);
            }
        }
        row.SubItems[0].Text = view.At.ToLocalTime().ToString("HH:mm");
        row.SubItems[3].Text = Strings.State(view.State);
        row.SubItems[4].Text = view.Message ?? "";
        row.ForeColor = Theme.For(view.State);
        row.Font = view.State == JobState.WaitingForApproval ? Theme.Strong : Theme.Body;
        _empty.Visible = _jobs.Items.Count == 0;
        _print.Enabled = SelectedHeld().Any();
    }

    private IEnumerable<AgentJob> SelectedHeld()
    {
        var held = _host.Jobs?.Held.Select(j => j.Id).ToHashSet() ?? [];
        return _jobs.SelectedItems.Cast<ListViewItem>().Select(i => (AgentJob)i.Tag!).Where(j => held.Contains(j.Id));
    }

    private void PrintSelected()
    {
        foreach (var job in SelectedHeld().ToList()) _host.Jobs?.Approve(job.Id);
        _print.Enabled = false;
    }
}
