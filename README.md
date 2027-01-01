> 请勿利用本服务从事任何违反您所在地区法律的行为。
>
> Do not use this service to engage in any activity that violates the laws of your jurisdiction.

# E2EE Chat on ntfy

端到端加密的双人聊天网页，打开即用，无需安装或注册：

**https://bruce-fudan.github.io/E2EE_Chat_WebUI_via_ntfy.sh/**

## 使用

1. 打开页面，自动生成「我的 ID」。
2. 点「复制邀请链接」发给对方；双方互相打开对方发来的链接（或直接交换 ID）。
3. 填入「对方 ID」；如使用口令，双方需填相同内容；点「开始对话」。

## 特点

- 纯网页：无账号、无安装、无好友列表、无附件、无撤回、无已读
- 消息在本机加密后才发出，中继只能看到密文
- 不保存聊天记录；刷新后只回显中继缓存里约 12 小时内的消息

## 注意

- ID 就是密钥：只私下发给对方，不要公开。知道双方 ID（和口令）的人就能读消息、冒充发言。
- 没有前向保密；中继由第三方免费提供，不保证可用性，请勿滥用。

## 许可

[AGPL-3.0](LICENSE)

---

## English

End-to-end encrypted 1:1 chat web page. Open and use — no install, no sign-up:

**https://bruce-fudan.github.io/E2EE_Chat_WebUI_via_ntfy.sh/**

### Usage

1. Open the page; your «My ID» is generated automatically.
2. Send your invite link to your peer; each of you opens the link the other sent (or just exchange IDs).
3. Enter the «Peer ID»; if you use a passphrase, both sides must enter the same one; then start chatting.

### Features

- Pure web page: no account, no install, no contacts, no file upload, no recall, no read receipts
- Messages are encrypted on your device before being sent; relays only see ciphertext
- No chat history is stored; a refresh only replays messages from the last ~12 hours of relay cache

### Notes

- Your ID is key material: share it privately only. Anyone who knows both IDs (and the passphrase) can read messages and impersonate either side.
- No forward secrecy. Relays are free third-party services with no availability guarantee; please don't abuse them.

### License

[AGPL-3.0](LICENSE)
