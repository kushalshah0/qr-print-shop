namespace QrPrint.Agent.App;

/// <summary>Type the dashboard's 6-digit "Add PC" code. The server address hides behind a link: shops never need it.</summary>
internal sealed class PairWindow : Form
{
    private readonly AgentHost _host;
    private readonly TextBox _code = new() { MaxLength = 6, Font = new Font("Segoe UI Semibold", 20f), Width = 170, TextAlign = HorizontalAlignment.Center };
    private readonly TextBox _name = new() { Width = 300, Text = Environment.MachineName };
    private readonly TextBox _server = new() { Width = 300, Visible = false };
    private readonly Label _serverLabel = new() { Text = Strings.PairServer, AutoSize = true, Visible = false, ForeColor = Theme.Graphite };
    private readonly Label _error = new() { AutoSize = true, MaximumSize = new Size(380, 0), ForeColor = Theme.Magenta, Font = Theme.Body };
    private readonly Button _pair = new() { Text = Strings.PairButton };

    public PairWindow(AgentHost host, string? message = null)
    {
        _host = host;
        Text = Strings.AppName;
        Icon = Theme.TrayIcon(Theme.Magenta);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        BackColor = Theme.Sheet;
        ForeColor = Theme.Toner;
        Font = Theme.Body;
        Padding = new Padding(24);

        _server.Text = host.Config?.Origin ?? AgentHost.DefaultServer.ToString().TrimEnd('/');
        _code.KeyPress += (_, e) => e.Handled = !char.IsDigit(e.KeyChar) && !char.IsControl(e.KeyChar);
        _code.TextChanged += (_, _) => _error.Text = "";
        Theme.Style(_pair, primary: true);
        _pair.Click += async (_, _) => await PairAsync();
        AcceptButton = _pair;

        var changeServer = new LinkLabel { Text = Strings.PairChangeServer, AutoSize = true, LinkColor = Theme.Cyan, Font = Theme.Small };
        changeServer.LinkClicked += (_, _) => { _server.Visible = _serverLabel.Visible = true; changeServer.Visible = false; };

        var layout = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Dock = DockStyle.Fill };
        layout.Controls.AddRange(
        [
            new Label { Text = Strings.PairTitle, Font = Theme.Heading, AutoSize = true, Margin = new Padding(0, 0, 0, 8) },
            new Label { Text = Strings.PairHelp, AutoSize = true, MaximumSize = new Size(380, 0), ForeColor = Theme.Graphite, Margin = new Padding(0, 0, 0, 16) },
            new Label { Text = Strings.PairCode, AutoSize = true, Font = Theme.Strong },
            _code,
            new Label { Text = Strings.PairName, AutoSize = true, Font = Theme.Strong, Margin = new Padding(0, 12, 0, 0) },
            _name,
            _serverLabel,
            _server,
            changeServer,
            _error,
            _pair,
        ]);
        _error.Margin = new Padding(0, 12, 0, 0);
        _pair.Margin = new Padding(0, 16, 0, 0);
        if (message is not null) _error.Text = message;
        Controls.Add(layout);
        Shown += (_, _) => _code.Focus();
    }

    private async Task PairAsync()
    {
        var code = _code.Text.Trim();
        var name = _name.Text.Trim();
        if (code.Length != 6) { Fail(Strings.PairCodeInvalid, _code); return; }
        if (name.Length == 0) { Fail(Strings.PairNameMissing, _name); return; }
        if (!Uri.TryCreate(_server.Text.Trim(), UriKind.Absolute, out var server) || server.Scheme is not ("https" or "http"))
        {
            _server.Visible = _serverLabel.Visible = true;
            Fail(Strings.PairServerInvalid, _server);
            return;
        }

        _pair.Enabled = false;
        _pair.Text = Strings.PairWorking;
        _error.Text = "";
        try
        {
            await _host.PairAsync(server, code, name);
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (ApiException e)
        {
            Fail(e.Message, _code); // the server's own sentence, e.g. "This code is wrong or has expired."
        }
        finally
        {
            _pair.Enabled = true;
            _pair.Text = Strings.PairButton;
        }
    }

    private void Fail(string message, Control focus)
    {
        _error.Text = message;
        focus.Focus();
    }
}
