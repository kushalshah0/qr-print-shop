namespace QrPrint.Agent.App;

/// <summary>Every sentence the app shows, in one place so a Nepali version is a translation task.</summary>
internal static class Strings
{
    public const string AppName = "QR Print Agent";

    // Tray
    public const string TrayOpen = "Open QR Print";
    public const string TrayAutoPrint = "Print automatically";
    public const string TraySettings = "Settings";
    public const string TrayLogs = "Open log folder";
    public const string TrayQuit = "Quit";
    public const string QuitConfirm = "While QR Print is closed, nothing prints and the shop page tells customers your printer is offline. Quit anyway?";

    // Connection
    public const string Online = "Connected";
    public const string Connecting = "Connecting…";
    public const string Offline = "Offline: reconnecting";
    public const string NotPaired = "Not paired with a shop";
    public const string Removed = "This PC was removed from the shop";

    // Pairing
    public const string PairTitle = "Pair this PC with your shop";
    public const string PairHelp = "On the dashboard, open Shop PCs and click \"Add PC\". Type the 6-digit code here.";
    public const string PairCode = "Code";
    public const string PairName = "Name for this PC";
    public const string PairServer = "Server address";
    public const string PairChangeServer = "Change server address";
    public const string PairButton = "Pair";
    public const string PairWorking = "Pairing…";
    public const string PairCodeInvalid = "The code has 6 digits.";
    public const string PairNameMissing = "Give this PC a name, e.g. Counter PC.";
    public const string PairServerInvalid = "The server address should look like https://print.example.com";

    // Main window
    public const string JobsHeader = "Print jobs";
    public const string ColTime = "Time";
    public const string ColCode = "Code";
    public const string ColFile = "File";
    public const string ColStatus = "Status";
    public const string ColDetails = "Details";
    public const string PrintSelected = "Print";
    public const string NoJobsYet = "Jobs appear here as the shop confirms orders.";
    public const string AutoPrintOn = "Prints automatically";
    public const string AutoPrintOff = "Waits for you to press Print";
    public const string BwLabel = "B/W";
    public const string ColourLabel = "Colour";
    public const string NotChosen = "not chosen";

    // Job states
    public static string State(JobState s) => s switch
    {
        JobState.WaitingForApproval => "Waiting for Print",
        JobState.Claiming => "Starting",
        JobState.Downloading => "Downloading",
        JobState.Printing => "Printing",
        JobState.Done => "Printed",
        JobState.Failed => "Failed",
        JobState.Skipped => "Skipped",
        JobState.WillRetry => "Will retry",
        _ => s.ToString(),
    };

    public const string BalloonFailed = "Print failed";
    public const string BalloonWaiting = "Waiting for you to press Print";

    // Settings
    public const string SettingsTitle = "QR Print settings";
    public const string SettingsBw = "Black and white printer";
    public const string SettingsColour = "Colour printer";
    public const string SettingsNone = "(none)";
    public const string SettingsRolesHint = "Printer roles set on the dashboard (Shop PCs) take priority over these.";
    public const string SettingsAutoPrint = "Print jobs automatically when the shop confirms them";
    public const string SettingsStartup = "Start QR Print when Windows starts";
    public const string SettingsStartupBlocked = "Windows has QR Print switched off at startup. To start it with Windows, open Settings, Apps, Startup and switch QR Print Agent on.";
    public const string SettingsUnpair = "Remove pairing…";
    public const string SettingsUnpairConfirm = "This PC will stop printing for the shop until it is paired again. Remove it on the dashboard too. Continue?";
    public const string Save = "Save";
    public const string Cancel = "Cancel";
}
