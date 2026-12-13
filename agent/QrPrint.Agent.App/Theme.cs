using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace QrPrint.Agent.App;

/// <summary>
/// The brand's "fresh print" tokens (plan.md). Cyan = working, yellow = waiting on someone,
/// magenta = needs the shop. Yellow never carries text (too little contrast on white).
/// </summary>
internal static class Theme
{
    public static readonly Color Paper = ColorTranslator.FromHtml("#F6F8F7");
    public static readonly Color Sheet = Color.White;
    public static readonly Color Toner = ColorTranslator.FromHtml("#17212B");
    public static readonly Color Graphite = ColorTranslator.FromHtml("#5D6B78");
    public static readonly Color Cyan = ColorTranslator.FromHtml("#0A7C8C");
    public static readonly Color Yellow = ColorTranslator.FromHtml("#E8B10E");
    public static readonly Color Magenta = ColorTranslator.FromHtml("#C2306B");
    public static readonly Color Rule = ColorTranslator.FromHtml("#DDE3E1");

    public static readonly Font Body = new("Segoe UI", 10f);
    public static readonly Font Small = new("Segoe UI", 9f);
    public static readonly Font Heading = new("Segoe UI Semibold", 14f);
    public static readonly Font Strong = new("Segoe UI Semibold", 10f);

    public static Color For(ConnectionState? s) => s switch
    {
        ConnectionState.Online => Cyan,
        ConnectionState.Connecting or ConnectionState.Offline => Yellow,
        _ => Magenta,
    };

    public static Color For(JobState s) => s switch
    {
        JobState.Failed => Magenta,
        JobState.Done => Cyan,
        JobState.Skipped => Graphite,
        _ => Toner,
    };

    public static void Style(Button b, bool primary = false)
    {
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderColor = primary ? Cyan : Rule;
        b.BackColor = primary ? Cyan : Sheet;
        b.ForeColor = primary ? Color.White : Toner;
        b.Font = primary ? Strong : Body;
        b.AutoSize = true;
        b.Padding = new Padding(10, 4, 10, 4);
        b.Cursor = Cursors.Hand;
    }

    /// <summary>
    /// Tray icon drawn in code: a sheet coming out of a printer slot, with a status dot.
    /// Drawn per state once; no image files to ship.
    /// </summary>
    public static Icon TrayIcon(Color dot)
    {
        using var bmp = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using var body = new SolidBrush(Toner);
            using var sheet = new SolidBrush(Color.White);
            using var edge = new Pen(Toner, 2f);
            g.FillRectangle(sheet, 8, 2, 16, 14);          // the sheet
            g.DrawRectangle(edge, 8, 2, 16, 14);
            g.FillRectangle(body, 3, 13, 26, 11);          // the printer
            g.FillRectangle(sheet, 8, 18, 16, 2);          // its slot
            using var dotBrush = new SolidBrush(dot);
            using var ring = new Pen(Color.White, 2f);
            g.FillEllipse(dotBrush, 18, 18, 13, 13);
            g.DrawEllipse(ring, 18, 18, 13, 13);
        }
        var handle = bmp.GetHicon();
        try
        {
            return (Icon)Icon.FromHandle(handle).Clone();
        }
        finally
        {
            DestroyIcon(handle);
        }
    }

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);
}
