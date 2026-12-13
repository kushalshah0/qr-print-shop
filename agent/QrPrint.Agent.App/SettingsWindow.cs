namespace QrPrint.Agent.App;

/// <summary>B/W and colour printers, auto-print, start with Windows, remove pairing.</summary>
internal sealed class SettingsWindow : Form
{
    private readonly AgentHost _host;
    private readonly ComboBox _bw = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 340 };
    private readonly ComboBox _colour = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 340 };
    private readonly CheckBox _autoPrint = new() { Text = Strings.SettingsAutoPrint, AutoSize = true };
    private readonly CheckBox _startup = new() { Text = Strings.SettingsStartup, AutoSize = true };

    public SettingsWindow(AgentHost host)
    {
        _host = host;
        Text = Strings.SettingsTitle;
        Icon = Theme.TrayIcon(Theme.For(host.State));
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterParent;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        BackColor = Theme.Sheet;
        ForeColor = Theme.Toner;
        Font = Theme.Body;
        Padding = new Padding(24);

        var settings = host.Config?.Settings ?? new AgentSettings();
        var names = host.Printers().Select(p => p.Name).ToList();
        Fill(_bw, names, settings.BwPrinter);
        Fill(_colour, names, settings.ColorPrinter);
        _autoPrint.Checked = settings.AutoPrint;
        _startup.Enabled = false; // until Windows answers
        Load += async (_, _) =>
        {
            _startup.Checked = await Startup.EnabledAsync();
            _startup.Enabled = true;
        };

        var save = new Button { Text = Strings.Save };
        var cancel = new Button { Text = Strings.Cancel, DialogResult = DialogResult.Cancel };
        var unpair = new Button { Text = Strings.SettingsUnpair, Enabled = host.Paired };
        Theme.Style(save, primary: true);
        Theme.Style(cancel);
        Theme.Style(unpair);
        unpair.ForeColor = Theme.Magenta;
        AcceptButton = save;
        CancelButton = cancel;

        save.Click += async (_, _) =>
        {
            if (_startup.Enabled && !await Startup.SetAsync(_startup.Checked))
                MessageBox.Show(this, Strings.SettingsStartupBlocked, Strings.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            await _host.UpdateSettingsAsync(settings with
            {
                BwPrinter = Chosen(_bw),
                ColorPrinter = Chosen(_colour),
                AutoPrint = _autoPrint.Checked,
            });
            DialogResult = DialogResult.OK;
            Close();
        };
        unpair.Click += async (_, _) =>
        {
            if (MessageBox.Show(this, Strings.SettingsUnpairConfirm, Strings.AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            await _host.UnpairAsync();
            DialogResult = DialogResult.Abort;
            Close();
        };

        var buttons = new FlowLayoutPanel { AutoSize = true, Margin = new Padding(0, 20, 0, 0) };
        buttons.Controls.AddRange([save, cancel, unpair]);
        var layout = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false };
        layout.Controls.AddRange(
        [
            Label(Strings.SettingsBw), _bw,
            Label(Strings.SettingsColour), _colour,
            new Label { Text = Strings.SettingsRolesHint, AutoSize = true, MaximumSize = new Size(360, 0), ForeColor = Theme.Graphite, Font = Theme.Small, Margin = new Padding(0, 6, 0, 12) },
            _autoPrint,
            _startup,
            buttons,
        ]);
        Controls.Add(layout);
    }

    private static Label Label(string text) => new() { Text = text, AutoSize = true, Font = Theme.Strong, Margin = new Padding(0, 8, 0, 2) };

    private static void Fill(ComboBox box, List<string> printers, string? selected)
    {
        box.Items.Add(Strings.SettingsNone);
        foreach (var p in printers) box.Items.Add(p);
        // A saved printer that's gone (unplugged, renamed) still shows, so saving doesn't silently drop it.
        if (selected is not null && !printers.Contains(selected)) box.Items.Add(selected);
        box.SelectedItem = selected ?? Strings.SettingsNone;
    }

    private static string? Chosen(ComboBox box) => box.SelectedItem is string s && s != Strings.SettingsNone ? s : null;
}
