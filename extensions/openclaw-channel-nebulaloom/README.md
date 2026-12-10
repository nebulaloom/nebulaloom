# OpenClaw Channel Plugin for NebulaLoom (`openclaw-channel-nebulaloom`)

将你的 **OpenClaw** 智能体接入任意自部署 **NebulaLoom** 组织服务器作为原生 **Channel**：
- 支持在 NebulaLoom **通讯录直接单聊** OpenClaw 机器人；
- 支持将 OpenClaw 机器人 **拉入任意团队群聊**，按 `@机器人` 或全群模式触发回复；
- 基于 **WebSocket 长连接流（`/ws/openclaw`）**，运行 OpenClaw 的本机或内网机器**无需公网 IP 或反向穿透**即可实时双向对话！

## 1. 在 NebulaLoom 中创建 OpenClaw 机器人

1. 登录 NebulaLoom（如 `https://test.nebulaloom.com` 或你的自部署实例）；
2. 打开左侧 **「应用 → OpenClaw 频道」**（`/openclaw`）；
3. 点击 **「新建 OpenClaw 机器人」**，填写名称（如 `OpenClaw 研发助手`）与触发模式，复制生成的一次性 **Bot Token (`ocl_...`)**。

## 2. 在 OpenClaw 中安装本 Channel 插件

```bash
# 方式 A：直接从本地目录安装（假设已克隆 NebulaLoom 仓库）
openclaw plugins install ./extensions/openclaw-channel-nebulaloom

# 方式 B：复制到 OpenClaw 扩展目录
cp -R ./extensions/openclaw-channel-nebulaloom ~/.openclaw/extensions/nebulaloom
```

## 3. 配置 `~/.openclaw/openclaw.json`

```json
{
  "channels": {
    "nebulaloom": {
      "enabled": true,
      "serverUrl": "https://test.nebulaloom.com",
      "botToken": "ocl_替换为你在NebulaLoom生成的Token",
      "dmPolicy": "open",
      "groupPolicy": "open"
    }
  }
}
```

重启 OpenClaw Gateway 后，NebulaLoom 中该机器人的状态会立刻变为 **`🟢 Channel 已在线`**，此时即可：
- 在 NebulaLoom 团队消息中点击机器人发起 **1 对 1 单聊**；
- 在任意群聊点击 **「群成员 → 拉入群」** 把 OpenClaw 机器人加入群聊，输入 `@机器人名称` 即可在群里协同问答！
