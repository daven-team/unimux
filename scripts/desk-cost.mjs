// What the processes of a running app cost, for the scripts that check its windows on the desktop.
import { execFileSync } from 'node:child_process';
import { processTree } from './cli-guard.mjs';

const powershell = (script) => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }));

/** Every process of the app: its private memory in MiB and its processor time in ms. */
export function cost(app) {
  const ids = processTree(app).filter(({ name }) => /^(unimux|msedgewebview2)\.exe$/i.test(name)).map(({ pid }) => pid);
  const rows = [powershell(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { @(${ids}) -contains $_.ProcessId } | ForEach-Object { @{ pid = $_.ProcessId; page = [string]$_.CommandLine -match '--type=renderer'; what = [regex]::Matches([string]$_.CommandLine, '--(?:utility-sub-type|type)=([\\w.-]+)').ForEach({ $_.Groups[1].Value }) -join ' '; memory = $_.PrivatePageCount / 1MB; time = ($_.UserModeTime + $_.KernelModeTime) / 1e4 } })`)].flat();
  return new Map(rows.map(({ pid, ...row }) => [pid, row]));
}
