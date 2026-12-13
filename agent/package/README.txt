QR Print Agent {version}
========================

Prints your shop's QR Print orders on this PC, on any printer Windows already has.

Install
-------
1. Unzip this folder anywhere (Downloads is fine).
2. Double-click install.cmd. It installs for this Windows user; no admin password needed.
   If Windows shows "Windows protected your PC", click "More info", then "Run anyway".
   (Pilot builds are not signed yet; the Microsoft Store version will not show this.)
3. QR Print Agent opens. On the dashboard, open Shop PCs, click "Add PC", and type the
   6-digit code into the agent.
4. In Settings, choose the black and white printer and the colour printer.

After that it starts with Windows and lives next to the clock. Its dot shows the connection:
  cyan    = connected, printing
  yellow  = reconnecting (no internet); jobs already received still print
  magenta = not paired, or removed on the dashboard

Update: unzip the new version and double-click install.cmd again. The pairing is kept.
Remove: run "install.cmd -Uninstall" from a command prompt in this folder, then remove the PC
        on the dashboard.

Files and logs: %LOCALAPPDATA%\QrPrint\Agent (logs are kept 14 days).
Copies of printed files are kept encrypted until the end of the day for reprints, then deleted.

Third-party software: see THIRD-PARTY.txt.
