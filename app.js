// app.js — 极简 E2EE 聊天前端（无依赖，纯静态）
//
// 传输：公共 ntfy 实例（同时发布到多个实例，同时订阅多个实例，按消息 ID 去重）。
// 存储：localStorage 只记“我的 ID”，不存聊天记录、不存口令。

import {
  makeId,
  normalizeId,
  deriveSession,
  encryptMessage,
  decryptMessage,
  utf8Length,
} from "./crypto.js";

// 公共 ntfy 中继。换中继时同步修改 index.html 里 CSP 的 connect-src。
const RELAYS = ["ntfy.envs.net", "ntfy.tedomum.fr", "ntfy-me.com"];

const LS_KEY = "e2eechat.myId.v1";
const MAX_ENVELOPE = 4096; // ntfy 单条消息上限（字节）
const MAX_TEXT_BYTES = 2800; // 留足 JSON/随机数/Base64 膨胀余量
const EMPTY_HINT =
  "还没有消息。消息不保存在本机，刷新后只会回放中继缓存（约 12 小时）内的记录。";

const $ = (id) => document.getElementById(id);

const els = {
  setup: $("setup"),
  chat: $("chat"),
  myId: $("myId"),
  copyMyId: $("copyMyId"),
  copyInvite: $("copyInvite"),
  regenId: $("regenId"),
  peerId: $("peerId"),
  passphrase: $("passphrase"),
  startBtn: $("startBtn"),
  setupError: $("setupError"),
  leaveBtn: $("leaveBtn"),
  peerLabel: $("peerLabel"),
  status: $("status"),
  copyInvite2: $("copyInvite2"),
  messages: $("messages"),
  input: $("input"),
  sendBtn: $("sendBtn"),
  chatError: $("chatError"),
};

// ---------- 状态 ----------

let myId = "";
let peerId = "";
let session = null; // { topic, sendKey, recvKey }
let active = false;

/** @type {Map<string, {id:string, dir:"in"|"out", text:string, ts:number, status?:string}>} */
const messages = new Map();
const seen = new Set();
/** @type {Map<string, string>} 消息 id -> 待发送信封 */
const pending = new Map();
const flushing = new Set();
/** @type {Array<{host:string,status:string,lastId:string|null,attempt:number,ctrl:AbortController|null,stopped:boolean,retryTimer:number|null}>} */
let conns = [];
let retryTimer = null;
let emptyEl = null;

// ---------- 小工具 ----------

function showError(el, msg) {
  el.textContent = msg;
  el.hidden = false;
}

function hideError(el) {
  el.textContent = "";
  el.hidden = true;
}

function loadSavedId() {
  try {
    return localStorage.getItem(LS_KEY) || "";
  } catch {
    return "";
  }
}

function saveId(id) {
  try {
    localStorage.setItem(LS_KEY, id);
  } catch {
    // 无痕模式等场景下可能不可用：不影响本次会话
  }
}

function readHash() {
  const p = new URLSearchParams(location.hash.replace(/^#/, ""));
  return { id: p.get("id") || "", to: p.get("to") || "" };
}

function shareLink() {
  return `${location.href.split("#")[0]}#id=${encodeURIComponent(myId)}`;
}

function shortId(id) {
  return `${id.slice(0, 6)}…${id.slice(-4)}`;
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

async function copyText(text, btn) {
  const original = btn.dataset.label || btn.textContent;
  btn.dataset.label = original;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "已复制";
  } catch {
    btn.textContent = "复制失败";
  }
  setTimeout(() => {
    btn.textContent = original;
  }, 1200);
}

// ---------- 消息渲染 ----------

function resetMessages() {
  els.messages.replaceChildren();
  emptyEl = document.createElement("p");
  emptyEl.className = "empty";
  emptyEl.textContent = EMPTY_HINT;
  els.messages.appendChild(emptyEl);
}

function addMessage(m) {
  if (messages.has(m.id)) return;
  messages.set(m.id, m);
  if (emptyEl) {
    emptyEl.remove();
    emptyEl = null;
  }

  const wrap = document.createElement("div");
  wrap.className = "msg " + (m.dir === "out" ? "out" : "in");
  wrap.dataset.id = m.id;

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = m.text; // 只用 textContent，绝不把消息内容当 HTML

  const meta = document.createElement("div");
  meta.className = "meta";
  const time = document.createElement("span");
  time.textContent = fmtTime(m.ts);
  meta.appendChild(time);

  if (m.dir === "out") {
    const st = document.createElement("span");
    st.className = "st";
    st.textContent = m.status === "pending" ? "发送中…" : "已发送";
    meta.appendChild(st);
  }

  wrap.appendChild(bubble);
  wrap.appendChild(meta);
  els.messages.appendChild(wrap);
  els.messages.scrollTop = els.messages.scrollHeight;
}

function setBubbleStatus(id, status) {
  const m = messages.get(id);
  if (m) m.status = status;
  const st = els.messages.querySelector(`.msg[data-id="${id}"] .st`);
  if (st) st.textContent = status === "pending" ? "发送中…" : "已发送";
}

// ---------- 订阅（多个中继，各自断线重连） ----------

function updateStatus() {
  const online = conns.filter((c) => c.status === "online").length;
  const total = RELAYS.length;
  const anyOffline = conns.some((c) => c.status === "offline");
  els.status.textContent = online > 0 ? `中继 ${online}/${total} 在线` : "正在连接中继…";
  els.status.dataset.state = online > 0 ? "ok" : anyOffline ? "warn" : "wait";
  els.status.title = conns.map((c) => `${c.host}: ${c.status}`).join("\n");
}

function stopRelays() {
  for (const c of conns) {
    c.stopped = true;
    if (c.retryTimer !== null) clearTimeout(c.retryTimer);
    if (c.ctrl) {
      try {
        c.ctrl.abort();
      } catch {
        /* ignore */
      }
    }
    c.status = "offline";
  }
  conns = [];
}

function startRelays() {
  stopRelays();
  conns = RELAYS.map((host) => ({
    host,
    status: "connecting",
    lastId: null,
    attempt: 0,
    ctrl: null,
    stopped: false,
    retryTimer: null,
  }));
  conns.forEach((_, i) => connectRelay(i));
  updateStatus();
}

async function connectRelay(idx) {
  const c = conns[idx];
  if (!active || !c || c.stopped || !session) return;

  c.retryTimer = null;
  c.status = "connecting";
  updateStatus();

  const ctrl = new AbortController();
  c.ctrl = ctrl;
  const since = c.lastId ? encodeURIComponent(c.lastId) : "all";
  const url = `https://${c.host}/${session.topic}/json?since=${since}`;

  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

    const reader = res.body.getReader();
    const td = new TextDecoder();
    let buf = "";

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += td.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let item;
        try {
          item = JSON.parse(line);
        } catch {
          continue;
        }
        if (!active || c.stopped) return;
        if (item.event === "open") {
          c.status = "online";
          c.attempt = 0;
          updateStatus();
        } else if (item.event === "message") {
          if (typeof item.id === "string") c.lastId = item.id;
          if (typeof item.message === "string") ingest(item.message);
        }
      }
    }
    throw new Error("stream ended");
  } catch {
    // 主动停止 / 切换会话时直接返回；其余情况一律重连
    if (!active || c.stopped) return;
    if (ctrl.signal.aborted) return;
  }

  if (!active || c.stopped) return;
  c.status = "offline";
  c.ctrl = null;
  updateStatus();

  const delay = Math.min(8000, Math.round(800 * Math.pow(1.6, c.attempt)));
  c.attempt += 1;
  c.retryTimer = setTimeout(() => connectRelay(idx), delay);
}

// ---------- 接收与解密 ----------

async function ingest(envelope) {
  if (!session || !active) return;
  const msg = await decryptMessage(session, envelope);
  if (!msg || !active) return;
  if (seen.has(msg.id)) return;
  seen.add(msg.id);

  if (messages.has(msg.id)) {
    // 自己刚发出的消息从中继回显：HTTP 已成功时状态已经更新，这里只兜底
    if (msg.dir === "out") {
      pending.delete(msg.id);
      setBubbleStatus(msg.id, "sent");
    }
    return;
  }
  addMessage({ id: msg.id, dir: msg.dir, text: msg.text, ts: msg.ts || Date.now() });
}

// ---------- 发布（多个中继，任一成功即可） ----------

async function publishOne(host, topic, envelope) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(`https://${host}/${encodeURIComponent(topic)}`, {
      method: "POST",
      body: envelope,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      signal: ctrl.signal,
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function flushPending(id) {
  if (flushing.has(id) || !active || !session) return;
  const envelope = pending.get(id);
  if (!envelope) return;
  const topic = session.topic;

  flushing.add(id);
  try {
    const results = await Promise.all(RELAYS.map((h) => publishOne(h, topic, envelope)));
    if (!active) return;
    if (results.some(Boolean)) {
      pending.delete(id);
      setBubbleStatus(id, "sent");
    }
  } finally {
    flushing.delete(id);
  }
}

function retryPending() {
  if (!active) return;
  for (const id of [...pending.keys()]) flushPending(id);
}

async function send() {
  hideError(els.chatError);
  if (!active || !session) return;
  const text = els.input.value;
  if (!text.trim()) return;

  if (utf8Length(text) > MAX_TEXT_BYTES) {
    showError(els.chatError, "消息太长（上限约 2900 字节），请删减后再发。");
    return;
  }

  let enc;
  try {
    enc = await encryptMessage(session, text);
  } catch {
    showError(els.chatError, "加密失败，消息未发送。");
    return;
  }
  if (enc.envelope.length > MAX_ENVELOPE) {
    showError(els.chatError, "消息太长（中继单条上限 4096 字节），请删减后再发。");
    return;
  }
  if (!active) return;

  els.input.value = "";
  addMessage({ id: enc.id, dir: "out", text, ts: enc.ts, status: "pending" });
  pending.set(enc.id, enc.envelope);
  flushPending(enc.id);
}

// ---------- 进入 / 退出对话 ----------

function enterChat() {
  active = true;
  messages.clear();
  seen.clear();
  pending.clear();
  flushing.clear();

  resetMessages();
  hideError(els.chatError);
  els.input.value = "";
  els.peerLabel.textContent = shortId(peerId);
  els.peerLabel.title = peerId;

  els.setup.hidden = true;
  els.chat.hidden = false;

  startRelays();
  if (retryTimer !== null) clearInterval(retryTimer);
  retryTimer = setInterval(retryPending, 4000);
  els.input.focus();
}

function leaveChat() {
  active = false;
  stopRelays();
  if (retryTimer !== null) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
  session = null;
  pending.clear();
  flushing.clear();
  messages.clear();
  seen.clear();

  history.replaceState(null, "", location.pathname + location.search);
  els.chat.hidden = true;
  els.setup.hidden = false;
  els.passphrase.value = ""; // 口令不保留
  els.peerId.value = peerId; // 保留对方 ID，方便再次进入
  hideError(els.chatError);
}

async function start() {
  hideError(els.setupError);
  els.startBtn.disabled = true;
  try {
    let my;
    let peer;
    try {
      my = await normalizeId(els.myId.value);
    } catch {
      showError(els.setupError, "“我的 ID”格式不正确。ID 应为 28 位字母数字（A–Z、2–7），可点击“换新 ID”生成。");
      return;
    }
    try {
      peer = await normalizeId(els.peerId.value);
    } catch {
      showError(els.setupError, "“对方 ID”格式不正确，请检查是否完整粘贴（28 位，A–Z、2–7）。");
      return;
    }
    if (my === peer) {
      showError(els.setupError, "“我的 ID”和“对方 ID”不能相同。");
      return;
    }

    myId = my;
    peerId = peer;
    saveId(myId);
    els.myId.value = myId;
    els.peerId.value = myId === peer ? "" : peerId;

    let s;
    try {
      s = await deriveSession(myId, peerId, els.passphrase.value);
    } catch {
      showError(els.setupError, "密钥派生失败，请刷新页面重试。");
      return;
    }
    session = s;

    const params = new URLSearchParams({ id: myId, to: peerId });
    history.replaceState(null, "", `#${params.toString()}`);
    enterChat();
  } finally {
    els.startBtn.disabled = false;
  }
}

async function regenId() {
  if (!confirm("换新 ID 后，用旧 ID 的对话将无法再解密。确定更换？")) return;
  myId = await makeId();
  saveId(myId);
  els.myId.value = myId;
  hideError(els.setupError);
}

// ---------- 初始化 ----------

async function init() {
  let saved = loadSavedId();
  if (saved) {
    try {
      myId = await normalizeId(saved);
    } catch {
      myId = "";
    }
  }
  if (!myId) {
    myId = await makeId();
    saveId(myId);
  }
  els.myId.value = myId;

  const h = readHash();
  if (h.id && h.id !== myId) {
    els.peerId.value = h.id; // 打开别人的邀请链接：预填“对方 ID”
  } else if (h.to) {
    els.peerId.value = h.to; // 刷新自己的对话链接：恢复“对方 ID”
  }

  els.copyMyId.addEventListener("click", () => copyText(els.myId.value, els.copyMyId));
  els.copyInvite.addEventListener("click", () => copyText(shareLink(), els.copyInvite));
  els.copyInvite2.addEventListener("click", () => copyText(shareLink(), els.copyInvite2));
  els.regenId.addEventListener("click", regenId);
  els.startBtn.addEventListener("click", start);
  els.leaveBtn.addEventListener("click", leaveChat);
  els.sendBtn.addEventListener("click", send);

  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  window.addEventListener("hashchange", () => {
    if (active) return;
    const p = readHash();
    if (p.id && p.id !== myId) els.peerId.value = p.id;
    else if (p.to) els.peerId.value = p.to;
  });
}

init();
