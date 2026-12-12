using System.Text;
using System.Text.Json;

namespace QrPrint.Agent;

/// <summary>What this PC remembers after pairing. The device token is stored encrypted.</summary>
public sealed record AgentConfig
{
    public required string Origin { get; init; }
    public required string AgentId { get; init; }
    public string ShopName { get; init; } = "";
    public string DeviceName { get; init; } = "";
    /// <summary>Base64 of the protected token.</summary>
    public required string Token { get; init; }
    public AgentSettings Settings { get; init; } = new();
}

/// <summary>The agent's data folder: config, outbox, saved copies, logs.</summary>
public sealed class AgentStore(string dataDir, IDataProtector protector)
{
    public string DataDir { get; } = dataDir;
    public string ConfigPath => Path.Combine(DataDir, "agent.json");
    public string OutboxPath => Path.Combine(DataDir, "outbox.db");
    public string CopiesDir => Path.Combine(DataDir, "copies");
    public string LogDir => Path.Combine(DataDir, "logs");
    public IDataProtector Protector => protector;

    public AgentConfig? Load()
    {
        if (!File.Exists(ConfigPath)) return null;
        try
        {
            return JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(ConfigPath), Json.Options);
        }
        catch (JsonException)
        {
            return null; // damaged: pair again
        }
    }

    public void Save(AgentConfig config)
    {
        Directory.CreateDirectory(DataDir);
        var temp = ConfigPath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(config, Json.Indented));
        File.Move(temp, ConfigPath, overwrite: true);
    }

    public string TokenOf(AgentConfig config) => Encoding.UTF8.GetString(protector.Unprotect(Convert.FromBase64String(config.Token)));

    public string ProtectToken(string token) => Convert.ToBase64String(protector.Protect(Encoding.UTF8.GetBytes(token)));

    /// <summary>Forget the pairing (the PC was removed on the dashboard, or the shop pairs it again).</summary>
    public void Forget()
    {
        if (File.Exists(ConfigPath)) File.Delete(ConfigPath);
    }

    /// <summary>Swaps the dashboard's 6-digit "Add PC" code for a device token and saves it.</summary>
    public async Task<AgentConfig> PairAsync(HttpClient http, Uri origin, string code, string deviceName, string version, CancellationToken ct = default)
    {
        var api = new ApiClient(http, origin, token: null);
        var result = await api.PairAsync(code.Trim(), deviceName.Trim(), version, ct);
        var previous = Load();
        var config = new AgentConfig
        {
            Origin = origin.GetLeftPart(UriPartial.Authority),
            AgentId = result.AgentId,
            ShopName = result.Shop?.Name ?? "",
            DeviceName = deviceName.Trim(),
            Token = ProtectToken(result.Token),
            Settings = previous?.Settings ?? new AgentSettings(),
        };
        Save(config);
        return config;
    }
}
