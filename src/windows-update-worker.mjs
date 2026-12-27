import path from "node:path";
import { installHost } from "../scripts/installer.mjs";

// Running under the downloaded Node, so process.version is already the new version.
const [releaseRoot, dir] = process.argv.slice(2);
await installHost({
  releaseRoot,
  home: path.dirname(dir),
  update: true,
  replaceNode: true,
});
