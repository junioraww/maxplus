import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const rawArg = (process.argv[2] || "").trim().replace(/^v/, "");
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const match = rawArg.match(SEMVER_RE);
if (!match) {
  console.error("Usage: bun run bump <valid-semver> (e.g. 0.2.0-beta.5)");
  process.exit(1);
}

const version = rawArg;
const major = Number(match[1]);
const minor = Number(match[2]);
const patch = Number(match[3]);
const prerelease = match[4] || "";

let preOffset = 99;
if (prerelease) {
  const numMatch = prerelease.match(/(\d+)(?!.*\d)/);
  const preNum = numMatch ? Number(numMatch[1]) : 0;
  const channel = prerelease.toLowerCase();
  if (channel.startsWith("rc")) {
    preOffset = 60 + Math.max(0, Math.min(38, preNum));
  } else if (channel.startsWith("beta")) {
    preOffset = 30 + Math.max(0, Math.min(29, preNum));
  } else {
    preOffset = Math.max(0, Math.min(29, preNum));
  }
}
const versionCode = major * 1_000_000 + minor * 10_000 + patch * 100 + preOffset;

const root = process.cwd();

const pkgPath = path.join(root, "package.json");
const tauriConfPath = path.join(root, "src-tauri/tauri.conf.json");
const cargoTomlPath = path.join(root, "src-tauri/Cargo.toml");
const fdroidPath = path.join(root, "fastlane/fdroid/me.junioraww.max.yml");
const cargoLockPath = path.join(root, "src-tauri/Cargo.lock");

const prevTauriConf = fs.readFileSync(tauriConfPath, "utf8");
const prevCodeMatch = prevTauriConf.match(/"android"\s*:\s*\{[^}]*"versionCode"\s*:\s*(\d+)/s);
const prevVerMatch = prevTauriConf.match(/^\s*"version"\s*:\s*"([^"]*)"/m);
if (prevCodeMatch) {
  const prevVersionCode = Number(prevCodeMatch[1]);
  const prevVersion = prevVerMatch?.[1] || "";
  if (versionCode < prevVersionCode || (versionCode === prevVersionCode && version !== prevVersion)) {
    console.error(
      `Refusing to bump ${prevVersion} (${prevVersionCode}) -> ${version} (${versionCode}): Android versionCode must not decrease`
    );
    process.exit(1);
  }
}

const backups = new Map();
const writeAtomic = (filePath, content) => {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}`);
  try {
    fs.writeFileSync(tmpPath, content);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
};
const writeWithBackup = (filePath, nextContent) => {
  if (!backups.has(filePath) && fs.existsSync(filePath)) {
    backups.set(filePath, fs.readFileSync(filePath, "utf8"));
  }
  writeAtomic(filePath, nextContent);
};
const restoreBackups = () => {
  for (const [filePath, prevContent] of backups.entries()) {
    try {
      writeAtomic(filePath, prevContent);
    } catch (restoreErr) {
      console.error(`Failed to restore ${filePath}:`, restoreErr);
    }
  }
};

try {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  pkg.version = version;
  writeWithBackup(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  let tauriConf = prevTauriConf;
  tauriConf = tauriConf.replace(/^(\s*"version"\s*:\s*)"[^"]*"/m, `$1"${version}"`);
  if (/"android"\s*:\s*\{[^}]*"versionCode"\s*:\s*\d+/s.test(tauriConf)) {
    tauriConf = tauriConf.replace(
      /("android"\s*:\s*\{[^}]*"versionCode"\s*:\s*)\d+/s,
      `$1${versionCode}`
    );
  } else {
    tauriConf = tauriConf.replace(
      /^(\s*"iOS"\s*:)/m,
      `    "android": {\n      "versionCode": ${versionCode}\n    },\n$1`
    );
  }
  writeWithBackup(tauriConfPath, tauriConf);

  let cargoToml = fs.readFileSync(cargoTomlPath, "utf8");
  cargoToml = cargoToml.replace(
    /^(\[package\][\s\S]*?^version\s*=\s*)"[^"]*"/m,
    `$1"${version}"`
  );
  writeWithBackup(cargoTomlPath, cargoToml);

  if (fs.existsSync(fdroidPath)) {
    let yml = fs.readFileSync(fdroidPath, "utf8");
    yml = yml
      .replace(/^(\s*-\s*versionName:\s*).+$/m, `$1${version}`)
      .replace(/^(\s*versionCode:\s*)\d+$/m, `$1${versionCode}`)
      .replace(/^(\s*commit:\s*).+$/m, `$1v${version}`)
      .replace(/^(CurrentVersion:\s*).+$/m, `$1${version}`)
      .replace(/^(CurrentVersionCode:\s*)\d+$/m, `$1${versionCode}`);
    writeWithBackup(fdroidPath, yml);
  }

  if (fs.existsSync(cargoLockPath)) {
    let synced = false;
    try {
      execFileSync(
        "cargo",
        ["update", "-p", "maxplus", "--offline", "--manifest-path", cargoTomlPath],
        { stdio: "pipe" }
      );
      synced = true;
    } catch (err) {
      if (err?.code !== "ENOENT") {
        throw err;
      }
    }
    if (!synced) {
      let lock = fs.readFileSync(cargoLockPath, "utf8");
      lock = lock.replace(
        /(\[\[package\]\]\s+name = "maxplus"\s+version = )"[^"]*"/,
        `$1"${version}"`
      );
      writeWithBackup(cargoLockPath, lock);
    }
  }
} catch (err) {
  restoreBackups();
  throw err;
}

console.log(`Bumped version to ${version} (Android versionCode: ${versionCode})`);
