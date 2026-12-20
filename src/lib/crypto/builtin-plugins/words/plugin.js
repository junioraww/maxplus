import { instantiateWasmBytes, createWasmCodecBridge } from "$lib/plugins/wasm";
import { dict } from "$lib/crypto/text-codec";
import manifest from "./manifest.json" with { type: "json" };

let wasmPromise = null;
let loadedDictSha = null;
let dictInitPromise = null;
let wasmModelQueue = Promise.resolve();

function withWasmModelLock(fn) {
  const next = wasmModelQueue.catch(() => {}).then(fn);
  const cleanup = () => {
    if (wasmModelQueue === next) {
      wasmModelQueue = Promise.resolve();
    }
  };
  next.then(cleanup, cleanup);
  wasmModelQueue = next;
  return next;
}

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

async function getWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const bytes = await fetchWasmBytes();
      const { exports } = await instantiateWasmBytes(bytes);
      const bridge = createWasmCodecBridge(exports);
      return { exports, bridge };
    })().catch((err) => {
      wasmPromise = null;
      throw err;
    });
  }
  return wasmPromise;
}

function toBase64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function ensureDictLoadedInWasm() {
  const model = dict.getCachedDictionary() || (await dict.getDictionary().catch(() => null));
  if (!model?.vocab || !model?.model_sha256) return null;

  const { exports, bridge } = await getWasm();
  if (loadedDictSha === model.model_sha256) {
    return { exports, bridge, model };
  }
  if (dictInitPromise) return dictInitPromise;

  dictInitPromise = (async () => {
    if (loadedDictSha === model.model_sha256) {
      return { exports, bridge, model };
    }
    let payloadBytes;
    let initFn;
    if (typeof model.bin_b64 === "string" && model.bin_b64.length > 0 && typeof exports.init_dict_bin === "function") {
      payloadBytes = fromBase64(model.bin_b64);
      initFn = exports.init_dict_bin;
    } else {
      payloadBytes = bridge.encoder.encode(JSON.stringify(model));
      initFn = exports.init_dict;
    }
    const [ptr, len] = bridge.writeBytes(payloadBytes);
    try {
      const ok = initFn(ptr, len) === 1;
      if (!ok) return null;
      loadedDictSha = model.model_sha256;
      return { exports, bridge, model };
    } finally {
      exports.dealloc?.(ptr, len);
    }
  })().finally(() => {
    dictInitPromise = null;
  });
  return dictInitPromise;
}

export function detectMarkovHeuristic(text) {
  if (!text || typeof text !== "string" || !text.includes(" ")) return false;
  const model = dict.getCachedDictionary();
  if (!model?.vocab || !Array.isArray(model.vocab)) return false;

  const words = text
    .trim()
    .split(/\s+/)
    .map((w) =>
      w
        .toLowerCase()
        .replace(/[^\p{Alphabetic}-]/gu, "")
        .replace(/^-+|-+$/g, "")
        .replace(/ё/g, "е")
    )
    .filter(Boolean);
  if (words.length < 3) return false;

  const vocabSet = model._vocabSet || (model._vocabSet = new Set(model.vocab));
  return words.every((w) => vocabSet.has(w));
}

export async function buildMarkovModelWithWasm(corpusText) {
  return withWasmModelLock(async () => {
    const { exports, bridge } = await getWasm();
    const bytes = bridge.encoder.encode(String(corpusText ?? ""));
    const [ptr, len] = bridge.writeBytes(bytes);
    try {
      if (typeof exports.build_model_bin === "function") {
        const combined = bridge.readPacked(exports.build_model_bin(ptr, len));
        if (!combined || combined.length < 4) {
          throw new Error("Не удалось построить словарь (слишком маленький корпус текста)");
        }
        const view = new DataView(combined.buffer, combined.byteOffset, combined.byteLength);
        const metaLen = view.getUint32(0, true);
        const metaBytes = combined.subarray(4, 4 + metaLen);
        const binBytes = combined.subarray(4 + metaLen);
        const meta = JSON.parse(bridge.decoder.decode(metaBytes));
        loadedDictSha = meta.model_sha256 || null;
        return {
          format: "mwbm-lz4-b64",
          model_sha256: meta.model_sha256,
          vocab: meta.vocab,
          bin_b64: toBase64(binBytes),
        };
      }

      const outBytes = bridge.readPacked(exports.build_model_json(ptr, len));
      if (!outBytes) {
        throw new Error("Не удалось построить словарь (слишком маленький корпус текста)");
      }
      const model = JSON.parse(bridge.decoder.decode(outBytes));
      loadedDictSha = model.model_sha256 || null;
      return model;
    } finally {
      exports.dealloc?.(ptr, len);
    }
  });
}

export async function obfuscateWithMarkovWasm(bytesOrText) {
  return withWasmModelLock(async () => {
    const loaded = await ensureDictLoadedInWasm();
    if (!loaded) {
      throw new Error("Dictionary not loaded. Please download dictionary in settings.");
    }
    return loaded.bridge.callObfuscate(bytesOrText);
  });
}

export function createWordsBuiltinPlugin() {
  return {
    id: manifest.id,
    label: manifest.name,
    description: manifest.description,
    native: false,
    builtin: true,
    order: 20,
    detectPriority: 90,
    async warmup() {
      return getWasm();
    },
    async prepare() {
      if (dict.getCachedDictionary()) return;
      const summary = await dict.getSummary().catch(() => null);
      if (!summary?.vocab_len) return;
      await dict.getDictionary().catch(() => null);
    },
    async beforeSelect({ showAlert, openSettingsPage } = {}) {
      const d = await dict.getSummary().catch(() => null);
      if (!d?.vocab_len) {
        showAlert?.("Словарь не установлен. Загрузите или выберите словарь в настройках.");
        openSettingsPage?.("dictionary");
        return false;
      }
      return true;
    },
    quickCheck: (text) => typeof text === "string" && text.includes(" "),
    detect: (text) => detectMarkovHeuristic(text),
    async obfuscate(bytesOrText) {
      return obfuscateWithMarkovWasm(bytesOrText);
    },
    async deobfuscate(text) {
      return withWasmModelLock(async () => {
        const loaded = await ensureDictLoadedInWasm();
        if (!loaded) {
          throw new Error("Dictionary not loaded");
        }
        return loaded.bridge.callDeobfuscate(text);
      });
    },
  };
}
