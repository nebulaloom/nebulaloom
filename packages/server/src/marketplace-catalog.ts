export interface HubCatalogItem {
  id: string;
  name: string;
  version: string;
  author: string;
  category: string;
  pricing: 'free' | 'commercial' | 'private';
  priceLabel: string;
  verifiedPublisher: boolean;
  description: string;
  installedLocally?: boolean;
}

export const DEMO_HUB_CATALOG: HubCatalogItem[] = [
  {
    id: 'official.auth-org',
    name: '账号、组织与动态权限中心',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'auth',
    pricing: 'free',
    priceLabel: '免费开源',
    verifiedPublisher: true,
    description: '一键开启企业多账号登录、部门组织架构与按角色动态配置全平台插件权限。',
  },
  {
    id: 'official.im',
    name: '团队即时通讯（IM）',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'communication',
    pricing: 'free',
    priceLabel: '免费开源',
    verifiedPublisher: true,
    description: '单聊、建群、增量同步、交互卡片渲染，暴露标准 cap:messaging/v1 能力接口。',
  },
  {
    id: 'official.oa-approval',
    name: 'OA 行政审批流',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'oa',
    pricing: 'free',
    priceLabel: '免费开源',
    verifiedPublisher: true,
    description: '请假/报销/采购审批流，自动集成 IM 群聊卡片审批与 AI 高危人工确认。',
  },
  {
    id: 'official.rtc-p2p',
    name: '免费音视频通话（WebRTC P2P）',
    version: '1.0.0',
    author: 'NebulaLoom Official',
    category: 'rtc',
    pricing: 'free',
    priceLabel: '免费开源（零外部服务）',
    verifiedPublisher: true,
    description: '零费用、零外部依赖的 WebRTC P2P 语音/视频通话与屏幕共享，复用内置实时信令直连。',
  },
];
