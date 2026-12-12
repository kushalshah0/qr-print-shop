namespace QrPrint.Agent;

/// <summary>
/// Encrypts what the agent keeps on disk: the device token and the saved copies of customers'
/// files. On Windows this is DPAPI (current user); elsewhere (the Cli, tests) it does nothing.
/// </summary>
public interface IDataProtector
{
    byte[] Protect(byte[] data);
    byte[] Unprotect(byte[] data);
}

public sealed class NoProtection : IDataProtector
{
    public static readonly NoProtection Instance = new();
    public byte[] Protect(byte[] data) => data;
    public byte[] Unprotect(byte[] data) => data;
}
