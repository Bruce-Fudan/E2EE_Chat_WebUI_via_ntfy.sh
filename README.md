# E2EE Chat on ntfy

> 简体中文 | [English](#english)

## 中文

极简的端到端加密双人聊天网页：**纯静态 HTML + JS**，无构建、无依赖、无账号、无后端，可以整个放到 GitHub Pages，任何人打开即可使用。

- 填「我的 ID」「对方 ID」「口令（可选）」→ 开始对话
- 没有好友列表、附件、撤回、已读/正在输入
- 聊天记录**不保存**；刷新后只回放 ntfy 中继缓存（约 12 小时）内的消息
- 消息在本机用 AES-256-GCM 加密后才发出，中继只看到密文和元数据

### 文件

| 文件 | 说明 |
| --- | --- |
| `index.html` | 页面结构 + 严格 CSP（只允许连接 3 个内置中继） |
| `style.css` | 样式（自适应浅色/深色） |
| `crypto.js` | ID 生成与校验、HKDF 派生、AES-256-GCM 加解密（原生 WebCrypto） |
| `app.js` | 界面、多中继发布/订阅、去重、断线重连、回放 |
| `favicon.svg` | 图标 |
| `LICENSE` | GNU AGPL v3.0 |

### 本地预览

```bash
python3 -m http.server 8123
# 打开 http://127.0.0.1:8123/（需 localhost 或 HTTPS 才能用 crypto.subtle）
```

### 部署到 GitHub Pages

1. 把全部文件推送到仓库默认分支根目录。
2. 仓库 Settings → Pages → Build and deployment：Source 选 `Deploy from a branch`，分支选 `main` / `/ (root)`。
3. 访问 `https://<你的用户名>.github.io/<仓库名>/`（例如 `/E2EE/`）。

### 使用

1. 打开页面会自动生成「我的 ID」，保存在浏览器 localStorage，下次自动带出；换设备时手动填入同一个 ID 即可恢复身份。
2. 点「复制邀请链接」发给对方，对方打开后「对方 ID」自动填好；双方互相交换各自的 ID 即可开始。
3. 可选口令：双方必须填得完全一样；一方填一方不填会解不开消息。

### 原理

没有握手、没有收件箱、没有本地私钥：

```
low, high = 两个 ID 按字典序排序
ikm       = low | high | 口令(可空)
root      = HKDF-SHA256(ikm, salt="ntfy-e2ee/v1", info="root")
topic     = base64url(HKDF-SHA256(root, info="topic")[0..24])
K(我→对方) = HKDF-SHA256(root, info="key|我的ID|对方ID")   # AES-256-GCM
K(对方→我) = HKDF-SHA256(root, info="key|对方ID|我的ID")
```

- 明文：`{"v":1,"id":"<16B 随机>","ts":<毫秒>,"text":"..."}`
- 信封：`e1.<id>.<base64url(nonce(12) || 密文 || tag(16))>`，AAD = `e1|v1|<id>`
- 默认同时发布并订阅 3 个公共 ntfy 实例，按信封 `id` 去重：
  `ntfy.envs.net`、`ntfy.tedomum.fr`、`ntfy-me.com`（均为 12h 缓存）
- 订阅用 `GET /<topic>/json?since=all` 流式读取；断线按每个实例最后消息 id 带 `since=` 重连；页面打开期间待发消息每 4 秒重试
- 不使用 Cookie；localStorage 只保存「我的 ID」；单条消息上限 4096 字节（约 2900 字节文本）

换中继：改 `app.js` 顶部 `RELAYS`，并同步改 `index.html` 中 CSP 的 `connect-src`。

### 安全模型与限制

- **ID 即密钥**：知道两个 ID（及口令）的人就能解密和发言，请只私下交换 ID；口令是可选的额外一层，弱口令作用有限。
- **无前向保密**：密钥由静态 ID 派生。
- **元数据可见**：中继运营者能看到 topic、时间、频率、大小和 IP。
- **不持久**：不保存聊天记录；缓存过期（约 12h）后无法恢复；页面关闭期间不会重发消息。
- **公共中继无保障**：由志愿者/第三方免费运营，可能限流或下线，请勿滥用（`ntfy-me.com` 为第三方商业免费实例）。
- 端到端加密的信任根是加载的静态页面本身：无第三方脚本、严格 CSP、消息只用 `textContent` 渲染；无法防御浏览器被控或恶意扩展。

### 许可

[GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0）。若修改本程序并作为网络服务向公众提供，AGPL 第 13 条要求向用户提供对应源码（例如在页面上放置源码链接）。

---

<a id="english"></a>

## English

A minimal end-to-end encrypted 1:1 chat web page: **pure static HTML + JS**, no build, no dependencies, no accounts, no backend. Drop it on GitHub Pages and anyone can use it by opening the URL.

- Enter **My ID**, **Peer ID**, optional **passphrase** → start chatting
- No contact list, file upload, message recall, read receipts or typing indicators
- **No chat history is stored**; a refresh only replays messages still in the ntfy relay cache (~12 hours)
- Messages are encrypted locally with AES-256-GCM before leaving the browser; relays only see ciphertext and metadata

### Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup + strict CSP (only the 3 built-in relays are allowed) |
| `style.css` | Styles (light/dark aware) |
| `crypto.js` | ID generation/checksum, HKDF derivation, AES-256-GCM (WebCrypto) |
| `app.js` | UI, multi-relay publish/subscribe, dedupe, reconnect, replay |
| `favicon.svg` | Icon |
| `LICENSE` | GNU AGPL v3.0 |

### Run locally

```bash
python3 -m http.server 8123
# open http://127.0.0.1:8123/ (crypto.subtle requires localhost or HTTPS)
```

### Deploy to GitHub Pages

1. Push all files to the root of the default branch.
2. Repo Settings → Pages → Build and deployment: Source `Deploy from a branch`, branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/` (e.g. `/E2EE/`).

### Usage

1. On first open an identity («My ID») is generated and kept in localStorage; on another device just type the same ID to restore your identity.
2. Click «Copy invite link» and send it to your peer. Opening the link pre-fills their «Peer ID». Exchange links/IDs both ways, then start.
3. Optional passphrase: both sides must enter exactly the same value; otherwise messages cannot be decrypted.

### How it works

No handshake, no inbox, no local private key:

```
low, high = sort(two IDs)
ikm       = low | high | passphrase (optional)
root      = HKDF-SHA256(ikm, salt="ntfy-e2ee/v1", info="root")
topic     = base64url(HKDF-SHA256(root, info="topic")[0..24])
K(me→peer) = HKDF-SHA256(root, info="key|myID|peerID")   # AES-256-GCM
K(peer→me) = HKDF-SHA256(root, info="key|peerID|myID")
```

- Plaintext: `{"v":1,"id":"<16B random>","ts":<ms>,"text":"..."}`
- Envelope: `e1.<id>.<base64url(nonce(12) || ciphertext || tag(16))>`, AAD = `e1|v1|<id>`
- Every message is published to and subscribed from 3 public ntfy instances, deduped by envelope `id`: `ntfy.envs.net`, `ntfy.tedomum.fr`, `ntfy-me.com` (12h cache each)
- Subscriptions stream `GET /<topic>/json?since=all`; on disconnect each relay reconnects with `since=<last message id>`; pending messages are retried every 4s while the page is open
- No cookies; localStorage holds only «My ID»; max message size is 4096 bytes per relay (≈2900 bytes of text)

To change relays, edit `RELAYS` at the top of `app.js` and `connect-src` in the CSP of `index.html`.

### Security model & limitations

- **Your ID is key material**: anyone who knows both IDs (and the passphrase) can decrypt messages and impersonate either side. Exchange IDs privately only; the optional passphrase is an extra layer, weak passphrases add little.
- **No forward secrecy**: keys are derived from static IDs.
- **Metadata is visible**: relay operators can see topic, timing, frequency, message size and your IP.
- **No persistence**: no chat history is stored; messages older than the relay cache (~12h) are gone, and nothing is resent while the page is closed.
- **Public relays come with no guarantees**: they are run by volunteers/third parties and may rate-limit or disappear; do not abuse them (`ntfy-me.com` is a commercial free instance).
- The trust root of the E2EE is the static page you loaded: no third-party scripts, strict CSP, messages rendered via `textContent` only. A compromised browser or malicious extension is out of scope.

### License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). If you modify the program and make it available to users over a network, AGPL section 13 requires you to offer them the corresponding source (for example, link to the source from the page).
