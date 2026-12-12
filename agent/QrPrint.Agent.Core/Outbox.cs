using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace QrPrint.Agent;

/// <summary>
/// Status reports waiting for the network, kept in SQLite so they survive a restart.
/// Sent oldest first; a report is removed once the server answered it (accepted, or refused
/// with a 4xx, which retrying would not change). Without an answer the queue stops and waits.
///
/// One flush at a time: two flushes racing sent the same update twice and then dropped the
/// next one (found with the fake agent).
/// </summary>
public sealed class Outbox : IDisposable
{
    private readonly string _connectionString;
    private readonly SemaphoreSlim _flushing = new(1, 1);
    private readonly Action<string> _log;

    public Outbox(string path, Action<string>? log = null)
    {
        _log = log ?? (_ => { });
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        _connectionString = new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString();
        using var db = Open();
        Exec(db, """
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS outbox (
              seq INTEGER PRIMARY KEY AUTOINCREMENT,
              job_id TEXT NOT NULL,
              body TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
            """);
    }

    public int Count
    {
        get
        {
            using var db = Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM outbox";
            return Convert.ToInt32(cmd.ExecuteScalar());
        }
    }

    public void Add(string jobId, StatusUpdate update)
    {
        using var db = Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "INSERT INTO outbox (job_id, body, created_at) VALUES ($job, $body, $at)";
        cmd.Parameters.AddWithValue("$job", jobId);
        cmd.Parameters.AddWithValue("$body", JsonSerializer.Serialize(update, Json.Options));
        cmd.Parameters.AddWithValue("$at", DateTimeOffset.UtcNow.ToString("O"));
        cmd.ExecuteNonQuery();
    }

    /// <summary>Sends what it can. True when the queue is empty afterwards.</summary>
    public async Task<bool> FlushAsync(Func<string, StatusUpdate, Task> send, CancellationToken ct = default)
    {
        await _flushing.WaitAsync(ct);
        try
        {
            while (Peek() is { } row)
            {
                try
                {
                    await send(row.JobId, row.Update);
                }
                catch (ApiException e) when (e.IsRetryable)
                {
                    return false; // offline or the server is down: keep it, try again later
                }
                catch (ApiException e)
                {
                    _log($"Status \"{row.Update.Event}\" for job {row.JobId} was refused: {e.Message}");
                }
                Delete(row.Seq);
            }
            return true;
        }
        finally
        {
            _flushing.Release();
        }
    }

    private (long Seq, string JobId, StatusUpdate Update)? Peek()
    {
        using var db = Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT seq, job_id, body FROM outbox ORDER BY seq LIMIT 1";
        using var r = cmd.ExecuteReader();
        if (!r.Read()) return null;
        var update = JsonSerializer.Deserialize<StatusUpdate>(r.GetString(2), Json.Options)!;
        return (r.GetInt64(0), r.GetString(1), update);
    }

    private void Delete(long seq)
    {
        using var db = Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "DELETE FROM outbox WHERE seq = $seq";
        cmd.Parameters.AddWithValue("$seq", seq);
        cmd.ExecuteNonQuery();
    }

    private SqliteConnection Open()
    {
        var db = new SqliteConnection(_connectionString);
        db.Open();
        return db;
    }

    private static void Exec(SqliteConnection db, string sql)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    public void Dispose() => _flushing.Dispose();
}
