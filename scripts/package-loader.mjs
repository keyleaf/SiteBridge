import fs from "node:fs/promises";
import path from "node:path";
import { createRegistry } from "../shared/packages.js";

export async function loadPackages(directory) {
  const definitions = [];
  for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(directory, entry.name);
    const pkg = JSON.parse(await fs.readFile(path.join(folder, "package.json"), "utf8"));
    if (pkg.id !== entry.name) throw new Error("站点包目录名与 ID 不一致");
    const guide = await fs.readFile(path.join(folder, "guide.md"), "utf8");
    definitions.push({ ...pkg, guide });
  }
  return createRegistry(definitions).packages;
}
