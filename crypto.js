// crypto.js — 极简 E2EE 聊天用的密码学工具（只依赖原生 WebCrypto）
//
// 方案（无握手、无收件箱）：
//   ikm   = low | high | passphrase        (low/high = 两个 ID 按字典序排序)
//   root  = HKDF-SHA256(ikm, salt="ntfy-e2ee/v1", info="root")
//   topic = base64url(HKDF(root, info="topic")[0..24])      // 192 bit，合法 ntfy topic
//   K(me→peer) = HKDF(root, info="key|" + me + "|" + peer)   // AES-256-GCM
//   K(peer→me) = HKDF(root, info="key|" + peer + "|" + me)
//   信封  = "e1." + id + "." + base64url(nonce(12) || ciphertext || tag(16))
//   AAD   = "e1|v1|" + id

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const ID_RE = /^[A-Z2-7]{28}$/;
const ENVELOPE_PREFIX = "e1";
const ENVELOPE_AAD_PREFIX = "e1|v1|";

export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function b64urlEncode(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(str) {
  if (typeof str !== "string" || str.length === 0 || /[^A-Za-z0-9_-]/.test(str)) {
    throw new Error("bad base64url");
  }
  const pad = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function utf8Length(str) {
  return encoder.encode(str).length;
}

async function idChecksum(body) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("e2ee-id|" + body)));
  return base32Encode(digest.slice(0, 2)).slice(0, 2);
}

/** 生成新的随机 ID：128 bit 随机数（26 个 base32 字符）+ 2 个校验字符。 */
export async function makeId() {
  const body = base32Encode(crypto.getRandomValues(new Uint8Array(16)));
  return body + (await idChecksum(body));
}

/** 规范化并校验用户输入的 ID；格式错误时抛异常。返回规范的大写形式。 */
export async function normalizeId(input) {
  const raw = String(input ?? "")
    .toUpperCase()
    .replace(/[\s-]/g, "");
  if (!ID_RE.test(raw)) throw new Error("invalid id");
  const body = raw.slice(0, 26);
  const check = raw.slice(26);
  if ((await idChecksum(body)) !== check) throw new Error("invalid id checksum");
  return raw;
}

/** 从（我的 ID、对方 ID、可选口令）派生出 topic 与收发方向密钥。 */
export async function deriveSession(myId, peerId, passphrase = "") {
  const my = await normalizeId(myId);
  const peer = await normalizeId(peerId);
  if (my === peer) throw new Error("same id");

  const low = my < peer ? my : peer;
  const high = my < peer ? peer : my;
  const ikm = encoder.encode(`${low}|${high}|${passphrase}`);

  const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits", "deriveKey"]);
  const rootBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("ntfy-e2ee/v1"),
      info: encoder.encode("root"),
    },
    ikmKey,
    256,
  );
  const root = await crypto.subtle.importKey("raw", rootBits, "HKDF", false, ["deriveBits", "deriveKey"]);

  const topicBits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode("topic") },
    root,
    192,
  );
  const topic = b64urlEncode(new Uint8Array(topicBits));

  const deriveKey = (info) =>
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(info) },
      root,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );

  const sendKey = await deriveKey(`key|${my}|${peer}`);
  const recvKey = await deriveKey(`key|${peer}|${my}`);

  return { topic, sendKey, recvKey };
}

/** 加密一条文本消息。返回 { id, ts, envelope }。 */
export async function encryptMessage(session, text) {
  const id = b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const payload = { v: 1, id, ts: Date.now(), text };
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: encoder.encode(ENVELOPE_AAD_PREFIX + id),
      },
      session.sendKey,
      encoder.encode(JSON.stringify(payload)),
    ),
  );
  const merged = new Uint8Array(nonce.length + ciphertext.length);
  merged.set(nonce, 0);
  merged.set(ciphertext, nonce.length);
  const envelope = `${ENVELOPE_PREFIX}.${id}.${b64urlEncode(merged)}`;
  return { id, ts: payload.ts, envelope };
}

/**
 * 尝试解密收到的信封。
 * 先尝试 recvKey（对方发来的），再尝试 sendKey（自己发出的回放）。
 * 成功返回 { id, ts, text, dir: "in" | "out" }，失败（格式不对/密钥不对/被篡改）返回 null。
 */
export async function decryptMessage(session, envelope) {
  if (typeof envelope !== "string") return null;
  const parts = envelope.split(".");
  if (parts.length !== 3 || parts[0] !== ENVELOPE_PREFIX) return null;
  const id = parts[1];
  if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return null;

  let raw;
  try {
    raw = b64urlDecode(parts[2]);
  } catch {
    return null;
  }
  if (raw.length < 12 + 16) return null;
  const nonce = raw.slice(0, 12);
  const ciphertext = raw.slice(12);
  const aad = encoder.encode(ENVELOPE_AAD_PREFIX + id);

  const tryKey = async (key, dir) => {
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key, ciphertext);
      const obj = JSON.parse(decoder.decode(plain));
      if (!obj || obj.v !== 1 || obj.id !== id || typeof obj.text !== "string") return null;
      return { id, ts: Number(obj.ts) || 0, text: obj.text, dir };
    } catch {
      return null;
    }
  };

  return (await tryKey(session.recvKey, "in")) || (await tryKey(session.sendKey, "out"));
}
