import { instantiateWasmBytes, createWasmCodecBridge } from "$lib/plugins/wasm";
import manifest from "./manifest.json" with { type: "json" };

let bridgePromise = null;

async function fetchWasmBytes() {
  const url = new URL("./codec.wasm", import.meta.url);
  if (url.protocol === "file:") {
    const fs = await import(/* @vite-ignore */ "node:fs/promises");
    return new Uint8Array(await fs.readFile(url));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${manifest.id} WASM (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function getBridge() {
  if (!bridgePromise) {
    bridgePromise = (async () => {
      const bytes = await fetchWasmBytes();
      const { exports } = await instantiateWasmBytes(bytes);
      return createWasmCodecBridge(exports);
    })().catch((err) => {
      bridgePromise = null;
      throw err;
    });
  }
  return bridgePromise;
}

export function isRussianMarker(text) {
  if (!text || typeof text !== "string") return false;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp === 32) continue;
    let idx = -1;
    if (cp >= 0x0430 && cp <= 0x044f) idx = cp - 0x0430;
    else if (cp >= 0x0410 && cp <= 0x042f) idx = cp - 0x0410 + 32;
    if (idx < 0) return false;
    if (count < 4 && (idx & 1) !== 0) return false;
    count++;
  }
  return count >= 6;
}

export function createRuBuiltinPlugin() {
  return {
    id: manifest.id,
    label: manifest.name,
    description: manifest.description,
    native: false,
    builtin: true,
    order: 10,
    detectPriority: 10,
    async warmup() {
      return getBridge();
    },
    quickCheck: (text) => isRussianMarker(text),
    detect: (text) => isRussianMarker(text),
    async obfuscate(bytesOrText) {
      const bridge = await getBridge();
      return bridge.callObfuscate(bytesOrText);
    },
    async deobfuscate(text) {
      const bridge = await getBridge();
      return bridge.callDeobfuscate(text);
    },
  };
}
