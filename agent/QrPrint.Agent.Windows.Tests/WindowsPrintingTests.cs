using System.Text;
using System.Text.RegularExpressions;
using QrPrint.Agent.Printing;

namespace QrPrint.Agent.Windows.Tests;

/// <summary>
/// Real Windows printing. CI sets these (see .github/workflows/agent.yml):
///   SUMATRA_PATH           SumatraPDF.exe
///   QRPRINT_TEST_PRINTER   a "Microsoft Print To PDF" printer whose port is a file
///   QRPRINT_TEST_OUTPUT    that file
/// </summary>
public sealed class WindowsPrintingTests
{
    private static string Env(string name) =>
        Environment.GetEnvironmentVariable(name) is { Length: > 0 } v ? v : throw new InvalidOperationException($"Set {name} (see agent.yml).");

    private static string Sumatra => Env("SUMATRA_PATH");
    private static string TestPrinter => Env("QRPRINT_TEST_PRINTER");
    private static string Output => Env("QRPRINT_TEST_OUTPUT");

    [Fact]
    public void Dpapi_round_trips_and_does_not_store_plain_text()
    {
        var p = new DpapiProtector();
        var secret = "device-token-123"u8.ToArray();
        var stored = p.Protect(secret);
        Assert.DoesNotContain("device-token", Encoding.UTF8.GetString(stored));
        Assert.Equal(secret, p.Unprotect(stored));
    }

    [Fact]
    public void Lists_installed_printers_without_fax_and_XPS()
    {
        var printers = new WindowsPrinters().List();
        Assert.Contains(printers, p => p.Name == TestPrinter);
        Assert.DoesNotContain(printers, p => p.Name.Contains("Fax") || p.Name.Contains("XPS"));
        Assert.True(printers.Count(p => p.IsDefault) <= 1);
    }

    [Fact]
    public void Reads_the_queue_and_status_of_a_printer()
    {
        var spooler = new WindowsSpooler();
        Assert.NotNull(spooler.Jobs(TestPrinter));
        Assert.Null(PrinterProblems.Describe(TestPrinter, 0, spooler.PrinterStatus(TestPrinter)));
    }

    [Fact]
    public async Task Prints_the_chosen_pages_of_a_PDF()
    {
        var pages = await PrintAndCountPages(TestPdf.Create(5), "application/pdf", "1x,2-4,simplex,monochrome", pageCount: 5);
        Assert.Equal(3, pages);
    }

    [Fact]
    public async Task Prints_copies()
    {
        var pages = await PrintAndCountPages(TestPdf.Create(2), "application/pdf", "2x,simplex,monochrome", pageCount: 2);
        Assert.Equal(4, pages);
    }

    [Fact]
    public async Task Prints_a_photo_fitted_to_the_page()
    {
        var pages = await PrintAndCountPages(TestPdf.Png, "image/png", "1x,simplex,color,fit", pageCount: 1);
        Assert.Equal(1, pages);
    }

    /// <summary>Sequential: the PDF printer has one output file.</summary>
    private static readonly SemaphoreSlim OnePrinter = new(1, 1);

    private static async Task<int> PrintAndCountPages(byte[] file, string contentType, string settings, int pageCount)
    {
        await OnePrinter.WaitAsync();
        var dir = Directory.CreateTempSubdirectory("qrprint-wintest-").FullName;
        try
        {
            if (File.Exists(Output)) File.Delete(Output);
            var id = Guid.NewGuid().ToString();
            var copies = new LocalCopies(dir, NoProtection.Instance);
            var path = copies.WritePlainCopy(id, file, contentType);
            var log = new List<string>();
            var printer = WindowsAgent.Printer(log.Add, Sumatra, new SumatraPrinter.Options { ProblemGrace = TimeSpan.FromSeconds(20), BaseBudget = TimeSpan.FromMinutes(2) });
            var job = new AgentJob { Id = id, PageCount = pageCount, ContentType = contentType };

            await printer.PrintAsync(new PrintRequest(job, path, TestPrinter, settings), CancellationToken.None);

            var pdf = await ReadWhenWritten(Output);
            return Regex.Matches(Encoding.Latin1.GetString(pdf), @"/Type\s*/Page(?![a-zA-Z])").Count;
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
            OnePrinter.Release();
        }
    }

    /// <summary>The spooler may still be writing the file when the job leaves the queue.</summary>
    private static async Task<byte[]> ReadWhenWritten(string path)
    {
        var until = DateTime.UtcNow.AddSeconds(60);
        while (DateTime.UtcNow < until)
        {
            try
            {
                if (File.Exists(path))
                {
                    var bytes = await File.ReadAllBytesAsync(path);
                    if (bytes.Length > 0 && Encoding.Latin1.GetString(bytes[^Math.Min(1024, bytes.Length)..]).Contains("%%EOF")) return bytes;
                }
            }
            catch (IOException) { /* still being written */ }
            await Task.Delay(250);
        }
        throw new TimeoutException($"No complete PDF at {path}");
    }
}

/// <summary>Small valid test files.</summary>
internal static class TestPdf
{
    public static readonly byte[] Png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==");

    /// <summary>An A4 PDF with "Page n" on each page, with a correct cross-reference table.</summary>
    public static byte[] Create(int pages)
    {
        var objects = new List<string>
        {
            "<< /Type /Catalog /Pages 2 0 R >>",
            $"<< /Type /Pages /Kids [{string.Join(" ", Enumerable.Range(0, pages).Select(i => $"{4 + i * 2} 0 R"))}] /Count {pages} >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        };
        for (var i = 0; i < pages; i++)
        {
            var text = $"BT /F1 48 Tf 100 700 Td (Page {i + 1}) Tj ET";
            objects.Add($"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + i * 2} 0 R >>");
            objects.Add($"<< /Length {text.Length} >>\nstream\n{text}\nendstream");
        }

        var pdf = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var i = 0; i < objects.Count; i++)
        {
            offsets.Add(pdf.Length);
            pdf.Append($"{i + 1} 0 obj\n{objects[i]}\nendobj\n");
        }
        var xref = pdf.Length;
        pdf.Append($"xref\n0 {objects.Count + 1}\n0000000000 65535 f \n");
        foreach (var o in offsets) pdf.Append($"{o:D10} 00000 n \n");
        pdf.Append($"trailer\n<< /Size {objects.Count + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        return Encoding.ASCII.GetBytes(pdf.ToString());
    }
}
