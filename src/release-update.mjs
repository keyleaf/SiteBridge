import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { installHost } from "../scripts/installer.mjs";

const run = promisify(execFile);
const repo = "keyleaf/SiteBridge";
const windows = process.platform === "win32";
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

export function selectRelease(
  release,
  current,
  platform = process.platform,
  arch = process.arch,
) {
  const version = release.tag_name?.slice(1);
  if (
    release.draft ||
    release.prerelease ||
    !release.tag_name?.startsWith("v") ||
    !versionPattern.test(version) ||
    !versionPattern.test(current)
  )
    throw Error("update.invalid");
  const parts = current.split(".");
  const difference = version
    .split(".")
    .map((n, i) => Number(n) - Number(parts[i]))
    .find((n) => n !== 0);
  if (!(difference > 0)) return { version, available: false };
  const os = { darwin: "macos", win32: "windows", linux: "linux" }[platform];
  const folder = "SiteBridge-v" + version + "-" + os + "-" + arch;
  const name = folder + (platform === "win32" ? ".zip" : ".tar.gz");
  const asset = release.assets?.find(
    (a) => a.name === name && a.state === "uploaded",
  );
  if (!os || !asset) throw Error("update.missing");
  if (
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 256 * 1024 * 1024
  )
    throw Error("update.invalid");
  return {
    version,
    available: true,
    folder,
    name,
    size: asset.size,
    digest: asset.digest,
  };
}

async function extract(file, dir) {
  const options = { windowsHide: true, timeout: 120000, cwd: dir };
  if (windows) {
    const exe = path.join(
      process.env.SystemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    await run(
      exe,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // Windows PowerShell 5.1 may load an archive module that requires a newer .NET overload.
        "$ErrorActionPreference = 'Stop'; " +
          "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
          "[System.IO.Compression.ZipFile]::ExtractToDirectory($env:SITEBRIDGE_ZIP, $env:SITEBRIDGE_DEST)",
      ],
      {
        ...options,
        env: { ...process.env, SITEBRIDGE_ZIP: file, SITEBRIDGE_DEST: dir },
      },
    );
  } else await run("/usr/bin/tar", ["-xzf", file], options);
}

export function createReleaseUpdater(dir, request = fetch) {
  let busy = false;
  return async function update(operation, expected) {
    if (busy) throw Error("update.busy");
    busy = true;
    let temp;
    try {
      const installed = await readJson(
        path.join(dir, "extension", "manifest.json"),
      );
      const info = await request(
        "https://api.github.com/repos/" + repo + "/releases/latest",
        { signal: AbortSignal.timeout(15000), redirect: "error" },
      );
      if (!info.ok) throw Error("update.network");
      const release = selectRelease(await info.json(), installed.version);
      const { version, available, digest, size, name, folder } = release;
      if (operation === "check") return { version, available, digest };
      if (
        operation !== "install" ||
        !available ||
        expected?.version !== version ||
        expected.digest !== digest
      )
        throw Error("update.changed");
      temp = await fs.mkdtemp(path.join(dir, ".update-"));
      const archive = path.join(
        temp,
        windows ? "package.zip" : "package.tar.gz",
      );
      const response = await request(
        "https://github.com/" +
          repo +
          "/releases/download/v" +
          version +
          "/" +
          name,
        { signal: AbortSignal.timeout(240000) },
      );
      if (!response.ok || !response.body) throw Error("update.network");
      const hash = createHash("sha256");
      let bytes = 0;
      const file = await fs.open(archive, "wx", 0o600);
      try {
        await pipeline(
          Readable.fromWeb(response.body),
          async function* (chunks) {
            for await (const chunk of chunks) {
              bytes += chunk.length;
              if (bytes > size) throw Error("update.invalid");
              hash.update(chunk);
              yield chunk;
            }
          },
          file.createWriteStream(),
        );
      } finally {
        await file.close();
      }
      if (bytes !== size || "sha256:" + hash.digest("hex") !== digest)
        throw Error("update.invalid");
      await extract(archive, temp);
      const releaseRoot = path.join(temp, folder);
      const metadata = await readJson(path.join(releaseRoot, "release.json"));
      const manifest = await readJson(
        path.join(releaseRoot, "extension", "manifest.json"),
      );
      if (
        metadata.platform !== process.platform ||
        metadata.arch !== process.arch ||
        manifest.version !== version ||
        !installed.key ||
        manifest.key !== installed.key ||
        !/^v\d+\.\d+\.\d+$/.test(metadata.nodeVersion)
      )
        throw Error("update.invalid");
      if (windows && metadata.nodeVersion !== process.version) {
        await fs.access(path.join(releaseRoot, "install.cmd"));
        const pending = await fs.mkdtemp(
          path.join(dir, "pending-v" + version + "-"),
        );
        await fs.rename(releaseRoot, path.join(pending, folder));
        return { manual: path.join(pending, folder, "install.cmd") };
      }
      const mcp = "runtime/mcp.mjs";
      const reconnect =
        metadata.nodeVersion !== process.version ||
        !(await fs.readFile(path.join(dir, mcp))).equals(
          await fs.readFile(path.join(releaseRoot, mcp)),
        );
      if (path.basename(dir) !== ".site-bridge") throw Error("update.invalid");
      await installHost({ releaseRoot, home: path.dirname(dir), update: true });
      return { installed: version, reconnect };
    } finally {
      if (temp)
        await fs
          .rm(temp, { recursive: true, force: true, maxRetries: 3 })
          .catch(() => {});
      busy = false;
    }
  };
}
