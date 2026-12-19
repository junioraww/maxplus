import { CryptoPluginRegistry } from "../plugins";
import { createRuBuiltinPlugin, isRussianMarker } from "./ru/plugin";
import { createWordsBuiltinPlugin } from "./words/plugin";

function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes ?? ""));
  if (typeof Buffer !== "undefined") {
    return Buffer.from(u8).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

function fromBase64(str) {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(str, "base64"));
  }
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let builtinsRegistered = false;

export { isRussianMarker };

export function ensureBuiltinCryptoPlugins() {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  if (!CryptoPluginRegistry.hasCipher("v1")) {
    CryptoPluginRegistry.registerCipher("v1", {
      label: "Max+ E2E (PQ + XChaCha20)",
      description: "Встроенное сквозное шифрование и парольная защита",
      native: true,
      builtin: true,
      order: 0,
      supportsSession: true,
      supportsPassword: true,
      supportsMedia: true,
    });
  }

  if (!CryptoPluginRegistry.hasObfuscator("none")) {
    CryptoPluginRegistry.registerObfuscator("none", {
      label: "Без маскировки",
      description: "Отправлять зашифрованный пакет в Base64 без текстовой обфускации",
      native: true,
      builtin: true,
      order: 0,
      detectPriority: 999,
      detect: () => false,
      obfuscate: (bytesOrText) => {
        if (bytesOrText instanceof Uint8Array) return toBase64(bytesOrText);
        return String(bytesOrText ?? "");
      },
      deobfuscate: (text) => fromBase64(String(text ?? "").trim()),
    });
  }

  if (!CryptoPluginRegistry.hasObfuscator("ru")) {
    CryptoPluginRegistry.registerObfuscator("ru", createRuBuiltinPlugin());
  }

  if (!CryptoPluginRegistry.hasObfuscator("words")) {
    CryptoPluginRegistry.registerObfuscator("words", createWordsBuiltinPlugin());
  }
}
