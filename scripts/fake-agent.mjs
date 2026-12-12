#!/usr/bin/env node
/**
 * A stand-in for the Windows print agent, speaking the same protocol, so everything up to
 * "the printer got the job" can be tested without Windows. It "prints" by checking the file
 * and logging the SumatraPDF command the real agent would run.
 *
 *   node scripts/fake-agent.mjs pair <6-digit code>     pair this machine (token saved to ~/.config)
 *   node scripts/fake-agent.mjs run [--fail] [--print-ms 3000]
 *
 * API origin: API_URL (default http://localhost:4000). Also importable: createFakeAgent().
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { io } = require('socket.io-client');
const { sumatraPrintSettings, choosePrinter } = require('../packages/shared/dist/agent.js');

const CONFIG = join(homedir(), '.config', 'qrprint-fake-agent.json');

export const FAKE_PRINTERS = [
  { name: 'HP LaserJet M111w', isDefault: true, supportsDuplex: true, supportsColor: false },
  { name: 'Epson EcoTank L3250', supportsDuplex: false, supportsColor: true },
];
export const FAKE_SETTINGS = { bwPrinter: 'HP LaserJet M111w', colorPrinter: 'Epson EcoTank L3250', autoPrint: true };

export async function pairAgent(origin, code, deviceName = 'Counter PC (fake agent)') {
  const res = await fetch(`${origin}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, deviceName, version: 'fake-0.1' }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.message);
  return body;
}

/**
 * @param {{ origin: string, token: string, printMs?: number, log?: (m: string) => void, spool?: string }} opts
 */
export function createFakeAgent({
  origin,
  token,
  printMs = 1500,
  log = console.log,
  spool = join(tmpdir(), 'qrprint-fake-agent'),
  printers = FAKE_PRINTERS,
  settings = FAKE_SETTINGS,
}) {
  mkdirSync(spool, { recursive: true });
  const state = {
    active: new Set(), // job ids queued or printing: a push and a catch-up can deliver the same job
    printed: [], // { job, settings, printer, bytes }
    skipped: [], // job ids the server gave to another PC
    received: [], // every job pushed or fetched, in order
    outbox: [], // status updates waiting for the network (the real agent keeps these in SQLite)
    failNext: 0,
    authError: null,
    connected: false,
  };
  const queue = [];
  let working = false;
  let heartbeat;
  let flusher;

  const api = async (path, init = {}) => {
    const res = await fetch(`${origin}/api${path}`, {
      // Never wait forever: a hung request would block the outbox for good.
      signal: AbortSignal.timeout(15_000),
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.message ?? `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  };

  const report = async (id, event, message) => {
    const update = { id, body: { event, message, at: new Date().toISOString() } };
    state.outbox.push(update);
    await flush();
    // A flush that was just finishing may have missed it; one more pass sends it now.
    if (state.outbox.includes(update)) await flush();
  };
  // One flush at a time: the timer and a new report could otherwise send the same update twice
  // and then drop the next one unsent.
  let flushing = null;
  function flush() {
    flushing ??= drain().finally(() => (flushing = null));
    return flushing;
  }
  async function drain() {
    while (state.outbox.length) {
      const { id, body } = state.outbox[0];
      try {
        await api(`/agent/jobs/${id}/status`, { method: 'POST', body: JSON.stringify(body) });
      } catch (err) {
        if (err.status && err.status < 500) log(`  status ${body.event} for ${id} refused: ${err.message}`);
        else return; // offline: keep it queued, try again later
      }
      state.outbox.shift();
    }
  }

  const enqueue = (job, via) => {
    state.received.push({ ...job, via });
    if (state.active.has(job.id)) return;
    state.active.add(job.id);
    queue.push(job);
    void work();
  };

  async function work() {
    if (working) return;
    working = true;
    while (queue.length) {
      const job = queue.shift();
      try {
        await printJob(job);
      } catch (err) {
        log(`  job ${job.pickupCode} ${job.fileName} failed: ${err.message}`);
        await report(job.id, 'failed', err.message);
      } finally {
        // Finished either way; a later push of the same id is a reprint.
        state.active.delete(job.id);
      }
    }
    working = false;
  }

  async function printJob(job) {
    // Claim it online before printing: only the PC the server gave the job to may print it.
    // (Later updates go through the outbox; this one must not, or two PCs could print it.)
    let claim;
    try {
      claim = await api(`/agent/jobs/${job.id}/status`, { method: 'POST', body: JSON.stringify({ event: 'sent', at: new Date().toISOString() }) });
    } catch (err) {
      if (err.status === 409) {
        state.skipped.push(job.id);
        log(`  skipped ${job.pickupCode} ${job.fileName}: ${err.message}`);
      }
      return; // 409: not ours. Offline: it comes back through /jobs/pending after reconnecting.
    }
    const local = join(spool, job.id);
    let bytes;
    if (job.fileAvailable) {
      const { url } = await api(`/agent/jobs/${job.id}/file`);
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) }); // a stalled download fails the job instead of blocking the queue
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      bytes = Buffer.from(await res.arrayBuffer());
      writeFileSync(local, bytes); // kept until end of day for reprints
    } else if (existsSync(local)) {
      bytes = readFileSync(local);
    } else {
      throw new Error('The file is no longer on the server and this PC has no saved copy.');
    }
    const magic = bytes.subarray(0, 4).toString('latin1');
    const ok = job.contentType === 'application/pdf' ? magic === '%PDF' : bytes[0] === 0xff || magic === '\x89PNG';
    if (!ok) throw new Error('The downloaded file is damaged.');

    // The server names the printer (the claim's answer is the latest choice); older servers don't.
    const chosen = claim.printer ?? job.printer;
    const printer = chosen ? printers.find((p) => p.name === chosen) : choosePrinter(job.colorMode, printers, settings);
    if (!printer) throw new Error(`Printer "${chosen}" is not installed on this PC.`);
    // The server sends the settings (claim answer first: its printer may have changed); older servers don't.
    const printSettings = claim.printSettings ?? job.printSettings ?? sumatraPrintSettings(job, printer);
    await report(job.id, 'printing');
    log(`  printing ${job.pickupCode} ${job.fileName}: SumatraPDF.exe -print-to "${printer.name}" -print-settings "${printSettings}"${job.reprint ? ' (reprint from local copy)' : ''}`);
    await new Promise((r) => setTimeout(r, printMs));
    if (state.failNext > 0) {
      state.failNext--;
      throw new Error('Paper jam in tray 1');
    }
    state.printed.push({ job, settings: printSettings, printer: printer.name, bytes: bytes.length });
    await report(job.id, 'done');
  }

  const socket = io(`${origin}/agent`, { auth: { token }, transports: ['websocket'], reconnectionDelayMax: 5000 });
  const sendHeartbeat = () =>
    socket.emit('heartbeat', { version: 'fake-0.1', printers, settings }, () => undefined);

  socket.on('hello', async () => {
    state.connected = true;
    sendHeartbeat();
    await flush();
    // Catch up on anything released while offline.
    for (const job of await api('/agent/jobs/pending')) enqueue(job, 'pending');
  });
  socket.on('job', (job) => enqueue(job, 'socket'));
  socket.on('disconnect', () => (state.connected = false));
  socket.on('auth_error', (e) => {
    state.authError = e.message;
    log(`  ${e.message}`);
  });
  heartbeat = setInterval(sendHeartbeat, 30_000);
  flusher = setInterval(() => void flush(), 5_000);

  return {
    state,
    socket,
    waitConnected: () =>
      new Promise((resolve, reject) => {
        if (state.connected) return resolve();
        const t = setTimeout(() => reject(new Error('agent did not connect')), 15_000);
        socket.once('hello', () => setTimeout(() => (clearTimeout(t), resolve()), 50));
      }),
    failNextJobs: (n = 1) => (state.failNext = n),
    /** Drop the connection, like the shop's internet going down. */
    goOffline: () => socket.disconnect(),
    goOnline: () => socket.connect(),
    stop: () => {
      clearInterval(heartbeat);
      clearInterval(flusher);
      socket.close();
    },
  };
}

// CLI
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const origin = process.env.API_URL || 'http://localhost:4000';
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'pair') {
    const res = await pairAgent(origin, arg);
    mkdirSync(join(homedir(), '.config'), { recursive: true });
    writeFileSync(CONFIG, JSON.stringify({ origin, token: res.token, agentId: res.agentId }, null, 2), { mode: 0o600 });
    console.log(`Paired with ${res.shop.name}. Token saved to ${CONFIG}. Now run: node scripts/fake-agent.mjs run`);
  } else if (cmd === 'run') {
    if (!existsSync(CONFIG)) throw new Error('Not paired. Click "Add PC" on the dashboard, then: node scripts/fake-agent.mjs pair <code>');
    const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
    const i = process.argv.indexOf('--print-ms');
    const agent = createFakeAgent({ origin: cfg.origin, token: cfg.token, printMs: i > 0 ? Number(process.argv[i + 1]) : 3000 });
    if (process.argv.includes('--fail')) agent.failNextJobs(1);
    agent.socket.on('hello', () => console.log(`Connected to ${cfg.origin}. Waiting for print jobs (Ctrl+C to stop).`));
    agent.socket.on('disconnect', () => console.log('Disconnected; reconnecting...'));
  } else {
    console.log('Usage: node scripts/fake-agent.mjs pair <code> | run [--fail] [--print-ms 3000]');
  }
}
