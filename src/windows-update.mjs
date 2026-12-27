import path from "node:path";
import fs from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { encodeFrame } from "./frames.mjs";

// Keep Chrome's binary output pipe open across host shutdown. PowerShell waits
// outside the install tree so even the temporary Node can be removed afterwards.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$reply = $env:SB_FAILURE
try {
  $dir = $env:SB_HOME
  $exe = Join-Path $dir 'bin\node.exe'
  $scripts = @((Join-Path $dir 'runtime\native-host.mjs'), (Join-Path $dir 'runtime\mcp.mjs'))
  $owners = Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
  foreach ($p in $owners) {
    if ($p.HasExited) { continue }
    # Pin the process before inspecting its command line to avoid PID reuse.
    $null = $p.Handle
    $info = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.Id)
    if ($p.HasExited) { continue }
    if ($info.ExecutablePath -ne $exe -or
        $info.CommandLine -notmatch '^\s*(?:"[^"]+"|\S+)\s+(?:"([^"]+)"|(\S+))(?:\s|$)') { throw 'Unknown owner' }
    $entry = $Matches[1]
    if (!$entry) { $entry = $Matches[2] }
    if (![IO.Path]::IsPathRooted($entry) -or $scripts -notcontains [IO.Path]::GetFullPath($entry)) { throw 'Unknown script' }
    if (!$p.HasExited) { $p.Kill() }
    # Kill is asynchronous. Confirm exit before replacing the executable.
    if (!$p.WaitForExit(5000)) { throw 'Still busy' }
  }
  & (Join-Path $env:SB_ROOT 'node.exe') (Join-Path $env:SB_TEMP 'worker.mjs') $env:SB_ROOT $dir | Out-Null
  if ($LASTEXITCODE -eq 0) { $reply = $env:SB_SUCCESS }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
} finally {
  Remove-Item -LiteralPath $env:SB_TEMP -Recurse -Force -ErrorAction SilentlyContinue
  $bytes = [Convert]::FromBase64String($reply)
  $stream = [Console]::OpenStandardOutput()
  $stream.Write($bytes,0,$bytes.Length)
  $stream.Flush()
}
`;

export async function startWindowsUpdate(
  dir,
  releaseRoot,
  version,
  nodeVersion,
  id,
) {
  const temp = path.dirname(releaseRoot);
  if (
    path.dirname(temp) !== dir ||
    !path.basename(temp).startsWith(".update-") ||
    path.basename(dir) !== ".site-bridge" ||
    process.platform !== "win32"
  )
    throw Error("update.invalid");
  const { stdout } = await promisify(execFile)(
    path.join(releaseRoot, "node.exe"),
    ["--version"],
    { windowsHide: true, timeout: 10000 },
  );
  if (
    stdout.trim() !== nodeVersion ||
    Number(nodeVersion.slice(1).split(".")[0]) < 24
  )
    throw Error("update.invalid");
  for (const file of ["mcp.mjs", "native-host.mjs"])
    await fs.access(path.join(releaseRoot, "runtime", file));
  await fs.copyFile(
    path.join(dir, "runtime", "windows-update-worker.mjs"),
    path.join(temp, "worker.mjs"),
  );
  const frame = (payload) =>
    encodeFrame({ action: "release_result", id, ...payload }).toString(
      "base64",
    );
  const child = spawn(
    path.join(
      process.env.SystemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      cwd: dir,
      windowsHide: true,
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env,
        SB_HOME: dir,
        SB_TEMP: temp,
        SB_ROOT: releaseRoot,
        SB_SUCCESS: frame({ result: { installed: version, reconnect: true } }),
        SB_FAILURE: frame({ error: "update.failed" }),
      },
    },
  );
  await once(child, "spawn");
  child.unref();
}
