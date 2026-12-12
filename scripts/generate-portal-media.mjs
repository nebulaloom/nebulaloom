#!/usr/bin/env node
/**
 * Automated Global Multi-Region Portal Media & Video Generator
 *
 * Spins up a clean ephemeral in-memory NebulaLoom instance per showcase locale,
 * seeds 100% native demo content (zero personal/private data), captures 6 Retina 2x
 * WebP screenshots (workbench, im, docs, meetings-qr, openclaw, studio), renders
 * CoreText-crisp 1080p intro/scene/outro frames via headless Chrome, and encodes
 * compact H.264 +faststart demo videos, WebP posters, and 15-locale WebVTT subtitles.
 *
 * Usage:
 *   node scripts/generate-portal-media.mjs
 *   node scripts/generate-portal-media.mjs --locales=en,ja
 *   node scripts/generate-portal-media.mjs --skip-video
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createNebulaLoomServer } from '../packages/server/dist/app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PORTAL_DIR = resolve(ROOT, 'portal');
const WEB_DIST_DIR = resolve(ROOT, 'apps/web/dist');

const SHOWCASE_LOCALES = ['zh-CN', 'zh-TW', 'ja', 'ko', 'id', 'hi', 'ru', 'en'];
const ALL_SUBTITLE_LOCALES = [
  'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'hi', 'ru', 'kk', 'es', 'fr', 'de',
];

const AUTO_PLUGINS = [
  'official.auth-org',
  'official.im',
  'official.oa-approval',
  'official.tasks',
  'official.docs',
  'official.rtc-p2p',
  'official.rtc-tytalk',
  'official.integrations',
  'official.openclaw',
  'official.automation',
  'official.calendar',
  'official.mail',
  'official.base',
  'official.minutes',
  'official.federation',
];

// ---------------------------------------------------------------------------
// Localized Demo Data & Cinema Captions for all 8 Showcase Locales
// ---------------------------------------------------------------------------
const LOCALE_CONFIG = {
  'zh-CN': {
    brand: '星织 · NebulaLoom',
    tagline: 'AI 原生模块化组织操作系统',
    badge: '官方多组织云站 · 1 分钟私有自部署 · 15 地区语言 · 跨站星云互联',
    adminName: '林晨',
    teammate1: '苏晴',
    teammate2: '周远',
    chatMsg1: '大家好！Q3 全球化发布方案和 15 语言门户演示已经同步到知识库，欢迎审阅。',
    chatMsg2: '收到，刚在协同文档里补完了架构检查清单，顺手发起了云节点扩容审批卡片。',
    approvalTitle: '亚太与全球边缘云节点 Q3 扩容预算',
    approvalReason: '用于香港与新加坡高可用节点及 S3 媒体加速，支撑跨区团队低延迟协作。',
    docTitle: 'Q3 全球化发布与星云互联架构方案',
    docMd: `# Q3 全球化发布与星云互联架构方案

## 1. 核心交付里程碑
- **15 地区原生语言体系**：覆盖东亚、东南亚、南亚、中亚及欧美团队，品牌随语言无缝适配。
- **跨组织与跨站点星云互联**：基于 Ed25519 签名与源站权威定序，私有站与官方云站安全互通。
- **零代码 AI 插件工坊**：业务成员直接用自然语言生成可运行的组织应用并本机实测安装。

## 2. 线上节点 SLA 指标
- **ap-hongkong**：PostgreSQL 16 + SeaweedFS S3 + Redis 7.4（✅ 运行中）
- **global-edge**：Cloudflare HTTP/3 + TLS 1.3 + WebSocket（✅ 运行中）

> 所有单聊与外部跨组织群均强制展示身份边界提示，保障数据 100% 自主可控。`,
    taskTitle: '完成 15 语言官网实机演示视频与香港节点压测',
    meetingTitle: 'Q3 产品架构评审与全球发布同步会',
    botName: 'OpenClaw 研发协同助手',
    botDesc: '连接本机 OpenClaw Agent，自动总结周报、排查日志并在群内响应 @协作。',
    studioPrompt:
      '帮我创建一个「全球客户跟进与签约台账」插件：支持按区域与负责人筛选、看板流转阶段，成单后自动发送喜报互动卡片到全员群聊，并汇总本月预计营收。',
    scenes: [
      { key: 'workbench', num: '01', title: '可定制工作台与导航栏', desc: '全项自由拖拽排序 · 0ms 热缓存直达 · 统一待办与审批总览' },
      { key: 'im', num: '02', title: '团队消息与 A2UI 交互卡片', desc: '单聊群聊与已读回执 · 群内一键审批 · 跨成员隐私严格隔离' },
      { key: 'docs', num: '03', title: '多格式协同知识库与真公式表格', desc: '文档即目录树 · Word / Univer Excel / PDF 批注与版本回滚' },
      { key: 'meetings-qr', num: '04', title: '高清会议与 Chrome 扫码免登录入会', desc: '免费 P2P + TyTalk 云会议 · 离线二维码分享 · 浏览器扫码即入' },
      { key: 'openclaw', num: '05', title: '多主体 OpenClaw 智能体与细粒度权限', desc: '成员各自接入专属 Agent · 私有/共享/全员分级与单聊白名单' },
      { key: 'studio', num: '06', title: '零代码 AI 插件工坊', desc: '自然语言生成完整插件 · 连本机真实数据验收 · 一键热安装即用' },
    ],
    outroTitle: '10 秒云端建组织，或 1 分钟 Docker 私有自部署',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  'zh-TW': {
    brand: '星織 · NebulaLoom',
    tagline: 'AI 原生模組化組織作業系統',
    badge: '官方多組織雲端 · 1 分鐘私有自部署 · 15 地區語言 · 跨站星雲互聯',
    adminName: '陳宇軒',
    teammate1: '林佳穎',
    teammate2: '張皓翔',
    chatMsg1: '大家好！Q3 全球化發布方案與 15 國語言官網展示已同步至知識庫，歡迎審閱。',
    chatMsg2: '收到，剛在協同文件補齊了架構檢核清單，並送出雲端節點擴容簽核卡片。',
    approvalTitle: '亞太與全球邊緣雲節點 Q3 擴容預算',
    approvalReason: '用於香港與新加坡高可用節點及 S3 媒體加速，支援跨區團隊低延遲協作。',
    docTitle: 'Q3 全球化發布與星雲互聯架構方案',
    docMd: `# Q3 全球化發布與星雲互聯架構方案

## 1. 核心交付里程碑
- **15 地區原生語言體系**：涵蓋東亞、東南亞、南亞、中亞與歐美團隊，品牌隨語言無縫適配。
- **跨組織與跨站點星雲互聯**：基於 Ed25519 數位簽章與源站權威定序，私有站與雲端安全互通。
- **零程式碼 AI 外掛工坊**：業務成員以自然語言生成可執行的組織應用並於本機實測安裝。

## 2. 線上節點 SLA 指標
- **ap-hongkong**：PostgreSQL 16 + SeaweedFS S3 + Redis 7.4（✅ 運行中）
- **global-edge**：Cloudflare HTTP/3 + TLS 1.3 + WebSocket（✅ 運行中）

> 所有私訊與外部跨組織群組皆強制顯示邊界安全提示，確保資料 100% 自主掌控。`,
    taskTitle: '完成 15 語言官網實機展示影片與香港節點壓測',
    meetingTitle: 'Q3 產品架構評審與全球發布同步會',
    botName: 'OpenClaw 研發協同助手',
    botDesc: '連接本機 OpenClaw Agent，自動彙整週報、排查日誌並於群組回應 @協作。',
    studioPrompt:
      '幫我建立一個「全球客戶商機與簽約台帳」外掛：支援依區域與負責人篩選、看板階段流轉，成單後自動傳送互動賀報卡片到全員群組。',
    scenes: [
      { key: 'workbench', num: '01', title: '可自訂工作台與側邊導覽列', desc: '全項目自由拖曳排序 · 0ms 快取直達 · 一屏總覽待辦與簽核' },
      { key: 'im', num: '02', title: '團隊訊息與 A2UI 互動卡片', desc: '私訊群組與已讀回執 · 群內即時簽核 · 跨成員隱私嚴格隔離' },
      { key: 'docs', num: '03', title: '多格式協同知識庫與真公式試算表', desc: '文件即目錄樹 · Word / Univer Excel / PDF 批註與版本回溯' },
      { key: 'meetings-qr', num: '04', title: '高畫質會議與 Chrome 掃碼免登入入會', desc: '免費 P2P + TyTalk 雲端會議 · 離線 QR 碼分享 · 瀏覽器掃碼即入' },
      { key: 'openclaw', num: '05', title: '多主體 OpenClaw 智慧體與權限控管', desc: '成員各自接入專屬 Agent · 私有／共享分級與私訊白名單' },
      { key: 'studio', num: '06', title: '零程式碼 AI 外掛工坊', desc: '自然語言生成完整外掛 · 本機真實資料驗收 · 一鍵熱安裝即用' },
    ],
    outroTitle: '10 秒雲端建立組織，或 1 分鐘 Docker 私有自部署',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  ja: {
    brand: 'NebulaLoom',
    tagline: 'AI ネイティブ・モジュラー協働ワークスペース',
    badge: 'マルチ組織クラウド · 1 分セルフホスト · 15 言語対応 · 拠点間フェデレーション',
    adminName: '佐藤 健太',
    teammate1: '高橋 美咲',
    teammate2: '鈴木 翔太',
    chatMsg1: '皆さん、Q3 グローバル展開計画と 15 言語ポータル構成をドキュメントに公開しました！',
    chatMsg2: '確認しました！アーキテクチャのチェックリストを更新し、クラウド増設の承認カードを送りました。',
    approvalTitle: 'APAC エッジノード Q3 リソース拡張稟議',
    approvalReason: '香港・シンガポール冗長クラスタと S3 メディア配信の低遅延化のため。',
    docTitle: 'Q3 グローバル展開・フェデレーション設計書',
    docMd: `# Q3 グローバル展開・フェデレーション設計書

## 1. 主要マイルストーン
- **15 言語ネイティブ対応**：東アジア・東南アジア・南アジア・中央アジア・欧米のチームに最適化。
- **クロスサイト Ed25519 フェデレーション**：クラウド版と自社サーバーを暗号署名で安全に相互接続。
- **ノーコード AI プラグインスタジオ**：自然言語から社内業務アプリを自動生成し、実データで即検証。

## 2. 本番クラスター稼働状況
- **ap-hongkong**：PostgreSQL 16 + SeaweedFS S3 + Redis 7.4（✅ 正常稼働）
- **global-edge**：Cloudflare HTTP/3 + TLS 1.3 + WebSocket（✅ 正常稼働）

> 外部組織とのチャットやファイル共有には常に境界バッジを表示し、データ主権を守ります。`,
    taskTitle: '15 言語ポータル実機デモ動画と香港ノード負荷試験',
    meetingTitle: 'Q3 アーキテクチャレビュー＆リリース同期会',
    botName: 'OpenClaw 開発アシスタント',
    botDesc: 'ローカルの OpenClaw Agent と接続し、週次レポート要約やグループ @メンション応答を自動化。',
    studioPrompt:
      '「グローバル商談・契約トラッカー」プラグインを作成してください。担当者別フィルタとステージボードを備え、成約時にチームチャットへ通知カードを送ります。',
    scenes: [
      { key: 'workbench', num: '01', title: 'カスタマイズ自在なホームとサイドバー', desc: 'ドラッグ並び替え・ピン留め · 0ms キャッシュ描画 · 未読と承認を一望' },
      { key: 'im', num: '02', title: 'チームメッセージ＆ A2UI 対話カード', desc: 'DM / グループ・既読確認 · チャット内で即時承認 · 厳格なプライバシー分離' },
      { key: 'docs', num: '03', title: '多形式ナレッジドキュメント＆ Excel', desc: '階層ツリー管理 · Word / Univer 数式シート / PDF 注釈・版管理' },
      { key: 'meetings-qr', num: '04', title: 'HD ビデオ会議＆ QR コード即参加', desc: '無料 P2P ＋ TyTalk 会議 · オフライン QR 生成 · Chrome でログイン不要参加' },
      { key: 'openclaw', num: '05', title: 'マルチオーナー OpenClaw エージェント', desc: '各自の AI Bot を接続 · 非公開/共有スコープと 5 段階 DM 権限管理' },
      { key: 'studio', num: '06', title: 'ノーコード AI プラグインスタジオ', desc: '自然言語で業務アプリ生成 · 実データ連携テスト · ワンクリック導入' },
    ],
    outroTitle: 'クラウドで 10 秒開始、または 1 分で自社 Docker 構築',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  ko: {
    brand: 'NebulaLoom',
    tagline: 'AI 네이티브 모듈형 조직 협업 운영체제',
    badge: '공식 멀티테넌트 클라우드 · 1분 자체 호스팅 · 15개 언어 · 크로스사이트 연합',
    adminName: '김민준',
    teammate1: '이서연',
    teammate2: '박도윤',
    chatMsg1: '팀원 여러분, Q3 글로벌 출시 계획과 15개 언어 포털 초안을 문서에 업데이트했습니다!',
    chatMsg2: '확인했습니다! 아키텍처 체크리스트를 보완하고 클라우드 노드 증설 결재 카드를 올렸습니다.',
    approvalTitle: 'APAC 엣지 클라우드 노드 Q3 증설 예산 승인',
    approvalReason: '홍콩 및 싱가포르 고가용성 노드와 S3 미디어 가속을 통한 글로벌 저지연 협업 지원.',
    docTitle: 'Q3 글로벌 출시 및 연합 아키텍처 설계서',
    docMd: `# Q3 글로벌 출시 및 연합 아키텍처 설계서

## 1. 핵심 마일스톤
- **15개 지역 언어 네이티브 지원**: 동아시아·동남아·남아시아·중앙아시아·유럽/미주 팀 맞춤 현지화.
- **Ed25519 크로스사이트 연합**: 공식 클라우드와 사내 자체 서버 간 암호화 서명 기반 안전 연동.
- **노코드 AI 플러그인 스튜디오**: 자연어로 팀 전용 업무 앱을 즉시 생성하고 로컬 데이터로 검증.

## 2. 운영 노드 SLA 현황
- **ap-hongkong**: PostgreSQL 16 + SeaweedFS S3 + Redis 7.4 (✅ 정상 운영)
- **global-edge**: Cloudflare HTTP/3 + TLS 1.3 + WebSocket (✅ 정상 운영)

> 외부 조직과의 대화 및 문서 공유는 경계 배지와 1클릭 권한 회수로 데이터 주권을 보장합니다.`,
    taskTitle: '15개 언어 포털 데모 영상 제작 및 홍콩 노드 부하 테스트',
    meetingTitle: 'Q3 제품 아키텍처 리뷰 및 글로벌 릴리스 회의',
    botName: 'OpenClaw 엔지니어링 어시스턴트',
    botDesc: '로컬 OpenClaw 에이전트와 연동하여 주간 요약, 로그 분석 및 그룹 @멘션 협업을 지원합니다.',
    studioPrompt:
      '글로벌 고객 영업 파이프라인 플러그인을 만들어 주세요. 담당자 지정, 단계별 보드 뷰, 계약 성사 시 팀 채팅으로 알림 카드를 자동 전송합니다.',
    scenes: [
      { key: 'workbench', num: '01', title: '맞춤형 홈 및 사이드바 내비게이션', desc: '드래그 정렬 및 핀 고정 · 0ms 캐시 로드 · 미확인 메시지와 결재 한눈에' },
      { key: 'im', num: '02', title: '팀 메시징 및 A2UI 인터랙티브 카드', desc: '1:1 및 그룹 채팅 · 읽음 확인 · 채팅 내 즉시 결재 · 철저한 프라이버시 격리' },
      { key: 'docs', num: '03', title: '멀티 포맷 협업 문서 및 Excel 시트', desc: '계층 문서 트리 · Word / Univer 수식 시트 / PDF 주석 및 버전 복원' },
      { key: 'meetings-qr', num: '04', title: 'HD 화상 회의 및 Chrome QR 즉시 참여', desc: '무료 WebRTC P2P + TyTalk · 오프라인 QR 코드 · 로그인 없이 브라우저 입장' },
      { key: 'openclaw', num: '05', title: '멀티 오너 OpenClaw 에이전트 제어', desc: '구성원별 전용 AI 연결 · 비공개/공유 범위 및 5단계 1:1 권한 정책' },
      { key: 'studio', num: '06', title: '노코드 AI 플러그인 스튜디오', desc: '자연어로 앱 자동 생성 · 실제 워크스페이스 데이터 테스트 · 원클릭 설치' },
    ],
    outroTitle: '클라우드 10초 시작 또는 1분 Docker 자체 호스팅',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  id: {
    brand: 'NebulaLoom',
    tagline: 'Sistem Operasi Kolaborasi Modular Berbasis AI',
    badge: 'Cloud Multi-Tim · Self-Host 1 Menit · 15 Bahasa · Federasi Lintas Server',
    adminName: 'Budi Santoso',
    teammate1: 'Siti Rahma',
    teammate2: 'Andi Pratama',
    chatMsg1: 'Halo tim! Rencana rilis global Q3 dan portal 15 bahasa sudah tersedia di Dokumen untuk ditinjau.',
    chatMsg2: 'Siap! Saya sudah melengkapi daftar periksa arsitektur dan mengirim kartu persetujuan skala node cloud.',
    approvalTitle: 'Anggaran Ekspansi Node Cloud APAC Q3',
    approvalReason: 'Peningkatan klaster Hong Kong & Singapura serta akselerasi objek S3 untuk latensi rendah.',
    docTitle: 'Arsitektur Rilis Global Q3 & Federasi Nebula',
    docMd: `# Arsitektur Rilis Global Q3 & Federasi Nebula

## 1. Pencapaian Utama
- **15 Bahasa Regional**: Pengalaman lokal penuh untuk Asia Timur, Asia Tenggara, Asia Selatan, CIS & Global.
- **Federasi Ed25519 Lintas Situs**: Hubungkan server self-hosted dengan cloud resmi secara terenkripsi.
- **Studio Plugin AI Tanpa Kode**: Bangun aplikasi internal dengan bahasa alami dan uji langsung pada data tim.

## 2. Status SLA Node Produksi
- **ap-hongkong**: PostgreSQL 16 + SeaweedFS S3 + Redis 7.4 (✅ Aktif)
- **global-edge**: Cloudflare HTTP/3 + TLS 1.3 + WebSocket (✅ Aktif)

> Setiap obrolan eksternal menampilkan lencana keamanan jelas agar kedaulatan data tetap 100% terjaga.`,
    taskTitle: 'Finalisasi video demo 15 bahasa & uji beban node Hong Kong',
    meetingTitle: 'Sinkronisasi Arsitektur Q3 & Peluncuran Global',
    botName: 'Asisten Teknis OpenClaw',
    botDesc: 'Menghubungkan agen OpenClaw lokal untuk ringkasan mingguan dan respons @mention di grup.',
    studioPrompt:
      'Buatkan plugin Pelacak Penawaran Klien dengan pemilihan rekan tim, papan tahapan transaksi, dan pengiriman kartu ringkasan otomatis ke obrolan grup.',
    scenes: [
      { key: 'workbench', num: '01', title: 'Beranda & Navigasi yang Dapat Disesuaikan', desc: 'Atur urutan & sematkan aplikasi · Muat ulang 0ms · Ringkasan pesan & tugas' },
      { key: 'im', num: '02', title: 'Obrolan Tim & Kartu Interaktif A2UI', desc: 'Pesan pribadi & grup · Tanda baca · Persetujuan langsung di ruang obrolan' },
      { key: 'docs', num: '03', title: 'Dokumen Kolaboratif, Excel & PDF', desc: 'Struktur pohon dokumen · Word / Univer Excel rumus nyata / Anotasi PDF' },
      { key: 'meetings-qr', num: '04', title: 'Rapat HD & Gabung QR Chrome Tanpa Login', desc: 'P2P Gratis + TyTalk Cloud · QR Code offline · Tamu langsung gabung lewat browser' },
      { key: 'openclaw', num: '05', title: 'Kontrol Agen OpenClaw Multi-Pemilik', desc: 'Banyak bot per anggota · Privasi pribadi/bersama · 5 tingkat izin DM' },
      { key: 'studio', num: '06', title: 'Studio Plugin AI Tanpa Kode', desc: 'Buat modul kerja dari teks alami · Uji data lokal nyata · Instal 1 klik' },
    ],
    outroTitle: 'Mulai di Cloud dalam 10 Detik, atau Self-Host Docker 1 Menit',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  hi: {
    brand: 'NebulaLoom',
    tagline: 'AI-नेटिव मॉड्यूलर संगठन सहयोग प्लेटफ़ॉर्म',
    badge: 'मल्टी-ऑर्ग क्लाउड · 1-मिनट सेल्फ़-होस्टिंग · 15 भाषाएँ · क्रॉस-साइट फ़ेडरेशन',
    adminName: 'आरव शर्मा',
    teammate1: 'अनन्या वर्मा',
    teammate2: 'रोहन मेहता',
    chatMsg1: 'नमस्ते टीम! Q3 ग्लोबल लॉन्च योजना और 15-भाषा पोर्टल ड्राफ़्ट दस्तावेज़ों में अपडेट कर दिया गया है।',
    chatMsg2: 'बढ़िया! मैंने आर्किटेक्चर चेकलिस्ट पूरी कर दी है और क्लाउड नोड विस्तार के लिए स्वीकृति कार्ड भेज दिया है।',
    approvalTitle: 'Q3 एशिया-प्रशांत क्लाउड नोड विस्तार बजट',
    approvalReason: 'हॉन्ग कॉन्ग व सिंगापुर हाई-अवेलेबिलिटी क्लस्टर और S3 स्टोरेज एक्सेलेरेशन हेतु।',
    docTitle: 'Q3 ग्लोबल लॉन्च और फ़ेडरेशन आर्किटेक्चर योजना',
    docMd: `# Q3 ग्लोबल लॉन्च और फ़ेडरेशन आर्किटेक्चर योजना

## 1. प्रमुख लक्ष्य
- **15 क्षेत्रीय भाषाएँ**: भारत, दक्षिण एशिया, पूर्व एशिया, मध्य एशिया व वैश्विक टीमों के लिए सहज स्थानीय अनुभव।
- **Ed25519 क्रॉस-साइट फ़ेडरेशन**: क्लाउड और सेल्फ़-होस्टेड सर्वरों को सुरक्षित एन्क्रिप्टेड प्रोटोकॉल से जोड़ें।
- **ज़ीरो-कोड AI प्लगइन स्टूडियो**: सामान्य भाषा में कस्टम बिज़नेस ऐप बनाएँ और लाइव डेटा पर तुरंत जाँचें।

## 2. लाइव क्लस्टर स्थिति
- **ap-hongkong**: PostgreSQL 16 + SeaweedFS S3 + Redis 7.4 (✅ सक्रिय)
- **global-edge**: Cloudflare HTTP/3 + TLS 1.3 + WebSocket (✅ सक्रिय)

> बाहरी टीमों के साथ हर चैट व दस्तावेज़ पर स्पष्ट सुरक्षा बैज रहता है और डेटा स्वामित्व 100% आपके पास।`,
    taskTitle: '15-भाषा डेमो वीडियो और हॉन्ग कॉन्ग नोड प्रदर्शन सत्यापन',
    meetingTitle: 'Q3 उत्पाद आर्किटेक्चर समीक्षा व लॉन्च सिंक',
    botName: 'OpenClaw इंजीनियरिंग सहायक',
    botDesc: 'लोकल OpenClaw एजेंट से जुड़ा है — साप्ताहिक रिपोर्ट सारांश व ग्रुप @मेंशन सहायता के लिए।',
    studioPrompt:
      'एक ग्राहक डील व कोटेशन ट्रैकर प्लगइन बनाएँ जिसमें टीम सदस्य असाइनमेंट, बोर्ड स्टेज और डील पूरी होने पर ग्रुप चैट में ऑटोमैटिक कार्ड नोटिफ़िकेशन हो।',
    scenes: [
      { key: 'workbench', num: '01', title: 'कस्टमाइज़ेबल होम और साइडबार नेविगेशन', desc: 'ऐप्स को ड्रैग व पिन करें · 0ms तेज़ रीलोड · संदेश, कार्य व स्वीकृतियाँ एक जगह' },
      { key: 'im', num: '02', title: 'टीम संदेश और इंटरैक्टिव A2UI कार्ड्स', desc: 'DM व ग्रुप चैट · रीड रिसीट्स · चैट के भीतर तुरंत स्वीकृति · सख्त निजता' },
      { key: 'docs', num: '03', title: 'सहयोगी दस्तावेज़, Excel और PDF', desc: 'नेस्टेड डॉक ट्री · Word / Univer फ़ॉर्मूला Excel / PDF टिप्पणियाँ व इतिहास' },
      { key: 'meetings-qr', num: '04', title: 'HD मीटिंग्स और Chrome QR तुरंत जॉइन', desc: 'मुफ़्त P2P + TyTalk क्लाउड · ऑफ़लाइन QR कोड · बिना लॉगिन ब्राउज़र से जुड़ें' },
      { key: 'openclaw', num: '05', title: 'मल्टी-ओनर OpenClaw AI एजेंट नियंत्रण', desc: 'हर सदस्य के निजी या साझा बॉट · 5-स्तरीय DM अनुमतियाँ व सुरक्षित लॉग' },
      { key: 'studio', num: '06', title: 'ज़ीरो-कोड AI प्लगइन स्टूडियो', desc: 'सामान्य भाषा से प्लगइन बनाएँ · लाइव लोकल डेटा जाँच · 1-क्लिक इंस्टॉल' },
    ],
    outroTitle: '10 सेकंड में क्लाउड वर्कस्पेस, या 1 मिनट में Docker सेल्फ़-होस्ट',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  ru: {
    brand: 'NebulaLoom',
    tagline: 'AI-нативная модульная платформа для совместной работы',
    badge: 'Облако для команд · Self-Host за 1 мин · 15 языков · Федерация серверов',
    adminName: 'Алексей Волков',
    teammate1: 'Елена Соколова',
    teammate2: 'Дмитрий Орлов',
    chatMsg1: 'Коллеги, план глобального релиза Q3 и локализация на 15 языков уже опубликованы в Документах!',
    chatMsg2: 'Принято! Обновила чек-лист архитектуры и отправила карточку согласования расширения облачных узлов.',
    approvalTitle: 'Бюджет расширения APAC-кластера на Q3',
    approvalReason: 'Для узлов высокой доступности в Гонконге и ускорения S3-хранилища распределённых команд.',
    docTitle: 'Архитектура релиза Q3 и межсерверная федерация',
    docMd: `# Архитектура релиза Q3 и межсерверная федерация

## 1. Ключевые вехи
- **15 региональных языков**: полная локализация для команд Центральной Азии, СНГ, Европы и Азии.
- **Федерация на Ed25519**: безопасное соединение между официальным облаком и приватными серверами.
- **Студия плагинов без кода**: генерация рабочих модулей по описанию на естественном языке с тестом на данных.

## 2. Статус продакшен-кластера
- **ap-hongkong**: PostgreSQL 16 + SeaweedFS S3 + Redis 7.4 (✅ Активен)
- **global-edge**: Cloudflare HTTP/3 + TLS 1.3 + WebSocket (✅ Активен)

> Внешние чаты и общий доступ к документам всегда маркируются защитными бейджами и отзываются в 1 клик.`,
    taskTitle: 'Подготовить демо-ролики на 15 языках и нагрузочный тест Гонконга',
    meetingTitle: 'Обзор архитектуры Q3 и синхронизация релиза',
    botName: 'Инженерный бот OpenClaw',
    botDesc: 'Подключён к локальному агенту OpenClaw: сводки недели, анализ логов и ответы по @упоминанию.',
    studioPrompt:
      'Создай плагин учёта сделок и контрактов с выбором ответственного, доской этапов и автоматической отправкой карточки победы в общий чат команды.',
    scenes: [
      { key: 'workbench', num: '01', title: 'Настраиваемая главная и боковое меню', desc: 'Перетаскивание и закрепление модулей · 0ms кеш · Сводка задач и согласований' },
      { key: 'im', num: '02', title: 'Командный чат и интерактивные A2UI-карточки', desc: 'Личные и групповые чаты · Статусы прочтения · Согласования прямо в чате' },
      { key: 'docs', num: '03', title: 'Совместные документы, Excel и PDF', desc: 'Дерево документов · Word / Univer Excel с формулами / Аннотации PDF' },
      { key: 'meetings-qr', num: '04', title: 'HD-встречи и гостевой вход по QR в Chrome', desc: 'Бесплатный P2P + TyTalk Cloud · Офлайн QR-код · Вход в браузере без логина' },
      { key: 'openclaw', num: '05', title: 'Мульти-владельческие агенты OpenClaw', desc: 'Личные и общие ИИ-боты · 5 уровней доступа к ЛС · Логи без утечки текста' },
      { key: 'studio', num: '06', title: 'ИИ-студия плагинов без кода', desc: 'Создание модулей текстом · Проверка на реальных данных · Установка в 1 клик' },
    ],
    outroTitle: 'Облако за 10 секунд или свой Docker-сервер за 1 минуту',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
  en: {
    brand: 'NebulaLoom',
    tagline: 'AI-Native Modular Organization Operating System',
    badge: 'Multi-Org Cloud · 1-Min Self-Hosting · 15 Locales · Cross-Site Federation',
    adminName: 'Alex Rivera',
    teammate1: 'Maya Chen',
    teammate2: 'Liam Parker',
    chatMsg1: 'Hey team! The Q3 Global Launch spec and 15-locale portal showcase are live in Docs for review.',
    chatMsg2: 'On it — updated the architecture checklist and sent the Q3 edge node expansion approval card right below.',
    approvalTitle: 'Q3 APAC & Global Edge Cluster Expansion',
    approvalReason: 'Scale Hong Kong & Singapore HA nodes plus S3 media acceleration for low-latency collaboration.',
    docTitle: 'Q3 Global Launch & Nebula Federation Blueprint',
    docMd: `# Q3 Global Launch & Nebula Federation Blueprint

## 1. Core Milestones
- **15 Regional Locales**: Native UI across East Asia, SE Asia, South Asia, Central Asia/CIS, Europe & Americas.
- **Ed25519 Cross-Site Federation**: Connect self-hosted servers and official cloud seamlessly via signed @user@domain links.
- **Zero-Code AI Plugin Studio**: Describe internal apps in plain language, test against live workspace data, and install in 1 click.

## 2. Production Cluster SLA
- **ap-hongkong**: PostgreSQL 16 + SeaweedFS S3 + Redis 7.4 (✅ Healthy)
- **global-edge**: Cloudflare HTTP/3 + TLS 1.3 + WebSocket (✅ Healthy)

> External conversations and shared docs enforce clear boundary badges with 1-click access revocation.`,
    taskTitle: 'Ship 15-locale portal demo videos and verify HK cluster load test',
    meetingTitle: 'Q3 Architecture Review & Global Release Sync',
    botName: 'OpenClaw Engineering Agent',
    botDesc: 'Bridged to local OpenClaw agent for weekly digests, log triage, and group @mention workflows.',
    studioPrompt:
      'Build a Global Deal & Contract Tracker plugin with teammate assignment, board stages, live revenue totals, and automatic deal-won summary cards posted to team chat.',
    scenes: [
      { key: 'workbench', num: '01', title: 'Customizable Home & Sidebar Navigation', desc: 'Drag-reorder & pin any module · 0ms hot cache · Unified inbox, tasks & approvals' },
      { key: 'im', num: '02', title: 'Team Messaging & Interactive A2UI Cards', desc: 'DMs, groups & read receipts · Approve requests inline · Strict private DM isolation' },
      { key: 'docs', num: '03', title: 'Collaborative Docs, Univer Excel & PDF', desc: 'Nested doc-as-folder tree · Word (.docx), live formulas & version history' },
      { key: 'meetings-qr', num: '04', title: 'HD Meetings & Zero-Login Chrome QR Join', desc: 'Free WebRTC P2P + TyTalk Cloud · Offline QR code · Instant browser guest join' },
      { key: 'openclaw', num: '05', title: 'Multi-Owner OpenClaw AI Agents & ACLs', desc: 'Multiple bots per member · Private/Shared scopes · 5-tier DM policy & redacted logs' },
      { key: 'studio', num: '06', title: 'Zero-Code AI Plugin Studio', desc: 'Generate plugins in plain English · Test with live local data · 1-click install' },
    ],
    outroTitle: 'Start on Cloud in 10s — or Self-Host with Docker in 1 Min',
    outroSub: 'app.nebulaloom.com · test.nebulaloom.com · github.com/nebulaloom',
  },
};

// Subtitle cues for all 15 locales (matches exact 33.8s video timeline!)
const EXTRA_SUBTITLES = {
  th: [
    'NebulaLoom — แพลตฟอร์มทำงานร่วมกันแบบโมดูลาร์พร้อม AI รองรับ 15 ภาษา',
    'ปรับแต่งหน้าหลักและแถบเมนูได้อิสระ โหลดซ้ำ 0ms รวมแชต งาน และการอนุมัติไว้ในจอเดียว',
    'แชตทีมพร้อมการ์ดอนุมัติ A2UI แบบโต้ตอบได้ และแยกความเป็นส่วนตัวของแต่ละสมาชิกอย่างเข้มงวด',
    'เอกสารความรู้แบบโฟลเดอร์ รองรับ Word, สูตร Excel (Univer) และคำอธิบายประกอบ PDF',
    'ประชุมวิดีโอ P2P ฟรีและ TyTalk Cloud พร้อม QR Code ให้แขกเข้าร่วมผ่าน Chrome ได้ทันทีไม่ต้องล็อกอิน',
    'เชื่อมต่อบอต OpenClaw หลายตัวต่อสมาชิก พร้อมสิทธิ์แชตเดี่ยว 5 ระดับและการ @เรียกใช้ในกลุ่ม',
    'สร้างปลั๊กอินงานด้วย AI แบบไม่ต้องเขียนโค้ด ทดสอบกับข้อมูลจริงและติดตั้งได้ในคลิกเดียว',
    'สร้างองค์กรบนคลาวด์ใน 10 วินาที หรือโฮสต์เองด้วย Docker ใน 1 นาที — nebulaloom.com',
  ],
  vi: [
    'NebulaLoom — Nền tảng cộng tác mô-đun tích hợp AI hỗ trợ 15 ngôn ngữ',
    'Tùy chỉnh trang chủ và thanh điều hướng, tải lại 0ms, gom tin nhắn, công việc và phê duyệt',
    'Nhắn tin nhóm cùng thẻ phê duyệt tương tác A2UI và cô lập quyền riêng tư chặt chẽ',
    'Kho tài liệu phân cấp hỗ trợ Word (.docx), bảng tính Excel công thức thật và ghi chú PDF',
    'Họp video HD qua P2P miễn phí & TyTalk Cloud, quét mã QR tham gia ngay trên Chrome không cần đăng nhập',
    'Kết nối nhiều trợ lý OpenClaw cho từng thành viên với 5 mức phân quyền tin nhắn riêng',
    'Tạo plugin nghiệp vụ bằng ngôn ngữ tự nhiên không cần code, kiểm thử dữ liệu thật và cài đặt 1 chạm',
    'Khởi tạo không gian Cloud trong 10 giây hoặc tự triển khai Docker trong 1 phút — nebulaloom.com',
  ],
  ms: [
    'NebulaLoom — Platform Kolaborasi Modular Berkuasa AI dengan 15 Bahasa',
    'Sesuaikan halaman utama dan bar sisi, muat semula 0ms, satukan mesej, tugasan dan kelulusan',
    'Sembang pasukan dengan kad kelulusan interaktif A2UI serta pengasingan privasi peribadi',
    'Dokumen kolaboratif berstruktur dengan Word, helaian formula Excel Univer dan anotasi PDF',
    'Mesyuarat video HD P2P Percuma & TyTalk Cloud bersama kod QR untuk sertai terus di Chrome tanpa log masuk',
    'Sambungkan pelbagai ejen OpenClaw bagi setiap ahli dengan 5 tahap kawalan DM dan @sebutan kumpulan',
    'Bina pemalam kerja tanpa kod menggunakan AI, uji pada data tempatan sebenar dan pasang dalam 1 klik',
    'Mulakan ruang kerja awan dalam 10 saat atau hos sendiri dengan Docker dalam 1 minit — nebulaloom.com',
  ],
  kk: [
    'NebulaLoom — 15 тілді қолдайтын AI-модульдік бірлескен жұмыс платформасы',
    'Басты бет пен бүйірлік мәзірді баптау, 0ms кэшпен ашу, чат, тапсырма және келісулер бір экранда',
    'Топтық хабарламалар, интерактивті A2UI келісу карталары және жеке хаттарды қатаң оқшаулау',
    'Бірлескен құжаттар ағашы: Word, нақты формулалы Excel (Univer) және PDF түсініктемелері',
    'Тегін P2P және TyTalk бейнежиналыстары: Chrome арқылы тіркелмей QR-кодпен бірден қосылу',
    'Әр мүшеге арналған бірнеше OpenClaw AI агенті, 5 деңгейлі жеке чат рұқсаты және топта @шақыру',
    'Кодсыз AI плагин студиясы: табиғи тілмен модуль жасау, нақты дерекпен тексеру және 1 рет басып орнату',
    'Бұлтта 10 секундта бастаңыз немесе 1 минутта Docker-мен өз серверіңізге орнатыңыз — nebulaloom.com',
  ],
  es: [
    'NebulaLoom — Sistema Operativo Colaborativo Modular con IA en 15 idiomas',
    'Personaliza inicio y barra lateral con recarga en 0ms, bandeja unificada, tareas y aprobaciones',
    'Mensajería de equipo con tarjetas interactivas A2UI y aislamiento estricto de mensajes privados',
    'Base de conocimiento jerárquica con Word (.docx), hojas Excel Univer con fórmulas y anotación PDF',
    'Reuniones HD en WebRTC P2P gratis y TyTalk Cloud con código QR para invitados en Chrome sin registro',
    'Múltiples agentes OpenClaw por miembro con privacidad granular y 5 niveles de control de mensajes directos',
    'Estudio de Plugins con IA sin código: describe tu herramienta, pruébala con datos reales e instálala en 1 clic',
    'Crea tu espacio en la nube en 10s o autohospédalo con Docker en 1 minuto — nebulaloom.com',
  ],
  fr: [
    'NebulaLoom — OS Collaboratif Modulaire Natif IA disponible en 15 langues',
    'Accueil et barre latérale personnalisables, rechargement 0ms, messages, tâches et validations réunis',
    'Messagerie d’équipe avec cartes interactives A2UI et isolation stricte de la confidentialité',
    'Base documentaire arborescente avec Word (.docx), tableur Excel Univer à formules et annotations PDF',
    'Réunions HD WebRTC P2P gratuit & TyTalk Cloud avec QR code hors ligne pour rejoindre sur Chrome sans compte',
    'Plusieurs agents OpenClaw par membre avec portées privée/partagée et 5 niveaux d’autorisation DM',
    'Studio de Plugins IA sans code : générez des apps métier en langage naturel, testez en direct et installez en 1 clic',
    'Démarrez dans le cloud en 10s ou auto-hébergez via Docker en 1 minute — nebulaloom.com',
  ],
  de: [
    'NebulaLoom — KI-natives modulares Kollaborations-OS in 15 Sprachen',
    'Anpassbare Startseite & Seitenleiste, 0ms Hot-Cache, Nachrichten, Aufgaben und Freigaben vereint',
    'Team-Chat mit interaktiven A2UI-Freigabekarten und strikter Privatsphäre für Direktnachrichten',
    'Hierarchische Wissensdatenbank mit Word (.docx), Univer-Excel-Formeln und PDF-Anmerkungen',
    'HD-Meetings per kostenlosem WebRTC P2P & TyTalk Cloud mit Offline-QR-Code für Chrome-Gäste ohne Login',
    'Mehrere OpenClaw-KI-Agenten pro Mitglied mit privaten/geteilten Bereichen und 5-stufigen DM-Regeln',
    'Zero-Code KI-Plugin-Studio: Apps in Alltagssprache erstellen, mit echten Daten testen und per 1-Klick installieren',
    'In 10 Sekunden in der Cloud starten oder in 1 Minute per Docker selbst hosten — nebulaloom.com',
  ],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function runCmd(cmd, args, opts = {}) {
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += d.toString()));
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res({ stdout, stderr });
      else rej(new Error(`${cmd} failed (exit ${code}): ${stderr.slice(-800)}`));
    });
  });
}

async function loadPlaywrightCore() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    '/Users/daxing/.openclaw/extensions/diffs/node_modules/playwright-core/index.mjs',
    resolve(ROOT, 'node_modules/playwright-core/index.mjs'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) {
      return await import(pathToFileURL(p).href);
    }
  }
  return await import('playwright-core');
}

function resolveChromeExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function invokeAs(baseUrl, token, pluginId, action, payload = {}) {
  const res = await fetch(`${baseUrl}/api/plugins/${pluginId}/actions/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Action ${pluginId}/${action} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json.result ?? json;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatVttTime(sec) {
  const totalMs = Math.round(sec * 1000);
  const ms = totalMs % 1000;
  const s = Math.floor(totalMs / 1000) % 60;
  const m = Math.floor(totalMs / 60000) % 60;
  const h = Math.floor(totalMs / 3600000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function writeSubtitleFile(locale) {
  const outDir = resolve(PORTAL_DIR, 'videos');
  mkdirSync(outDir, { recursive: true });
  let lines;
  if (LOCALE_CONFIG[locale]) {
    const cfg = LOCALE_CONFIG[locale];
    lines = [
      `${cfg.brand} — ${cfg.tagline}`,
      ...cfg.scenes.map((sc) => `${sc.title} · ${sc.desc}`),
      cfg.outroTitle,
    ];
  } else {
    lines = EXTRA_SUBTITLES[locale] || EXTRA_SUBTITLES.es;
  }

  // Matches exact 8-slide xfade timeline:
  // Slide durations: [3.6, 4.6, 4.6, 4.6, 4.6, 4.6, 4.6, 3.8], transition = 0.45s
  // Slide start offsets: 0, 3.15, 7.30, 11.45, 15.60, 19.75, 23.90, 28.05 -> end 31.85s
  const cues = [
    [0.15, 3.1],
    [3.25, 7.2],
    [7.4, 11.35],
    [11.55, 15.5],
    [15.7, 19.65],
    [19.85, 23.8],
    [24.0, 27.95],
    [28.15, 31.7],
  ];

  let vtt = 'WEBVTT\n\n';
  for (let i = 0; i < cues.length; i++) {
    vtt += `${i + 1}\n${formatVttTime(cues[i][0])} --> ${formatVttTime(cues[i][1])}\n${lines[i]}\n\n`;
  }
  const dest = resolve(outDir, `subs-${locale}.vtt`);
  writeFileSync(dest, vtt, 'utf8');
}

// ---------------------------------------------------------------------------
// Seed Ephemeral Server for One Showcase Locale
// ---------------------------------------------------------------------------
async function seedLocaleServer(locale) {
  const cfg = LOCALE_CONFIG[locale];
  const bundle = await createNebulaLoomServer({
    webDistDir: WEB_DIST_DIR,
    autoEnablePlugins: AUTO_PLUGINS,
    vaultMasterKey: 'nebulaloom-portal-media-generator-key-01',
  });
  const port = await getFreePort();
  const running = await bundle.listen({ host: '127.0.0.1', port });
  const baseUrl = running.url;

  // 1. Setup admin
  const setupRes = await fetch(`${baseUrl}/api/auth/setup-admin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'alex',
      displayName: cfg.adminName,
      password: 'Password123!',
    }),
  });
  const setCookie = setupRes.headers.get('set-cookie') || '';
  const cookieMatch = setCookie.match(/^([^=]+)=([^;]+)/);
  const sessionCookie = cookieMatch ? { name: cookieMatch[1], value: cookieMatch[2] } : null;
  const setupJson = await setupRes.json();
  const adminToken = setupJson.session.token;

  // 2. Create teammates
  const u1 = await invokeAs(baseUrl, adminToken, 'official.auth-org', 'create_user', {
    username: 'maya',
    displayName: cfg.teammate1,
    password: 'Password123!',
    roles: ['member'],
  });
  await invokeAs(baseUrl, adminToken, 'official.auth-org', 'create_user', {
    username: 'liam',
    displayName: cfg.teammate2,
    password: 'Password123!',
    roles: ['member'],
  });
  const loginMaya = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'maya', password: 'Password123!' }),
  });
  const mayaToken = (await loginMaya.json()).session.token;
  const mayaId = u1.user?.id || u1.id;

  // 3. IM messages + inline interactive A2UI approval card
  const channelsRes = await invokeAs(baseUrl, adminToken, 'official.im', 'list_channels');
  const generalChannel = (channelsRes.channels || [])[0];
  const channelId = generalChannel?.id || 'chn_general';

  await invokeAs(baseUrl, adminToken, 'official.im', 'send_message', {
    channelId,
    text: cfg.chatMsg1,
  });
  await invokeAs(baseUrl, mayaToken, 'official.im', 'send_message', {
    channelId,
    text: cfg.chatMsg2,
  });
  await invokeAs(baseUrl, mayaToken, 'official.oa-approval', 'create_approval', {
    type: 'procurement',
    title: cfg.approvalTitle,
    amount: 4800,
    reason: cfg.approvalReason,
    channelId,
  });

  // 4. Collaborative Knowledge Doc
  const spacesRes = await invokeAs(baseUrl, adminToken, 'official.docs', 'list_spaces').catch(() => ({ spaces: [] }));
  const spaceId = spacesRes.spaces?.[0]?.id || 'spc_eng';
  const createdDoc = await invokeAs(baseUrl, adminToken, 'official.docs', 'create_doc', {
    spaceId,
    docType: 'doc',
    title: cfg.docTitle,
  });
  const docId = createdDoc.doc.id;
  await invokeAs(baseUrl, adminToken, 'official.docs', 'update_doc', {
    docId,
    title: cfg.docTitle,
    contentMd: cfg.docMd,
    changeSummary: 'Initial launch blueprint',
  });

  // 5. Task on board
  await invokeAs(baseUrl, adminToken, 'official.tasks', 'create_task', {
    title: cfg.taskTitle,
    priority: 'p1',
    status: 'in_progress',
    assigneeId: mayaId,
  }).catch(() => {});

  // 6. Active Free WebRTC P2P Meeting (with real offline QR shareToken)
  await invokeAs(baseUrl, adminToken, 'official.rtc-p2p', 'start_meeting', {
    roomName: cfg.meetingTitle,
    callType: 'video',
  });

  // 7. Connected Multi-Owner OpenClaw Bot + live WebSocket stream
  const createdBot = await invokeAs(baseUrl, adminToken, 'official.openclaw', 'create_bot', {
    name: cfg.botName,
    handle: 'openclaw-eng',
    description: cfg.botDesc,
    groupTriggerMode: 'mention',
    visibility: 'shared',
    sharedUserIds: mayaId ? [mayaId] : [],
    dmPolicy: 'shared',
  });
  const botToken = createdBot.botToken;
  let botWs = null;
  if (botToken) {
    const wsUrl = baseUrl.replace('http://', 'ws://') + `/ws/openclaw?token=${encodeURIComponent(botToken)}`;
    botWs = new WebSocket(wsUrl);
    await new Promise((resolveWs) => {
      const t = setTimeout(resolveWs, 2500);
      botWs.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'hello') {
            clearTimeout(t);
            resolveWs();
          }
        } catch {}
      });
      botWs.addEventListener('error', () => {
        clearTimeout(t);
        resolveWs();
      });
    });
  }

  return {
    running,
    baseUrl,
    sessionCookie,
    adminToken,
    docId,
    cleanup: async () => {
      try {
        botWs?.close();
      } catch {}
      await running.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Cinema HTML Slide Renderer (1920x1080 rendered natively by Chrome CoreText)
// ---------------------------------------------------------------------------
function buildIntroSlideHtml(cfg, workbenchDataUrl) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1920px; height: 1080px; overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Kohinoor Devanagari", "Helvetica Neue", sans-serif;
      background: radial-gradient(ellipse 80% 65% at 16% 12%, rgba(99,102,241,0.34), transparent 58%),
                  radial-gradient(ellipse 65% 60% at 88% 85%, rgba(56,189,248,0.22), transparent 55%),
                  #050816;
      color: #f8fafc;
      display: grid; grid-template-columns: 790px 1fr; align-items: center; gap: 48px; padding: 64px 76px;
    }
    .left { display: flex; flex-direction: column; gap: 24px; }
    .brand-row { display: flex; align-items: center; gap: 18px; }
    .logo { width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 18px 40px -10px rgba(99,102,241,0.75); }
    .brand-name { font-size: 36px; font-weight: 850; letter-spacing: -0.02em; color: #fff; }
    .pill {
      display: inline-flex; align-items: center; gap: 10px; align-self: flex-start;
      padding: 10px 18px; border-radius: 999px;
      background: rgba(99,102,241,0.16); border: 1px solid rgba(129,140,248,0.42);
      color: #c7d2fe; font-size: 18px; font-weight: 600;
    }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #34d399; box-shadow: 0 0 12px #34d399; }
    h1 {
      font-size: 56px; font-weight: 850; line-height: 1.18; letter-spacing: -0.025em;
      background: linear-gradient(180deg, #ffffff 35%, #c7d2fe 78%, #7dd3fc 100%);
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }
    .sub { font-size: 22px; color: #cbd5e1; line-height: 1.55; }
    .tags { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
    .tag {
      padding: 9px 16px; border-radius: 12px; background: rgba(15,23,42,0.8);
      border: 1px solid rgba(148,163,184,0.22); font-size: 17px; color: #e2e8f0; font-weight: 600;
    }
    .right {
      position: relative;
      border-radius: 22px; padding: 3px;
      background: linear-gradient(135deg, rgba(129,140,248,0.75), rgba(56,189,248,0.45), rgba(148,163,184,0.2));
      box-shadow: 0 40px 90px -20px rgba(2,6,23,0.95);
    }
    .shot-wrap { border-radius: 19px; overflow: hidden; background: #0b1120; }
    .shot-bar { height: 34px; background: #0f172a; display: flex; align-items: center; gap: 8px; padding: 0 16px; border-bottom: 1px solid rgba(148,163,184,0.16); }
    .shot-bar i { width: 10px; height: 10px; border-radius: 50%; display: block; }
    .shot-bar i:nth-child(1){background:#ef4444;} .shot-bar i:nth-child(2){background:#f59e0b;} .shot-bar i:nth-child(3){background:#22c55e;}
    .shot-bar span { margin-left: 10px; color: #94a3b8; font-size: 13px; font-family: ui-monospace, monospace; }
    .shot-wrap img { display: block; width: 100%; height: auto; }
  </style></head><body>
    <div class="left">
      <div class="brand-row">
        <svg class="logo" viewBox="0 0 512 512" fill="none">
          <defs>
            <linearGradient id="g0" x1="36" y1="24" x2="476" y2="488" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1E1B4B"/><stop offset="52%" stop-color="#4338CA"/><stop offset="100%" stop-color="#6D28D9"/></linearGradient>
            <linearGradient id="g1" x1="120" y1="120" x2="392" y2="392" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FFF"/><stop offset="100%" stop-color="#38BDF8"/></linearGradient>
            <linearGradient id="g2" x1="392" y1="120" x2="120" y2="392" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FFF"/><stop offset="100%" stop-color="#A78BFA"/></linearGradient>
          </defs>
          <rect x="16" y="16" width="480" height="480" rx="114" fill="url(#g0)"/>
          <g transform="translate(256 256) rotate(-45)"><rect x="-136" y="-60" width="272" height="120" rx="40" stroke="url(#g2)" stroke-width="36"/></g>
          <g transform="translate(256 256) rotate(45)"><rect x="-136" y="-60" width="272" height="120" rx="40" stroke="url(#g1)" stroke-width="36"/></g>
          <circle cx="256" cy="256" r="16" fill="#7DD3FC"/>
        </svg>
        <div class="brand-name">${escapeHtml(cfg.brand)}</div>
      </div>
      <div class="pill"><span class="dot"></span><span>${escapeHtml(cfg.badge)}</span></div>
      <h1>${escapeHtml(cfg.tagline)}</h1>
      <div class="sub">${escapeHtml(cfg.outroTitle)}</div>
      <div class="tags">
        <span class="tag">✓ 14+ Modular Plugins</span>
        <span class="tag">✓ AI Plugin Studio</span>
        <span class="tag">✓ Ed25519 Federation</span>
      </div>
    </div>
    <div class="right">
      <div class="shot-wrap">
        <div class="shot-bar"><i></i><i></i><i></i><span>app.nebulaloom.com</span></div>
        <img src="${workbenchDataUrl}" />
      </div>
    </div>
  </body></html>`;
}

function buildSceneSlideHtml(cfg, scene, screenshotDataUrl) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1920px; height: 1080px; overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Kohinoor Devanagari", "Helvetica Neue", sans-serif;
      background: radial-gradient(ellipse 70% 50% at 50% 0%, rgba(99,102,241,0.22), transparent 65%), #050816;
      color: #f8fafc;
      display: flex; flex-direction: column; align-items: center; justify-content: space-between;
      padding: 26px 56px 28px;
    }
    .stage {
      width: 1472px; height: 920px; border-radius: 18px; padding: 2px;
      background: linear-gradient(135deg, rgba(129,140,248,0.6), rgba(56,189,248,0.32), rgba(148,163,184,0.18));
      box-shadow: 0 36px 80px -24px rgba(2,6,23,0.95);
    }
    .stage-inner { width: 100%; height: 100%; border-radius: 16px; overflow: hidden; background: #020617; }
    .stage-inner img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .caption {
      width: 1472px; display: flex; align-items: center; justify-content: space-between; gap: 24px;
      padding: 16px 28px; border-radius: 16px;
      background: rgba(15,23,42,0.92); border: 1px solid rgba(129,140,248,0.32);
    }
    .cap-left { display: flex; align-items: center; gap: 18px; min-width: 0; }
    .num {
      padding: 6px 14px; border-radius: 10px; font-family: ui-monospace, monospace;
      font-size: 20px; font-weight: 800; color: #a5b4fc;
      background: rgba(99,102,241,0.22); border: 1px solid rgba(129,140,248,0.4);
    }
    .title { font-size: 26px; font-weight: 800; color: #ffffff; }
    .desc { font-size: 18px; color: #cbd5e1; margin-top: 2px; }
    .brand-pill {
      font-size: 17px; font-weight: 700; color: #7dd3fc; white-space: nowrap;
      padding: 7px 14px; border-radius: 999px; background: rgba(56,189,248,0.12);
      border: 1px solid rgba(56,189,248,0.3);
    }
  </style></head><body>
    <div class="stage"><div class="stage-inner"><img src="${screenshotDataUrl}" /></div></div>
    <div class="caption">
      <div class="cap-left">
        <div class="num">${escapeHtml(scene.num)} / 06</div>
        <div>
          <div class="title">${escapeHtml(scene.title)}</div>
          <div class="desc">${escapeHtml(scene.desc)}</div>
        </div>
      </div>
      <div class="brand-pill">${escapeHtml(cfg.brand)}</div>
    </div>
  </body></html>`;
}

function buildOutroSlideHtml(cfg) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1920px; height: 1080px; overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Kohinoor Devanagari", "Helvetica Neue", sans-serif;
      background: radial-gradient(ellipse 75% 60% at 50% 42%, rgba(99,102,241,0.34), rgba(56,189,248,0.14) 55%, #050816 100%);
      color: #f8fafc;
      display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 28px; padding: 80px;
    }
    .logo { width: 96px; height: 96px; border-radius: 24px; box-shadow: 0 24px 60px -12px rgba(99,102,241,0.85); }
    .brand { font-size: 46px; font-weight: 850; letter-spacing: -0.025em; }
    h1 {
      font-size: 56px; font-weight: 850; max-width: 1380px; line-height: 1.2;
      background: linear-gradient(180deg, #ffffff 35%, #c7d2fe 78%, #7dd3fc 100%);
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }
    .urls {
      display: flex; gap: 20px; margin-top: 12px;
    }
    .url-box {
      padding: 16px 30px; border-radius: 14px; font-size: 24px; font-weight: 700;
      font-family: ui-monospace, monospace;
      background: rgba(15,23,42,0.86); border: 1px solid rgba(129,140,248,0.45); color: #e0e7ff;
    }
    .url-box.primary {
      background: linear-gradient(135deg, #4f46e5, #0ea5e9); color: #fff; border-color: transparent;
    }
    .badge { font-size: 21px; color: #94a3b8; margin-top: 8px; }
  </style></head><body>
    <svg class="logo" viewBox="0 0 512 512" fill="none">
      <defs>
        <linearGradient id="o0" x1="36" y1="24" x2="476" y2="488" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1E1B4B"/><stop offset="52%" stop-color="#4338CA"/><stop offset="100%" stop-color="#6D28D9"/></linearGradient>
        <linearGradient id="o1" x1="120" y1="120" x2="392" y2="392" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FFF"/><stop offset="100%" stop-color="#38BDF8"/></linearGradient>
        <linearGradient id="o2" x1="392" y1="120" x2="120" y2="392" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FFF"/><stop offset="100%" stop-color="#A78BFA"/></linearGradient>
      </defs>
      <rect x="16" y="16" width="480" height="480" rx="114" fill="url(#o0)"/>
      <g transform="translate(256 256) rotate(-45)"><rect x="-136" y="-60" width="272" height="120" rx="40" stroke="url(#o2)" stroke-width="36"/></g>
      <g transform="translate(256 256) rotate(45)"><rect x="-136" y="-60" width="272" height="120" rx="40" stroke="url(#o1)" stroke-width="36"/></g>
      <circle cx="256" cy="256" r="16" fill="#7DD3FC"/>
    </svg>
    <div class="brand">${escapeHtml(cfg.brand)}</div>
    <h1>${escapeHtml(cfg.outroTitle)}</h1>
    <div class="urls">
      <div class="url-box primary">app.nebulaloom.com</div>
      <div class="url-box">test.nebulaloom.com</div>
      <div class="url-box">hub.nebulaloom.com</div>
    </div>
    <div class="badge">${escapeHtml(cfg.badge)}</div>
  </body></html>`;
}

// ---------------------------------------------------------------------------
// Capture & Encode One Showcase Locale
// ---------------------------------------------------------------------------
async function processShowcaseLocale(browser, locale, { skipVideo }) {
  const cfg = LOCALE_CONFIG[locale];
  const workTmp = mkdtempSync(join(tmpdir(), `nl-media-${locale}-`));
  const screensDir = resolve(PORTAL_DIR, 'screens', locale);
  const videosDir = resolve(PORTAL_DIR, 'videos');
  mkdirSync(screensDir, { recursive: true });
  mkdirSync(videosDir, { recursive: true });

  console.log(`\n▶ [${locale}] Booting clean ephemeral seeded server...`);
  const env = await seedLocaleServer(locale);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale,
  });

  try {
    if (env.sessionCookie) {
      await context.addCookies([
        {
          name: env.sessionCookie.name,
          value: env.sessionCookie.value,
          url: env.baseUrl,
        },
      ]);
    }
    await context.addInitScript(
      ({ loc }) => {
        window.localStorage.setItem('nebulaloom_locale', loc);
        window.localStorage.setItem('nebulaloom_theme_mode', 'dark');
      },
      { loc: locale }
    );

    const page = await context.newPage();

    // Helper: capture PNG -> crisp 1920x1200 WebP + keep PNG for 1080p video composition
    const rawPngs = {};
    async function captureView(key) {
      await page.waitForTimeout(900);
      const pngPath = join(workTmp, `${key}.png`);
      await page.screenshot({ path: pngPath, type: 'png' });
      const webpPath = resolve(screensDir, `${key}.webp`);
      await runCmd('cwebp', [
        '-quiet',
        '-q', '82',
        '-m', '6',
        '-resize', '1920', '0',
        pngPath,
        '-o', webpPath,
      ]);
      rawPngs[key] = pngPath;
      const kb = (statSync(webpPath).size / 1024).toFixed(1);
      console.log(`  ✓ [${locale}] screens/${locale}/${key}.webp (${kb} KB)`);
    }

    // 1. Workbench (/home)
    await page.goto(`${env.baseUrl}/?lang=${encodeURIComponent(locale)}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('h1', { timeout: 15000 }).catch(() => {});
    await captureView('workbench');

    // 2. Team Messaging & A2UI Approval Card (/im)
    await page.goto(`${env.baseUrl}/im?lang=${encodeURIComponent(locale)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    // Ensure first channel is selected so messages & A2UI approval card show cleanly
    const firstChannelBtn = page.locator('button').filter({ hasText: /Lobby|大厅|大廳|ロビー|로비|Lobi|लॉबी|зал/i }).first();
    if ((await firstChannelBtn.count()) > 0) {
      await firstChannelBtn.click().catch(() => {});
    }
    await captureView('im');

    // 3. Collaborative Docs (/docs?doc=<docId>)
    await page.goto(`${env.baseUrl}/docs?doc=${encodeURIComponent(env.docId)}&lang=${encodeURIComponent(locale)}`, {
      waitUntil: 'networkidle',
    });
    await page.waitForTimeout(800);
    await captureView('docs');

    // 4. HD Meetings + Chrome QR Share Modal (/rtc-p2p)
    await page.goto(`${env.baseUrl}/rtc-p2p?lang=${encodeURIComponent(locale)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    // Click the QR share button on our active seeded meeting to open MeetingShareModal
    const qrBtn = page.locator('button:has(svg.lucide-qr-code)').first();
    if ((await qrBtn.count()) > 0) {
      await qrBtn.click().catch(() => {});
      await page.waitForSelector('img[src^="data:image/png"]', { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(300);
    }
    await captureView('meetings-qr');

    // 5. Multi-Owner OpenClaw Bot (/openclaw)
    await page.goto(`${env.baseUrl}/openclaw?lang=${encodeURIComponent(locale)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    await captureView('openclaw');

    // 6. Zero-Code AI Plugin Studio (/studio)
    await page.goto(`${env.baseUrl}/studio?lang=${encodeURIComponent(locale)}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    const studioTextarea = page.locator('textarea').first();
    if ((await studioTextarea.count()) > 0) {
      await studioTextarea.fill(cfg.studioPrompt).catch(() => {});
    }
    await captureView('studio');

    // 7. Render 1920x1080 Cinema Slides & Encode Localized MP4 + Poster
    if (!skipVideo) {
      const slidePage = await browser.newPage({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
      });
      try {
        const fsMod = await import('node:fs');
        const toDataUrl = (p) => `data:image/png;base64,${fsMod.readFileSync(p).toString('base64')}`;

        const slidePaths = [];
        // Slide 0: Intro + Poster
        await slidePage.setContent(buildIntroSlideHtml(cfg, toDataUrl(rawPngs.workbench)), { waitUntil: 'load' });
        const introPng = join(workTmp, 'slide-0.png');
        await slidePage.screenshot({ path: introPng, type: 'png' });
        slidePaths.push(introPng);

        const posterPath = resolve(videosDir, `poster-${locale}.webp`);
        await runCmd('cwebp', [
          '-quiet',
          '-q', '84',
          '-m', '6',
          introPng,
          '-o', posterPath,
        ]);

        // Slides 1..6: Six real UI showcase scenes
        for (let i = 0; i < cfg.scenes.length; i++) {
          const sc = cfg.scenes[i];
          await slidePage.setContent(buildSceneSlideHtml(cfg, sc, toDataUrl(rawPngs[sc.key])), { waitUntil: 'load' });
          const scPng = join(workTmp, `slide-${i + 1}.png`);
          await slidePage.screenshot({ path: scPng, type: 'png' });
          slidePaths.push(scPng);
        }

        // Slide 7: Closing CTA card
        await slidePage.setContent(buildOutroSlideHtml(cfg), { waitUntil: 'load' });
        const outroPng = join(workTmp, 'slide-7.png');
        await slidePage.screenshot({ path: outroPng, type: 'png' });
        slidePaths.push(outroPng);

        // FFmpeg xfade composition + gentle ambient harmonic chord audio track
        const durations = [3.6, 4.6, 4.6, 4.6, 4.6, 4.6, 4.6, 3.8];
        const fade = 0.45;
        const totalDuration = durations.reduce((a, b) => a + b, 0) - fade * (durations.length - 1);

        const inputs = [];
        for (let i = 0; i < slidePaths.length; i++) {
          inputs.push('-loop', '1', '-t', String(durations[i]), '-framerate', '30', '-i', slidePaths[i]);
        }
        // Subtle ambient chord pad (C-maj9 warm pad at gentle volume)
        inputs.push(
          '-f', 'lavfi',
          '-t', totalDuration.toFixed(2),
          '-i',
          'aevalsrc=0.045*(sin(2*PI*261.63*t)+0.7*sin(2*PI*329.63*t)+0.5*sin(2*PI*392.00*t)+0.35*sin(2*PI*493.88*t)+0.25*sin(2*PI*587.33*t))*(0.85+0.15*sin(2*PI*0.2*t)):s=44100:c=stereo'
        );

        const filterParts = [];
        for (let i = 0; i < slidePaths.length; i++) {
          filterParts.push(`[${i}:v]format=yuv420p,fps=30,setpts=PTS-STARTPTS[v${i}]`);
        }
        let prev = 'v0';
        let offset = durations[0] - fade;
        for (let i = 1; i < slidePaths.length; i++) {
          const out = i === slidePaths.length - 1 ? 'vout' : `xf${i}`;
          filterParts.push(
            `[${prev}][v${i}]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(2)}[${out}]`
          );
          prev = out;
          offset += durations[i] - fade;
        }
        filterParts.push(
          `[${slidePaths.length}:a]afade=t=in:st=0:d=1.2,afade=t=out:st=${(totalDuration - 1.5).toFixed(2)}:d=1.5[aout]`
        );

        const mp4Path = resolve(videosDir, `demo-${locale}.mp4`);
        await runCmd('ffmpeg', [
          '-y',
          ...inputs,
          '-filter_complex', filterParts.join(';'),
          '-map', '[vout]',
          '-map', '[aout]',
          '-c:v', 'libx264',
          '-preset', 'medium',
          '-crf', '24',
          '-pix_fmt', 'yuv420p',
          '-profile:v', 'main',
          '-c:a', 'aac',
          '-b:a', '96k',
          '-movflags', '+faststart',
          mp4Path,
        ]);

        const mp4Mb = (statSync(mp4Path).size / (1024 * 1024)).toFixed(2);
        const posterKb = (statSync(posterPath).size / 1024).toFixed(1);
        console.log(`  ✓ [${locale}] videos/demo-${locale}.mp4 (${mp4Mb} MB) + poster-${locale}.webp (${posterKb} KB)`);
      } finally {
        await slidePage.close();
      }
    }
  } finally {
    await context.close();
    await env.cleanup();
    rmSync(workTmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const skipVideo = args.includes('--skip-video');
  const locArg = args.find((a) => a.startsWith('--locales='));
  const targetLocales = locArg
    ? locArg
        .slice('--locales='.length)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => SHOWCASE_LOCALES.includes(s))
    : SHOWCASE_LOCALES;

  if (!existsSync(WEB_DIST_DIR)) {
    throw new Error(`apps/web/dist not found — run "pnpm --filter @nebulaloom/web build" first.`);
  }

  // Always write all 15 WebVTT subtitle tracks
  for (const loc of ALL_SUBTITLE_LOCALES) {
    writeSubtitleFile(loc);
  }
  console.log(`✓ Generated ${ALL_SUBTITLE_LOCALES.length} localized WebVTT subtitle tracks in portal/videos/subs-*.vtt`);

  const pw = await loadPlaywrightCore();
  const chromium = pw.chromium || pw.default?.chromium;
  const executablePath = resolveChromeExecutable();
  console.log(`▶ Launching headless Chromium (${executablePath || 'bundled'}) for ${targetLocales.length} locale(s): ${targetLocales.join(', ')}`);

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });

  try {
    for (const loc of targetLocales) {
      await processShowcaseLocale(browser, loc, { skipVideo });
    }
  } finally {
    await browser.close();
  }

  console.log('\n🎉 All requested multi-region portal screenshots, posters, subtitles, and 1080p MP4 videos generated!');
}

main().catch((err) => {
  console.error('❌ generate-portal-media failed:', err);
  process.exit(1);
});
