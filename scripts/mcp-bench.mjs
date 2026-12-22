// Measures what an MCP client pays for the unimux server: the catalog size per client and role (tools as the model sees them
// plus the instructions, estimated tokens, checked against the 1.2.8 budget) and the latency of a few calls. It runs the
// Rust example `mcp_bench` (src-tauri/crates/unimux-mcp/examples/mcp_bench.rs) over the stand-in automation service and
// app; no model, no CLI, no app data.
//
//   node scripts/mcp-bench.mjs [--json] [--calls=200]   sizes with the budget column, then latencies (p50, p95)
//   node scripts/mcp-bench.mjs --write-dump             rewrites test/fixtures/mcp-catalog-dump.json from `mcp_bench --dump`
//
// One size row per `<client>/<role>`: chars and tokens of the list and the instructions, the 1.2.8 base, the growth in
// percent and the limit. The sizes measured over the wire (initialize instructions, tools/list) must equal the
// `claude/<role>` rows of the dump.
// Exit code 1 when a size differs from the dump or a variant is over budget.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { checkBudget, quantile, variantSize } from './mcp-bench-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DUMP_FILE = join(root, 'test', 'fixtures', 'mcp-catalog-dump.json');
const BASELINE_FILE = join(root, 'test', 'fixtures', 'mcp-budget-1.2.8.json');
const ROLES = ['coordinator', 'worker', 'member'];
const CONCURRENT_CLIENTS = 8;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const writeDump = args.includes('--write-dump');
const calls = Math.max(1, Number(args.find((a) => a.startsWith('--calls='))?.slice('--calls='.length) ?? 200) || 200);

/** The `mcp_bench` example through msvc-run (cargo builds it on the first run), all stdio piped. */
function startExample(mode) {
  const cargo = ['scripts/msvc-run.mjs', 'cargo', 'run', '-q', '-p', 'unimux-mcp', '--example', 'mcp_bench', '--features', 'fake-automation',
    '--manifest-path', 'src-tauri/Cargo.toml', '--', mode];
  return spawn(process.execPath, cargo, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ }
  } else {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/** Runs `mcp_bench --dump` to the end and returns its JSON text. */
function runDump() {
  return new Promise((resolve, reject) => {
    const child = startExample('--dump');
    child.stdin.end();
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`mcp_bench --dump exited with ${code}\n${err}`));
      else resolve(out.replace(/\r\n/g, '\n'));
    });
  });
}

/** Starts `mcp_bench --serve` and resolves with the child and its first line (`{url, tokens}`). */
function startServer() {
  return new Promise((resolve, reject) => {
    const child = startExample('--serve');
    let out = '';
    let err = '';
    let done = false;
    const fail = (e) => { if (!done) { done = true; killTree(child); reject(e); } };
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.stdout.setEncoding('utf8').on('data', (d) => {
      if (done) return;
      out += d;
      const nl = out.indexOf('\n');
      if (nl < 0) return;
      done = true;
      try { resolve({ child, ...JSON.parse(out.slice(0, nl)) }); } catch (e) { killTree(child); reject(e); }
    });
    child.on('error', fail);
    child.on('close', (code) => fail(new Error(`mcp_bench --serve exited with ${code} before it listened\n${err}`)));
  });
}

async function connect(url, token) {
  const client = new Client({ name: 'unimux-mcp-bench', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function timeCalls(n, fn) {
  const lat = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn();
    lat.push(performance.now() - t);
  }
  return lat;
}

const round2 = (v) => +v.toFixed(2);
const stats = (lat) => {
  const sorted = [...lat].sort((a, b) => a - b);
  return { calls: sorted.length, p50: round2(quantile(sorted, 0.5)), p95: round2(quantile(sorted, 0.95)) };
};

async function main() {
  const dumpText = await runDump();
  const dump = JSON.parse(dumpText);
  if (writeDump) {
    writeFileSync(DUMP_FILE, dumpText.endsWith('\n') ? dumpText : `${dumpText}\n`);
    console.log(`wrote ${DUMP_FILE} (${Object.keys(dump.variants).length} variants)`);
    return 0;
  }
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
  const budget = new Map(checkBudget(baseline, dump).map((r) => [r.variant, r]));
  const lost = Object.keys(baseline.variants).filter((v) => !(v in dump.variants));

  const server = await startServer();
  const clients = [];
  let failed = lost.length > 0;
  try {
    // Sizes over the wire, one client per role.
    const wire = {};
    const byRole = {};
    for (const role of ROLES) {
      const client = await connect(server.url, server.tokens[role]);
      clients.push(client);
      byRole[role] = client;
      const { tools } = await client.listTools();
      wire[role] = variantSize(tools, client.getInstructions() ?? '');
    }
    const sizes = Object.entries(dump.variants).map(([variant, size]) => {
      const [client, role] = variant.split('/');
      const row = budget.get(variant);
      const w = client === 'claude' ? wire[role] : undefined;
      const wireOk = w ? JSON.stringify(w) === JSON.stringify(size) : null;
      if (wireOk === false || !row?.ok) failed = true;
      return { variant, tools: size.tools, toolsChars: size.toolsChars, instructionsChars: size.instructionsChars,
        chars: size.toolsChars + size.instructionsChars, tokens: size.tokens, base: row?.base ?? null,
        growth: row?.base ? `${((size.tokens / row.base - 1) * 100).toFixed(1)} %` : null, limit: row?.limit ?? null,
        budget: row?.ok ? 'ok' : 'OVER', wire: wireOk === null ? '-' : wireOk ? 'ok' : `DIFF ${JSON.stringify(w)}` };
    });

    // Latency: sequential calls on the coordinator, then the same calls from 8 clients at once.
    const lead = byRole.coordinator;
    const ops = [
      ['tools/list', (c) => c.listTools()],
      ['get_context', (c) => c.callTool({ name: 'get_context', arguments: {} })],
      ['list_agents', (c) => c.callTool({ name: 'list_agents', arguments: {} })],
      ['help', (c) => c.callTool({ name: 'help', arguments: {} })],
    ];
    const extra = [];
    for (let i = 0; i < CONCURRENT_CLIENTS; i++) extra.push(await connect(server.url, server.tokens.coordinator));
    clients.push(...extra);
    const latency = [];
    for (const [op, fn] of ops) {
      latency.push({ op, clients: 1, ...stats(await timeCalls(calls, () => fn(lead))) });
      const per = Math.max(1, Math.ceil(calls / CONCURRENT_CLIENTS));
      const parts = await Promise.all(extra.map((c) => timeCalls(per, () => fn(c))));
      latency.push({ op, clients: CONCURRENT_CLIENTS, ...stats(parts.flat()) });
    }

    if (asJson) {
      console.log(JSON.stringify({ commit: baseline.commit, lost, sizes, latency }, null, 2));
    } else {
      if (lost.length) console.log(`variants of the 1.2.8 baseline missing from the dump: ${lost.join(', ')}`);
      console.table(sizes);
      console.table(latency);
    }
  } finally {
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
    server.child.stdin.end();
    await new Promise((r) => setTimeout(r, 300));
    killTree(server.child);
  }
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => {
  console.error(e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
