import { test, expect } from "@playwright/test";
import { validateManifest, PluginLoadError } from "../src/lib/plugins/manifest";
import { getPluginFileBytes, loadPluginWasm } from "../src/lib/plugins/wasm";
import { CryptoPluginRegistry } from "../src/lib/crypto/plugins";
import {
  encryptMessage,
  batchDecrypt,
  resolveChatCryptoConfig,
} from "../src/lib/crypto/messages";
import { ensureBuiltinCryptoPlugins } from "../src/lib/crypto/builtinPlugins";

// Minimal valid WebAssembly binary: exports `mem` (1 page) and `xorByte(i32, i32) -> i32`.
const XOR_WASM_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x05, 0x03, 0x01, 0x00, 0x01,
  0x07, 0x11, 0x02,
    0x03, 0x6d, 0x65, 0x6d, 0x02, 0x00,
    0x07, 0x78, 0x6f, 0x72, 0x42, 0x79, 0x74, 0x65, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x73, 0x0b,
]);

test.describe("WASM & Modular Crypto Plugin System", () => {
  test.beforeEach(() => {
    ensureBuiltinCryptoPlugins();
    CryptoPluginRegistry.resetUiPrefs();
  });

  test("validateManifest allows large .wasm files while keeping 128 KB limit on .js", () => {
    const manifest = {
      id: "dev.test.sizecheck",
      name: "Size Check",
      version: "1.0.0",
      entry: "main.js",
      permissions: ["crypto"],
    };

    const bigWasmDataUri =
      "data:application/wasm;base64," + Buffer.alloc(200 * 1024, 0x41).toString("base64");
    const okFiles = new Map([
      ["main.js", "export function setup() {}"],
      ["codec.wasm", bigWasmDataUri],
    ]);
    expect(validateManifest(manifest, okFiles)).toBe(true);

    const bigJsFiles = new Map([
      ["main.js", "x".repeat(150 * 1024)],
    ]);
    expect(() => validateManifest(manifest, bigJsFiles)).toThrow(PluginLoadError);
  });

  test("ctx.loadWasm + WASM obfuscator works end-to-end with packet bytes and single-IPC batchDecrypt", async () => {
    globalThis.window = globalThis;
    const packet1 = new Uint8Array([0x40, 0x01, 0x02, 0x03, 0xaa, 0xbb, 0xcc]);
    const packet2 = new Uint8Array([0x40, 0x09, 0x08, 0x07, 0x11, 0x22, 0x33]);
    let batchBytesCalled = 0;

    globalThis.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        if (cmd === "pack_message_bytes") {
          return Array.from(args.text === "Second message" ? packet2 : packet1);
        }
        if (cmd === "batch_decrypt_messages") {
          return {};
        }
        if (cmd === "batch_decrypt_bytes") {
          batchBytesCalled += 1;
          const out = {};
          for (const item of args.items) {
            const expectedPacket = item.id === 102 ? packet2 : packet1;
            expect(new Uint8Array(item.bytes)).toEqual(expectedPacket);
            out[String(item.id)] = {
              text: item.id === 102 ? "Second message" : "Hello from V2 + WASM!",
              obf: item.obf,
              is_encrypted: true,
              media: null,
              media_list: [],
              is_handshake_request: false,
              is_handshake_accept: false,
              handshake_data: null,
              error: null,
            };
          }
          return out;
        }
        return null;
      },
    };

    const wasmDataUri =
      "data:application/wasm;base64," + Buffer.from(XOR_WASM_BYTES).toString("base64");
    const files = new Map([
      ["main.js", "export function setup() {}"],
      ["codec.wasm", wasmDataUri],
    ]);

    const rawBytes = getPluginFileBytes(files, "./codec.wasm", "dev.test.wasmobf");
    expect(rawBytes).toEqual(XOR_WASM_BYTES);

    const { exports } = await loadPluginWasm(files, "./codec.wasm", {}, "dev.test.wasmobf");
    const XOR_KEY = 0x5a;

    const obfId = "dev.test.wasmobf:wasm-xor";
    CryptoPluginRegistry.registerObfuscator(obfId, {
      label: "WASM XOR",
      native: false,
      quickCheck: (text) => typeof text === "string" && text.startsWith("!WXOR!"),
      detect: (text) => typeof text === "string" && text.startsWith("!WXOR!"),
      obfuscate(bytes) {
        const out = new Uint8Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) {
          out[i] = exports.xorByte(bytes[i], XOR_KEY) & 0xff;
        }
        return "!WXOR!" + Buffer.from(out).toString("base64");
      },
      deobfuscate(text) {
        const raw = Buffer.from(text.replace("!WXOR!", ""), "base64");
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
          out[i] = exports.xorByte(raw[i], XOR_KEY) & 0xff;
        }
        return out;
      },
    });

    expect(CryptoPluginRegistry.hasObfuscator(obfId)).toBe(true);

    const encryptedText1 = await encryptMessage({
      account: 1,
      chatId: 42,
      text: "Hello from V2 + WASM!",
      useSession: true,
      obf: obfId,
    });
    const encryptedText2 = await encryptMessage({
      account: 1,
      chatId: 42,
      text: "Second message",
      useSession: true,
      obf: obfId,
    });

    expect(encryptedText1.startsWith("!WXOR!")).toBe(true);

    const decrypted = await batchDecrypt(1, 42, [
      { id: 101, text: encryptedText1, sender: 1, time: 1000 },
      { id: 102, text: encryptedText2, sender: 1, time: 2000 },
    ]);

    expect(batchBytesCalled).toBe(1);
    expect(decrypted["101"].text).toBe("Hello from V2 + WASM!");
    expect(decrypted["101"].obf).toBe(obfId);
    expect(decrypted["102"].text).toBe("Second message");

    CryptoPluginRegistry.unregisterObfuscator(obfId);
    expect(CryptoPluginRegistry.hasObfuscator(obfId)).toBe(false);
    expect(CryptoPluginRegistry.hasObfuscator("ru")).toBe(true);
  });

  test("custom CipherPlugin roundtrips with both none and plugin obfuscators", async () => {
    globalThis.window = globalThis;
    globalThis.__TAURI_INTERNALS__ = {
      invoke: async (cmd) => {
        if (cmd === "batch_decrypt_messages") return {};
        throw new Error("Tauri command unavailable");
      },
    };

    const cipherId = "dev.test.customcipher:reverse-xor";
    CryptoPluginRegistry.registerCipher(cipherId, {
      label: "Reverse XOR",
      native: false,
      supportsPassword: true,
      encrypt({ text }) {
        const bytes = new TextEncoder().encode(text);
        return bytes.map((b) => b ^ 0x33).reverse();
      },
      decrypt(payloadBytes) {
        const restored = new Uint8Array(payloadBytes).reverse().map((b) => b ^ 0x33);
        return { text: new TextDecoder().decode(restored), is_encrypted: true };
      },
    });

    const wireText = await encryptMessage({
      account: 1,
      chatId: 77,
      text: "Secret modular payload",
      cipher: cipherId,
      obf: "none",
    });

    const res = await batchDecrypt(1, 77, [{ id: 500, text: wireText, sender: 1 }]);
    expect(res["500"].text).toBe("Secret modular payload");
    expect(res["500"].cipher).toBe(cipherId);

    CryptoPluginRegistry.unregisterCipher(cipherId);
    expect(CryptoPluginRegistry.hasCipher(cipherId)).toBe(false);
  });

  test("hiding built-in UI slots removes them from selector without breaking decoding or config detection", () => {
    CryptoPluginRegistry.setObfuscatorHidden("ru", true);
    const visible = CryptoPluginRegistry.listObfuscators();
    expect(visible.some((o) => o.id === "ru")).toBe(false);
    expect(visible.some((o) => o.id === "words")).toBe(true);

    // Decoder remains active even when hidden from UI
    expect(CryptoPluginRegistry.hasObfuscator("ru")).toBe(true);
    const ruMarker = String.fromCharCode(0x0430, 0x0432, 0x0434, 0x0436) + " клмноп";
    expect(CryptoPluginRegistry.findObfuscator(ruMarker)?.name).toBe("ru");

    // Stale/missing plugin codec is flagged by resolveChatCryptoConfig
    const missingCfg = resolveChatCryptoConfig({
      obfs: "dev.removed.plugin:codec",
      cipher: "dev.removed.plugin:cipher",
    });
    expect(missingCfg.obfMissing).toBe(true);
    expect(missingCfg.cipherMissing).toBe(true);
  });

  test("built-in ru and words WASM plugins roundtrip and measure practical batch speed", async () => {
    const ruHandler = CryptoPluginRegistry.getObfuscator("ru");
    const wordsHandler = CryptoPluginRegistry.getObfuscator("words");

    const samplePayload = new Uint8Array(180);
    for (let i = 0; i < samplePayload.length; i++) samplePayload[i] = (i * 13 + 7) & 0xff;

    await ruHandler.warmup();
    const ruText = await ruHandler.obfuscate(samplePayload);
    expect(ruHandler.detect(ruText)).toBe(true);
    const ruDecoded = await ruHandler.deobfuscate(ruText);
    expect(ruDecoded).toEqual(samplePayload);

    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      const enc = await ruHandler.obfuscate(samplePayload);
      const dec = await ruHandler.deobfuscate(enc);
      expect(dec.length).toBe(samplePayload.length);
    }
    const ru50Ms = performance.now() - t0;

    const { buildMarkovModelWithWasm } = await import("../src/lib/crypto/builtin-plugins/words/plugin");
    const { dict } = await import("../src/lib/crypto/text-codec");
    const corpus = "один два три четыре пять шесть семь восемь девять десять \
                    один три пять семь девять два четыре шесть восемь десять \
                    привет мир как дела сегодня завтра вчера хорошо отлично \
                    привет друг это тестовый корпус слов для марковской цепи";
    const model = await buildMarkovModelWithWasm(corpus);
    expect(model.format).toBe("mwbm-lz4-b64");
    expect(typeof model.bin_b64).toBe("string");
    dict.setDictionary(model);

    const wordsText = await wordsHandler.obfuscate(samplePayload.slice(0, 32));
    expect(wordsHandler.detect(wordsText)).toBe(true);
    const wordsDecoded = await wordsHandler.deobfuscate(wordsText);
    expect(wordsDecoded).toEqual(samplePayload.slice(0, 32));

    // Simulate app restart: clear in-memory dictionary cache and verify batchDecrypt auto-prepares it
    // and deduplicates concurrent dictionary IPC loads
    dict.resetCache();
    let dictLoadCalls = 0;
    globalThis.window = globalThis;
    globalThis.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        if (cmd === "get_dictionary_summary") {
          return {
            url: null,
            model_sha256: model.model_sha256,
            vocab_len: model.vocab.length,
          };
        }
        if (cmd === "common_store_load" && args?.store === "dictionary") {
          dictLoadCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { data: model };
        }
        if (cmd === "batch_decrypt_messages") return {};
        if (cmd === "batch_decrypt_bytes") {
          return {
            "777": {
              text: "Reopened words message",
              obf: "words",
              is_encrypted: true,
              media: null,
              media_list: [],
              is_handshake_request: false,
              is_handshake_accept: false,
              handshake_data: null,
              error: null,
            },
          };
        }
        return null;
      },
    };
    const encBytes = new Uint8Array([0x40, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const encWordsText = await wordsHandler.obfuscate(encBytes);
    dict.resetCache();
    dictLoadCalls = 0;
    await Promise.all(Array.from({ length: 20 }, () => dict.getDictionary()));
    expect(dictLoadCalls).toBe(1);
    dict.resetCache();
    dictLoadCalls = 0;
    const reopenedDec = await batchDecrypt(1, 42, [{ id: 777, text: encWordsText, sender: 1 }]);
    expect(reopenedDec["777"].text).toBe("Reopened words message");
    expect(dictLoadCalls).toBe(1);
    dict.resetCache();

    expect(ru50Ms).toBeLessThan(2000);
  });
});
