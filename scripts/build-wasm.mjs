import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PLUGINS = [
  { name: "ru", crate: "maxplus_obf_ru.wasm" },
  { name: "words", crate: "maxplus_obf_words.wasm" },
];

function ensureWasmTarget() {
  try {
    const installed = execFileSync("rustup", ["target", "list", "--installed"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (installed.split(/\s+/).includes("wasm32-unknown-unknown")) return;
  } catch {
    return;
  }
  execFileSync("rustup", ["target", "add", "wasm32-unknown-unknown"], {
    stdio: "inherit",
  });
}

ensureWasmTarget();

for (const { name, crate } of PLUGINS) {
  const manifestPath = path.join(ROOT, "src-wasm", name, "Cargo.toml");
  const builtWasm = path.join(
    ROOT,
    "src-wasm",
    name,
    "target",
    "wasm32-unknown-unknown",
    "release",
    crate
  );
  const outWasm = path.join(ROOT, "src", "lib", "crypto", "builtin-plugins", name, "codec.wasm");

  execFileSync(
    "cargo",
    [
      "rustc",
      "--manifest-path",
      manifestPath,
      "--target",
      "wasm32-unknown-unknown",
      "--release",
      "--locked",
    ],
    { cwd: ROOT, stdio: "inherit" }
  );

  fs.mkdirSync(path.dirname(outWasm), { recursive: true });
  fs.copyFileSync(builtWasm, outWasm);
}
