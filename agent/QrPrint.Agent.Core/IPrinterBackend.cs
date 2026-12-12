namespace QrPrint.Agent;

/// <summary>What the agent needs from the PC's printers. Windows: SumatraPDF and the spooler. Cli: pretend printers.</summary>
public interface IPrinterBackend
{
    /// <summary>The printers installed on this PC.</summary>
    IReadOnlyList<PrinterInfo> ListPrinters();

    /// <summary>
    /// Prints and returns once the printer has the job. Throws <see cref="PrintFailedException"/>
    /// with a sentence the shop can act on (shown on the dashboard card).
    /// </summary>
    Task PrintAsync(PrintRequest request, CancellationToken ct);
}

public sealed record PrintRequest(AgentJob Job, string FilePath, string Printer, string PrintSettings);

public sealed class PrintFailedException(string message) : Exception(message);
