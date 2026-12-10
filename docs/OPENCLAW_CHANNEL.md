# NebulaLoom × OpenClaw 频道与机器人接入指南

NebulaLoom 内置官方插件 `official.openclaw`（提供 `cap:openclaw/v1` 与 `cap:chat-bots/v1` 能力），支持两种方式无缝对接 **OpenClaw**：

---

## 模式一：OpenClaw Channel 长连接插件（推荐，无需公网 IP）

适合运行在个人电脑、Mac mini 或企业内网的 OpenClaw 实例：OpenClaw 主动发起 WebSocket 长连接到 NebulaLoom，完全无需给 OpenClaw 暴露公网端口。

1. 在 NebulaLoom 打开 **「OpenClaw 频道」**（`/openclaw`），创建机器人并获取 `ocl_...` Token。
2. 安装本仓库自带的 OpenClaw Channel 插件 [extensions/openclaw-channel-nebulaloom/](../extensions/openclaw-channel-nebulaloom/)：
   ```bash
   openclaw plugins install ./extensions/openclaw-channel-nebulaloom
   ```
3. 在 `~/.openclaw/openclaw.json` 中启用 `channels.nebulaloom`：
   ```json
   {
     "channels": {
       "nebulaloom": {
         "enabled": true,
         "serverUrl": "https://test.nebulaloom.com",
         "botToken": "ocl_your_bot_token"
       }
     }
   }
   ```
4. 重启 OpenClaw Gateway，NebulaLoom 界面将显示 **`🟢 Channel 长连接在线`**。

### OpenClaw Channel 开放协议端点（Bot Token 鉴权）

| 端点 | 方法 / 协议 | 用途 |
| :--- | :--- | :--- |
| `/ws/openclaw?token=ocl_...`（别名 `/api/openclaw/v1/stream`） | WebSocket | 接收实时 DM / 群聊 `message` 帧；支持 `ping`/`pong` 与双向 `send` 帧 |
| `/api/openclaw/v1/bot/me` | `GET` | 校验 Bot Token 并返回机器人资料与所在会话 |
| `/api/openclaw/v1/channels` | `GET` | 列出机器人当前参与的所有单聊与群聊 |
| `/api/openclaw/v1/channels/direct` | `POST` | 由 OpenClaw 主动向指定 `userId` 或 `username` 发起单聊 |
| `/api/openclaw/v1/messages` | `POST` | 向指定 `channelId` 发送文本回复（支持 `replyToId` 引用）或 `a2ui/v1` 交互卡片 |

---

## 模式二：直连 OpenClaw Gateway HTTP API（零插件安装）

如果 OpenClaw Gateway 可被 NebulaLoom 服务端访问（例如同机 `http://127.0.0.1:18789` 或内网/公网 HTTPS 地址），在 NebulaLoom 创建或编辑机器人时直接填写：
- **OpenClaw Gateway URL**：如 `http://127.0.0.1:18789`
- **Gateway Token**：OpenClaw 鉴权 Token（使用 AES-256-GCM 加密托管在 Secret Vault 中）
- **Agent ID**：默认 `main`
- **协议**：支持 OpenClaw `/v1/chat/completions`（同步直接返回回答）与 `/hooks/agent`（异步 Webhook 触发）

---

## 在团队消息中与 OpenClaw 对话与拉群

- **1 对 1 单聊**：在 IM「通讯录 / 快捷单聊」点击带 `OpenClaw` 标识的机器人，或在 `/openclaw` 页点击「立即单聊」。
- **拉入任意群聊**：在群聊顶栏「群成员 → 邀请加入本群」中直接选择 OpenClaw 机器人拉入群聊（或在 `/openclaw` 机器人卡片中一键加入/移出指定群聊）。
- **群聊触发策略**：支持配置为 **仅 `@机器人` 或引用回复时触发**（默认，防刷屏）或 **响应群内全部消息**。
