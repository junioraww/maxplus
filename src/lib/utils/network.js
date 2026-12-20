import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "$lib/utils/browserShim";

function isTauriRuntime() {
  return isTauri();
}

function isLocalHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "tauri.localhost" ||
      host === "asset.localhost" ||
      host === "ipc.localhost" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return true;
  }
}

function normalizeHeaders(source) {
  const normalized = new Headers();
  if (!source) return {};
  if (source instanceof Headers) {
    source.forEach((v, k) => {
      normalized.append(k, v);
    });
  } else if (Array.isArray(source)) {
    for (const [k, v] of source) {
      normalized.append(k, String(v));
    }
  } else if (typeof source === "object") {
    for (const [k, v] of Object.entries(source)) {
      if (v !== undefined && v !== null) normalized.append(k, String(v));
    }
  }
  const out = {};
  normalized.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

function hasHeaderCaseInsensitive(headers, name) {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

async function serializeBody(body, method, headers) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") {
    return Array.from(new TextEncoder().encode(body));
  }
  if (body instanceof Uint8Array) {
    return Array.from(body);
  }
  if (body instanceof ArrayBuffer) {
    return Array.from(new Uint8Array(body));
  }
  if (ArrayBuffer.isView(body)) {
    return Array.from(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  }
  const tmpReq = new Request("http://localhost", {
    method: method === "GET" || method === "HEAD" ? "POST" : method,
    body,
  });
  const computedCt = tmpReq.headers.get("content-type");
  if (computedCt && !hasHeaderCaseInsensitive(headers, "content-type")) {
    headers["content-type"] = computedCt;
  }
  return Array.from(new Uint8Array(await tmpReq.arrayBuffer()));
}

function decodeBase64Bytes(b64) {
  if (!b64) return new Uint8Array(0);
  const binaryString = atob(b64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export async function proxyFetch(input, init = {}) {
  const isReq = typeof Request !== "undefined" && input instanceof Request;
  const url = isReq ? input.url : String(input);
  const method = (init?.method || (isReq ? input.method : "GET")).toUpperCase();
  const signal = init?.signal || (isReq ? input.signal : undefined);

  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const headers = init?.headers
    ? normalizeHeaders(init.headers)
    : isReq
      ? normalizeHeaders(input.headers)
      : {};

  let rawBody = init?.body;
  if (rawBody === undefined && isReq && method !== "GET" && method !== "HEAD") {
    rawBody = await input.clone().arrayBuffer();
  }
  const bodyBytes = await serializeBody(rawBody, method, headers);
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  let abortPromise = null;
  let onAbort = null;
  if (signal) {
    abortPromise = new Promise((_, reject) => {
      onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  try {
    const reqPromise = invoke("proxy_http_request", {
      url,
      method,
      headers: Object.keys(headers).length > 0 ? headers : null,
      body: bodyBytes,
    });
    const res = abortPromise ? await Promise.race([reqPromise, abortPromise]) : await reqPromise;
    const isNullBody =
      method === "HEAD" ||
      res.status === 204 ||
      res.status === 205 ||
      res.status === 304;
    const responseBody = isNullBody ? null : decodeBase64Bytes(res.body_base64);
    const respHeaders = new Headers();
    if (res.headers) {
      for (const [k, v] of Object.entries(res.headers)) {
        try {
          respHeaders.append(k, v);
        } catch {}
      }
    }
    return new Response(responseBody, {
      status: res.status,
      statusText: res.status_text || "",
      headers: respHeaders,
    });
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export function setupFetchProxyInterceptor() {
  if (typeof window === "undefined" || window.__maxplus_fetch_patched) return;
  window.__maxplus_fetch_patched = true;

  const originalFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input?.url || String(input));
    if (isTauriRuntime() && !isLocalHttpUrl(url)) {
      return await proxyFetch(input, init);
    }
    return originalFetch.apply(this, arguments);
  };
}
