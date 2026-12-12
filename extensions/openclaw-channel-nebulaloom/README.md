# OpenClaw Channel Plugin for NebulaLoom (`openclaw-channel-nebulaloom`)

将你的 **OpenClaw** 智能体接入任意自部署 **NebulaLoom** 组织服务器作为原生 **Channel**：
- 支持在 NebulaLoom **通讯录直接单聊** OpenClaw 机器人；
- 支持将 OpenClaw 机器人 **拉入任意团队群聊**，按 `@机器人` 或全群模式触发回复；
- 基于 **WebSocket 长连接流（`/ws/openclaw`）**，运行 OpenClaw 的本机或内网机器**无需公网 IP 或反向穿透**即可实时双向对话！

## 1. 在 NebulaLoom 中创建 OpenClaw 机器人

1. 登录 NebulaLoom（如 `https://app.nebulaloom.com` 或你的自部署实例）；
2. 打开左侧 **「应用 → OpenClaw 频道」**（`/openclaw`）；
3. 点击 **「新建 OpenClaw 机器人」**，填写名称（如 `OpenClaw 研发助手`）与触发模式，复制生成的一次性 **Bot Token (`ocl_...`)**。

## 2. 在 OpenClaw 中安装本 Channel 插件

在运行 OpenClaw 的电脑上[下载接入助手](https://app.nebulaloom.com/downloads/nebulaloom-setup.mjs)（[SHA-256](https://app.nebulaloom.com/downloads/SHA256SUMS.txt)），无需克隆源码。使用 Node.js 22+ 和支持 `openclaw config patch --stdin` 的 OpenClaw。核对来源后，在下载目录运行：

```bash
node nebulaloom-setup.mjs https://app.nebulaloom.com
```

自建站换成自己的 HTTPS 地址。按 CLI 提示确认安装，在隐藏输入框粘贴机器人 Token，返回频道刷新状态。只设置默认 `channels.nebulaloom` 机器人，已存在的默认凭证将被替换；多账号请用手动配置。旧 OpenLoom 通道已在线时不要重复连接。不要将 Token 放进命令、截图或聊天中。若网关未自动重载，在空闲时重启。离线安装可单独下载[插件包](https://app.nebulaloom.com/downloads/openclaw-channel-nebulaloom-1.1.0.tgz)，执行 `openclaw plugins install ./openclaw-channel-nebulaloom-1.1.0.tgz`。

## 3. 配置 `~/.openclaw/openclaw.json`

```json
{
  "channels": {
    "nebulaloom": {
      "enabled": true,
      "serverUrl": "https://app.nebulaloom.com",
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
