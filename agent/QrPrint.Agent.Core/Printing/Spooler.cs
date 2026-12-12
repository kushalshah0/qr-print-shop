namespace QrPrint.Agent.Printing;

/// <summary>A job in a Windows print queue (JOB_INFO_1).</summary>
public sealed record SpoolJob(int Id, string Document, uint Status);

/// <summary>The Windows print queue, behind an interface so the watching logic is tested anywhere.</summary>
public interface ISpooler
{
    IReadOnlyList<SpoolJob> Jobs(string printer);
    /// <summary>PRINTER_INFO_2.Status, plus <see cref="PrinterStatus.Offline"/> when "Use printer offline" is ticked.</summary>
    uint PrinterStatus(string printer);
    void Cancel(string printer, int jobId);
}

/// <summary>Runs the print program. Cancelling the token kills it.</summary>
public interface IPrintProcess
{
    /// <returns>The exit code.</returns>
    Task<int> RunAsync(string exe, IReadOnlyList<string> args, CancellationToken ct);
}

/// <summary>JOB_STATUS_* (winspool.h).</summary>
public static class JobStatus
{
    public const uint Paused = 0x1, Error = 0x2, Deleting = 0x4, Spooling = 0x8, Printing = 0x10, Offline = 0x20,
        PaperOut = 0x40, Printed = 0x80, Deleted = 0x100, BlockedDevQ = 0x200, UserIntervention = 0x400,
        Restart = 0x800, Complete = 0x1000, Retained = 0x2000;
}

/// <summary>PRINTER_STATUS_* (winspool.h).</summary>
public static class PrinterStatus
{
    public const uint Paused = 0x1, Error = 0x2, PendingDeletion = 0x4, PaperJam = 0x8, PaperOut = 0x10, ManualFeed = 0x20,
        PaperProblem = 0x40, Offline = 0x80, OutputBinFull = 0x800, NotAvailable = 0x1000, NoToner = 0x40000,
        UserIntervention = 0x100000, DoorOpen = 0x400000;
}

/// <summary>Turns print queue status into a sentence for the dashboard card, or null when all is well.</summary>
public static class PrinterProblems
{
    public static string? Describe(string printer, uint job, uint status)
    {
        bool P(uint bit) => (status & bit) != 0;
        bool J(uint bit) => (job & bit) != 0;
        var name = $"\"{printer}\"";
        if (P(PrinterStatus.PaperJam)) return $"Paper jam in {name}. Clear it, then press Reprint.";
        if (P(PrinterStatus.PaperOut) || J(JobStatus.PaperOut)) return $"{name} is out of paper. Load paper, then press Reprint.";
        if (P(PrinterStatus.DoorOpen)) return $"A door on {name} is open. Close it, then press Reprint.";
        if (P(PrinterStatus.NoToner)) return $"{name} is out of toner or ink.";
        if (P(PrinterStatus.OutputBinFull)) return $"The output tray of {name} is full.";
        if (P(PrinterStatus.PaperProblem)) return $"{name} has a paper problem. Check the paper, then press Reprint.";
        if (P(PrinterStatus.Offline) || P(PrinterStatus.NotAvailable) || J(JobStatus.Offline)) return $"{name} is offline. Check that it is on and connected, then press Reprint.";
        if (P(PrinterStatus.UserIntervention) || J(JobStatus.UserIntervention)) return $"{name} needs attention. Check its screen, then press Reprint.";
        if (P(PrinterStatus.Paused) || J(JobStatus.Paused)) return $"Printing is paused for {name} in Windows. Resume it in the print queue, then press Reprint.";
        if (P(PrinterStatus.Error) || J(JobStatus.Error) || J(JobStatus.BlockedDevQ)) return $"{name} reported an error.";
        return null;
    }
}
