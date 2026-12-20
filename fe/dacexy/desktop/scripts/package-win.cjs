"use strict";
const path = require("node:path");
const fs = require("node:fs");
const packager = require("@electron/packager");

(async () => {
  const root = path.resolve(__dirname, "..");
  const releaseDir = path.join(root, "release");
  fs.mkdirSync(releaseDir, { recursive: true });
  const excludedDirs = ["src", "scripts", "release"].map((name) => path.resolve(root, name) + path.sep);
  const outputs = await packager({
    dir: root,
    out: releaseDir,
    platform: "win32",
    arch: "x64",
    overwrite: true,
    prune: true,
    name: "DACEXY AI",
    executableName: "DACEXY AI",
    icon: path.join(root, "build", "icon.ico"),
    appVersion: require("../package.json").version,
    appCopyright: "Copyright DACEXY",
    ignore: (filePath) => {
      const absolute = path.resolve(String(filePath));
      const normalized = absolute.replace(/\\/g, "/");
      return excludedDirs.some((directory) => absolute === directory.slice(0, -1) || absolute.startsWith(directory))
        || /(^|\/)\.git(\/|$)/.test(normalized)
        || /(^|\/)node_modules\/\.cache(\/|$)/.test(normalized)
        || absolute === path.join(root, "installer.nsi")
        || absolute === path.join(root, "PREPARE-WINDOWS-RELEASE.ps1");
    },
  });
  const appDir = outputs[0];
  const exe = path.join(appDir, "DACEXY AI.exe");
  if (!fs.existsSync(exe)) throw new Error(`Packaged executable is missing: ${exe}`);
  if (!fs.existsSync(path.join(appDir, "resources", "app", "dist", "index.html"))) {
    throw new Error("Packaged renderer dist/index.html is missing. Run npm run build first.");
  }
  console.log(`Windows x64 application packaged: ${appDir}`);
  console.log("Next: compile installer.nsi with makensis from this desktop directory.");
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
