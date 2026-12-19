export function resolvePluginFileEntry(files, rawPath) {
  if (!files || !rawPath) return null;
  const cleaned = String(rawPath).replace(/^\.\//, "");
  const candidates = [rawPath, cleaned];
  for (const key of candidates) {
    const val = files instanceof Map ? files.get(key) : files[key];
    if (val !== undefined && val !== null) return val;
  }
  return null;
}

export function decodePluginFileBytes(content) {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (typeof content !== "string") return null;

  const dataUriMatch = /^data:[^;,]+;base64,(.+)$/i.exec(content);
  if (dataUriMatch) {
    const b64 = dataUriMatch[1];
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(b64, "base64"));
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(content);
}

export function getPluginFileBytes(files, path, pluginId = "plugin") {
  const entry = resolvePluginFileEntry(files, path);
  if (entry === null) {
    throw new Error(`[plugin:${pluginId}] File not found in archive: "${path}"`);
  }
  return decodePluginFileBytes(entry);
}

export function createDefaultWasmImports(extraImports = {}) {
  let memoryRef = null;
  const bindMemory = (mem) => {
    memoryRef = mem;
  };
  const env = {
    random_bytes(ptr, len) {
      if (!memoryRef || ptr < 0 || len <= 0) return;
      const view = new Uint8Array(memoryRef.buffer, ptr, len);
      if (typeof globalThis.crypto?.getRandomValues === "function") {
        globalThis.crypto.getRandomValues(view);
      } else {
        for (let i = 0; i < len; i++) {
          view[i] = (Math.random() * 256) | 0;
        }
      }
    },
    ...(extraImports.env || {}),
  };
  return {
    imports: { ...extraImports, env },
    bindMemory,
  };
}

export async function instantiateWasmBytes(bytes, extraImports = {}) {
  const { imports, bindMemory } = createDefaultWasmImports(extraImports);
  const { instance, module } = await WebAssembly.instantiate(bytes, imports);
  if (instance.exports?.memory) {
    bindMemory(instance.exports.memory);
  }
  return { instance, module, exports: instance.exports };
}

export async function loadPluginWasm(files, path, imports = {}, pluginId = "plugin") {
  const bytes = getPluginFileBytes(files, path, pluginId);
  if (!bytes || bytes.length === 0) {
    throw new Error(`[plugin:${pluginId}] Empty or missing WASM binary: "${path}"`);
  }
  return instantiateWasmBytes(bytes, imports);
}

export function createWasmCodecBridge(exports) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function writeBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const ptr = exports.alloc(u8.length);
    new Uint8Array(exports.memory.buffer, ptr, u8.length).set(u8);
    return [ptr, u8.length];
  }

  function readPacked(packed) {
    if (!packed) return null;
    const big = typeof packed === "bigint" ? packed : BigInt(packed);
    if (big === 0n) return null;
    const ptr = Number((big >> 32n) & 0xffffffffn);
    const len = Number(big & 0xffffffffn);
    if (ptr <= 0 || len <= 0) return null;
    const out = new Uint8Array(exports.memory.buffer, ptr, len).slice();
    if (typeof exports.dealloc === "function") {
      exports.dealloc(ptr, len);
    }
    return out;
  }

  return {
    encoder,
    decoder,
    writeBytes,
    readPacked,
    callDetect(text) {
      if (typeof text !== "string" || !text) return false;
      const bytes = encoder.encode(text);
      const [ptr, len] = writeBytes(bytes);
      try {
        return exports.detect(ptr, len) === 1;
      } finally {
        exports.dealloc?.(ptr, len);
      }
    },
    callObfuscate(bytesOrText) {
      const bytes =
        bytesOrText instanceof Uint8Array
          ? bytesOrText
          : encoder.encode(String(bytesOrText ?? ""));
      const [ptr, len] = writeBytes(bytes);
      try {
        const out = readPacked(exports.obfuscate(ptr, len));
        if (!out) throw new Error("WASM obfuscate failed");
        return decoder.decode(out);
      } finally {
        exports.dealloc?.(ptr, len);
      }
    },
    callDeobfuscate(text) {
      const bytes = encoder.encode(String(text ?? ""));
      const [ptr, len] = writeBytes(bytes);
      try {
        const out = readPacked(exports.deobfuscate(ptr, len));
        if (!out) throw new Error("WASM deobfuscate failed");
        return out;
      } finally {
        exports.dealloc?.(ptr, len);
      }
    },
  };
}
