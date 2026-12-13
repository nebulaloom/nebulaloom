import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import {
  exportDocxBuffer,
  exportExcelBuffer,
  exportStandaloneHtml,
  exportTsvString,
  extractPdfPlainText,
  htmlToMarkdown,
  importDocxBuffer,
  importExcelBuffer,
  markdownToHtml,
  needsMarkdownReRender,
  sanitizeDocHtml,
  toggleMarkdownTaskCheckbox,
} from '../plugins/docs/src/office-codec.js';
import {
  htmlToMarkdown as webHtmlToMarkdown,
  markdownToHtml as webMarkdownToHtml,
  sanitizeDocHtml as webSanitizeDocHtml,
} from '../apps/web/src/lib/doc-markdown.js';

describe('Knowledge Base Full GFM Markdown, Rich Text & Multi-Format Codecs', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  const FULL_GFM_SAMPLE = `[TOC]

# 一级标题 H1
## 二级标题 H2
### 三级标题 H3
#### 四级标题 H4
##### 五级标题 H5
###### 六级标题 H6

这是一段包含 **加粗**、__下划线加粗__、*斜体*、_斜体二_、***粗斜体***、~~删除线~~、==重点高亮==、++下划线++、H~2~O、X^2^ 与 \`inline_code\` 以及 \`\`code with \` tick\`\` 的正文。
保持变量名 \`snake_case_var\` 和 普通文本 my_snake_case_name 不被误转斜体，以及转义字符 \\*非斜体\\*。

查看 [官网文档](https://nebulaloom.com "NebulaLoom") 或 [参考链接][ref-guide] 或自动链接 <https://docs.nebulaloom.com> 与 bare https://app.nebulaloom.com/docs，以及脚注[^fn1]。

![架构图](https://nebulaloom.com/demo/arch.png "架构示意")

| 模块 | 状态 | 负责人 | 表达式 |
| :--- | :---: | ---: | --- |
| 知识库引擎 | **已上线** | 架构组 | \`a | b\` |
| Word/Excel | ~~旧版~~ 升级 | 办公组 | a \\| b |

- [x] 支持 H1-H6 与目录 [TOC]
- [ ] 支持可交互任务清单
  - 二级嵌套无序项
  - 另一个嵌套项
- 普通无序列表项

3. 有序列表第三项
4. 有序列表第四项
  1. 嵌套有序子项

> [!WARNING] 发布注意事项
> 请在部署前先完成数据库备份。
> - 核对版本号
> - 核对备份大小

> 普通引用块
> 第二行内容

\`\`\`ts
interface DocNode {
  id: string;
  tags: string[];
}
const ok = true;
\`\`\`

<details>
<summary>点击查看高级配置</summary>

支持折叠块内嵌 **Markdown** 与列表：
- 配置 A
- 配置 B

</details>

---

[ref-guide]: https://nebulaloom.com/guide "开发指南"
[^fn1]: 这是完整的 GFM 脚注说明。
`;

  it('Renders full GFM Markdown identically on server and web client', () => {
    const serverHtml = markdownToHtml(FULL_GFM_SAMPLE);
    const webHtml = webMarkdownToHtml(FULL_GFM_SAMPLE);
    expect(serverHtml).toBe(webHtml);

    // Headings H1-H6 with anchor IDs + generated TOC
    expect(serverHtml).toContain('<nav class="doc-toc" data-toc="true">');
    expect(serverHtml).toContain('<h1 id=');
    expect(serverHtml).toContain('<h4 id=');
    expect(serverHtml).toContain('<h5 id=');
    expect(serverHtml).toContain('<h6 id=');

    // Inline formatting & snake_case protection
    expect(serverHtml).toContain('<strong>加粗</strong>');
    expect(serverHtml).toContain('<strong>下划线加粗</strong>');
    expect(serverHtml).toContain('<em>斜体</em>');
    expect(serverHtml).toContain('<em>斜体二</em>');
    expect(serverHtml).toContain('<strong><em>粗斜体</em></strong>');
    expect(serverHtml).toContain('<del>删除线</del>');
    expect(serverHtml).toContain('<mark>重点高亮</mark>');
    expect(serverHtml).toContain('<u>下划线</u>');
    expect(serverHtml).toContain('H<sub>2</sub>O');
    expect(serverHtml).toContain('X<sup>2</sup>');
    expect(serverHtml).toContain('<code>code with ` tick</code>');
    expect(serverHtml).toContain('my_snake_case_name');
    expect(serverHtml).not.toContain('<em>case</em>');
    expect(serverHtml).toContain('*非斜体*');

    // Links, reference links, bare URLs, images
    expect(serverHtml).toContain('href="https://nebulaloom.com"');
    expect(serverHtml).toContain('title="NebulaLoom"');
    expect(serverHtml).toContain('href="https://nebulaloom.com/guide"');
    expect(serverHtml).toContain('href="https://docs.nebulaloom.com"');
    expect(serverHtml).toContain('href="https://app.nebulaloom.com/docs"');
    expect(serverHtml).toContain('<img src="https://nebulaloom.com/demo/arch.png" alt="架构图"');

    // GFM Tables with alignment, escaped pipe, and pipe inside inline code
    expect(serverHtml).toContain('<div class="doc-table-wrap"><table>');
    expect(serverHtml).toContain('style="text-align:center"');
    expect(serverHtml).toContain('style="text-align:right"');
    expect(serverHtml).toContain('<code>a | b</code>');
    expect(serverHtml).toContain('a | b</td>');

    // Task lists, nested lists, ordered list start
    expect(serverHtml).toContain('<ul class="doc-task-list">');
    expect(serverHtml).toContain('data-checked="true"');
    expect(serverHtml).toContain('data-checked="false"');
    expect(serverHtml).toContain('<ol start="3">');

    // Callouts, code blocks with language, collapsible details, footnotes
    expect(serverHtml).toContain('data-callout="warning"');
    expect(serverHtml).toContain('发布注意事项');
    expect(serverHtml).toContain('<pre data-lang="ts"><code class="language-ts">');
    expect(serverHtml).toContain('<details class="doc-details">');
    expect(serverHtml).toContain('<section class="doc-footnotes" data-footnotes="true">');
    expect(serverHtml).toContain('这是完整的 GFM 脚注说明');
  });

  it('Round-trips HTML -> Markdown losslessly (tables, links, images, code lang, callouts, lists, tasks)', () => {
    const html = markdownToHtml(FULL_GFM_SAMPLE);
    const md = htmlToMarkdown(html);
    expect(md).toBe(webHtmlToMarkdown(html));

    expect(md).toContain('[TOC]');
    expect(md).toContain('# 一级标题 H1');
    expect(md).toContain('#### 四级标题 H4');
    expect(md).toContain('###### 六级标题 H6');
    expect(md).toContain('**加粗**');
    expect(md).toContain('~~删除线~~');
    expect(md).toContain('==重点高亮==');
    expect(md).toContain('[官网文档](https://nebulaloom.com "NebulaLoom")');
    expect(md).toContain('![架构图](https://nebulaloom.com/demo/arch.png "架构示意")');
    expect(md).toContain('| 模块 | 状态 | 负责人 | 表达式 |');
    expect(md).toContain('| :--- | :---: | ---: | --- |');
    expect(md).toContain('- [x] 支持 H1-H6 与目录');
    expect(md).toContain('- [ ] 支持可交互任务清单');
    expect(md).toContain('3. 有序列表第三项');
    expect(md).toContain('> [!WARNING] 发布注意事项');
    expect(md).toContain('```ts\ninterface DocNode');
    expect(md).toContain('[^fn1]: 这是完整的 GFM 脚注说明。');
  });

  it('Toggles GFM task checkboxes accurately while skipping fenced code blocks', () => {
    const md = [
      '```md',
      '- [ ] code block checkbox should not toggle',
      '```',
      '- [ ] first real task',
      '- [x] second real task',
    ].join('\n');
    const toggled0 = toggleMarkdownTaskCheckbox(md, 0, true);
    expect(toggled0).toContain('- [ ] code block checkbox should not toggle');
    expect(toggled0).toContain('- [x] first real task');
    const toggled1 = toggleMarkdownTaskCheckbox(toggled0, 1, false);
    expect(toggled1).toContain('- [ ] second real task');
  });

  it('Sanitizes XSS vectors strictly while preserving safe GFM markup & raster data images', () => {
    const evil = `
      <p onclick="alert(1)">Hello</p>
      <script>alert("xss")</script>
      <svg onload="alert(2)"><script>x</script></svg>
      <iframe src="https://evil.com" srcdoc="<script>1</script>"></iframe>
      <object data="x"></object>
      <a href="javascript:alert(3)">BadLink</a>
      <a href="vbscript:msgbox(1)">BadVB</a>
      <img src="data:image/svg+xml;base64,PHN2Zz4=" alt="badsvg" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="goodpng" />
      <p style="text-align:center; background:url(javascript:alert(4))">Aligned</p>
      <input type="text" value="drop" />
      <input type="checkbox" checked onclick="alert(5)" data-task-index="0" />
    `;
    const clean = sanitizeDocHtml(evil);
    expect(clean).toBe(webSanitizeDocHtml(evil));
    expect(clean).not.toMatch(/<script|<svg|<iframe|<object|onclick|javascript:|vbscript:|srcdoc|image\/svg\+xml|type="text"/i);
    expect(clean).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(clean).toContain('style="text-align:center"');
    expect(clean).toContain('<input type="checkbox" class="doc-task-checkbox" data-task-index="0" checked />');
  });

  it('Fixes Markdown edit save data-loss bug: preferredSource="markdown" overwrites stale HTML', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const created = await bundle.kernel.invokeAction<{ doc: { id: string; contentHtml: string; contentMd: string } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        docType: 'richtext',
        title: 'Markdown 回归测试',
        contentHtml: '<h1>旧标题</h1><p>旧正文内容</p>',
      },
      owner
    );

    const updatedMd = `#### 新四级标题\n\n| 字段 | 说明 |\n| :--- | ---: |\n| 状态 | **通过** |\n\n- [x] 已完成\n\n> [!TIP]\n> 不会再丢失 Markdown 修改！`;

    // Simulate client saving from Markdown mode while stale contentHtml is still present
    const saved = await bundle.kernel.invokeAction<{ doc: { id: string; contentHtml: string; contentMd: string } }>(
      'official.docs',
      'update_doc',
      {
        docId: created.doc.id,
        preferredSource: 'markdown',
        contentMd: updatedMd,
        contentHtml: created.doc.contentHtml, // stale HTML intentionally passed!
      },
      owner
    );

    expect(saved.doc.contentMd).toBe(updatedMd);
    expect(saved.doc.contentHtml).toContain('<h4');
    expect(saved.doc.contentHtml).toContain('<table>');
    expect(saved.doc.contentHtml).toContain('data-callout="tip"');
    expect(saved.doc.contentHtml).not.toContain('旧正文内容');

    // Verify reload from DB also returns full GFM HTML + Markdown
    const reloaded = await bundle.kernel.invokeAction<{ doc: { contentHtml: string; contentMd: string } }>(
      'official.docs',
      'get_doc',
      { docId: created.doc.id },
      owner
    );
    expect(reloaded.doc.contentMd).toBe(updatedMd);
    expect(reloaded.doc.contentHtml).toContain('不会再丢失 Markdown 修改');
  });

  it('Exports and re-imports rich Word (.docx) preserving H1-H4, lists, tasks, code blocks, callouts & tables', async () => {
    const html = markdownToHtml(
      [
        '# 架构评审报告',
        '#### 四级小节',
        '包含 **加粗**、*斜体*、~~废弃~~ 与 [官网](https://nebulaloom.com)。',
        '- [x] 完成数据库备份',
        '- [ ] 完成压测验收',
        '1. 第一步部署',
        '2. 第二步验证',
        '> [!WARNING] 关键提醒',
        '> 务必校验密钥权限。',
        '```ts',
        'const port = 8080;',
        'console.log(port);',
        '```',
        '| 服务 | 端口 |',
        '| :--- | ---: |',
        '| Gateway | 8080 |',
      ].join('\n\n')
    );

    const docxBuf = await exportDocxBuffer({ title: '架构评审报告', html });
    expect(docxBuf[0]).toBe(0x50);
    expect(docxBuf[1]).toBe(0x4b);

    const reimported = await importDocxBuffer(docxBuf);
    expect(reimported.plainText).toContain('架构评审报告');
    expect(reimported.plainText).toContain('四级小节');
    expect(reimported.plainText).toContain('完成数据库备份');
    expect(reimported.plainText).toContain('第一步部署');
    expect(reimported.plainText).toContain('const port = 8080;');
    expect(reimported.plainText).toContain('Gateway');
    expect(reimported.markdown).toContain('| 服务 | 端口 |');

    const standaloneHtml = exportStandaloneHtml({ title: '<Unsafe> & Report', html });
    expect(standaloneHtml).toContain('&lt;Unsafe&gt; &amp; Report');
    expect(standaloneHtml).toContain('doc-callout-warning');
  });

  it('Fixes TSV & semicolon CSV import/export and preserves Excel freeze panes, strike & wrapText', async () => {
    // 1. TSV (tab-delimited) must split into proper columns!
    const tsvInput = Buffer.from('\uFEFF姓名\t部门\t薪资\n张三\t研发部\t25000\n李四\t产品部\t22000\n', 'utf8');
    const tsvParsed = await importExcelBuffer(tsvInput, 'team-roster.tsv');
    expect(tsvParsed.workbook.sheets[0]!.rows[0]!.slice(0, 3)).toEqual(['姓名', '部门', '薪资']);
    expect(tsvParsed.workbook.sheets[0]!.rows[1]!.slice(0, 3)).toEqual(['张三', '研发部', '25000']);

    const tsvOut = exportTsvString(tsvParsed.workbook);
    expect(tsvOut).toContain('张三\t研发部\t25000');

    // 2. European semicolon CSV auto-detection
    const semiCsv = Buffer.from('\uFEFFItem;Qty;Price\nServer;2;1500\n', 'utf8');
    const semiParsed = await importExcelBuffer(semiCsv, 'eu-budget.csv');
    expect(semiParsed.workbook.sheets[0]!.rows[0]!.slice(0, 3)).toEqual(['Item', 'Qty', 'Price']);
    expect(semiParsed.workbook.sheets[0]!.rows[1]!.slice(0, 3)).toEqual(['Server', '2', '1500']);

    // 3. XLSX freeze panes + strike + wrapText + formula round-trip
    const xlsxBuf = await exportExcelBuffer({
      sheets: [{ name: 'KPI', rows: [['指标', '数值'], ['完成率', '=100/2']] }],
      activeSheet: 0,
      univerSnapshot: {
        id: 'wb_kpi',
        name: 'KPI',
        appVersion: '3.0.0-alpha',
        styles: {
          s1: { bl: 1, st: { s: 1 }, tb: 3, vt: 2, ht: 2, bg: { rgb: '#eef2ff' } },
        },
        sheetOrder: ['sh1'],
        sheets: {
          sh1: {
            id: 'sh1',
            name: 'KPI',
            freeze: { xSplit: 1, ySplit: 1 },
            rowData: { 0: { h: 36 } },
            cellData: {
              0: { 0: { v: '指标', t: 1, s: 's1' }, 1: { v: '数值', t: 1, s: 's1' } },
              1: { 0: { v: '完成率', t: 1 }, 1: { f: '=100/2', v: 50, t: 2 } },
            },
          },
        },
      },
    });

    const reimportedXlsx = await importExcelBuffer(xlsxBuf, 'kpi.xlsx');
    const snap = reimportedXlsx.workbook.univerSnapshot as {
      styles: Record<string, { st?: { s?: number }; tb?: number; vt?: number; ht?: number }>;
      sheets: Record<string, { freeze?: { xSplit: number; ySplit: number }; cellData: Record<number, Record<number, { s?: string; f?: string }>> }>;
    };
    const sh = Object.values(snap.sheets)[0]!;
    expect(sh.freeze).toMatchObject({ xSplit: 1, ySplit: 1 });
    expect(sh.cellData[1]![1]!.f).toBe('=100/2');
    const stId = sh.cellData[0]![0]!.s!;
    expect(snap.styles[stId]!.st?.s).toBe(1);
    expect(snap.styles[stId]!.tb).toBe(3);
  });

  it('Extracts searchable text from FlateDecode compressed PDF streams, TJ arrays & UTF-16BE hex strings', async () => {
    const contentStream = [
      'BT',
      '/F1 12 Tf',
      '[(NebulaLoom) -20 (FlateReport) -15 (2026)] TJ',
      '(Confidential \\(NDA\\) Clause) Tj',
      '<FEFF4E2D658765876863> Tj', // UTF-16BE for "中文文档"
      'ET',
    ].join('\n');
    const compressed = deflateSync(Buffer.from(contentStream, 'latin1'));
    const pdfBuffer = Buffer.concat([
      Buffer.from(`%PDF-1.4\n1 0 obj << /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      compressed,
      Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
    ]);

    const extracted = extractPdfPlainText(pdfBuffer);
    expect(extracted).toContain('NebulaLoomFlateReport2026');
    expect(extracted).toContain('Confidential (NDA) Clause');
    expect(extracted).toContain('中文文档');

    // Verify end-to-end import + Cmd+K search + HTML/TSV export via official.docs
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const imported = await bundle.kernel.invokeAction<{ doc: { id: string; contentMd: string } }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_eng',
        filename: 'compressed-report.pdf',
        mimeType: 'application/pdf',
        dataBase64: pdfBuffer.toString('base64'),
      },
      owner
    );
    expect(imported.doc.contentMd).toContain('NebulaLoomFlateReport2026');

    const hits = await bundle.kernel.search.search('NebulaLoomFlateReport2026', owner);
    expect(hits.some((h) => h.id === `doc:${imported.doc.id}`)).toBe(true);

    // Export standalone HTML for a richtext doc & TSV for a sheet doc
    const mdDoc = await bundle.kernel.invokeAction<{ doc: { id: string } }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_eng',
        filename: 'guide.markdown',
        mimeType: 'text/markdown',
        dataBase64: Buffer.from('# Guide\n\n> [!NOTE]\n> Hello HTML export', 'utf8').toString('base64'),
      },
      owner
    );
    const htmlExport = await bundle.kernel.invokeAction<{ filename: string; dataBase64: string }>(
      'official.docs',
      'export_file',
      { docId: mdDoc.doc.id, format: 'html' },
      owner
    );
    expect(htmlExport.filename).toBe('guide.html');
    const htmlStr = Buffer.from(htmlExport.dataBase64, 'base64').toString('utf8');
    expect(htmlStr).toContain('doc-callout-note');
    expect(htmlStr).toContain('Hello HTML export');

    const tsvExport = await bundle.kernel.invokeAction<{ filename: string; dataBase64: string }>(
      'official.docs',
      'export_file',
      { docId: 'doc_budget_sheet', format: 'tsv' },
      owner
    );
    expect(tsvExport.filename).toContain('.tsv');
    expect(Buffer.from(tsvExport.dataBase64, 'base64').toString('utf8')).toContain('\t');
  });

  it('Renders Mermaid diagrams, multi-line & inline LaTeX math (preserving subscripts & currency), and auto-upgrades stale legacy HTML', async () => {
    const paperMd = `## 一、现代深度学习的四大底层死穴

\`\`\`mermaid
flowchart TD
  Root["现代深度学习四大底层原罪"] --> Sin1["全局 BP 与激活磁带墙"]
  Root --> Sin2["算子与百科混装 + O(N^2) KV Cache"]
\`\`\`

\`\`\`
flowchart LR
  A["Auto-detected Mermaid"] --> B["SVG"]
\`\`\`

$$\\Theta(t) = \\big\\{\\, W_{\\text{core}} \\in \\mathbb{R}^{P_c},\\; W_{\\text{fast}}(t) \\in \\mathbb{R}^{H \\times D_f},\\;
\\mathcal{M}_{\\text{ssd}} = \\{(k_i, v_i, s_i)\\}_{i=1}^{M(t)} \\,\\big\\}$$

#### 2. 连续潜空间自适应递归与 Householder 快权重更新

1. 不坍缩为词表 Token 的潜空间思考：共享微内核 $W_{\\text{core}}$（仅 \`0.1B~1B\`）在黎曼超球面 $\\sqrt{d}\\,\\mathbb{S}^{d-1}$ 上沿内部深度 $k=0,\\dots,K_t-1$ 递归演化，按变分自由能下降率 $-\\Delta\\mathcal{F}_t^{(k)} < \\varepsilon_{\\text{halt}}$ 动态停机。

2. \`O(1)\` 显存非线性快权重与状态精确改写：推演出带 **Householder 擦除门控** 的 Delta-梯度律：

   $$W_{\\text{fast}}(t+1) = W_{\\text{fast}}(t)\\!\\left(I - \\beta_t \\kappa_t \\kappa_t^\\top\\right) + \\eta_t P_t^{-1}\\mathcal{J}_f^\\top(\\kappa_t)\\, e_t$$

   当 $\\beta_t=1$ 时精确擦除旧键 $\\kappa_t$ 并写入新状态。

3. 机器睡眠巩固与零遗忘投影：令历史损失二阶增量 $\\Delta\\mathcal{L}_{\\text{past}} \\to 0$。

价格参考：Costs $5 and $10 today (not math).`;

    const html = markdownToHtml(paperMd);
    expect(html).toBe(webMarkdownToHtml(paperMd));

    // Both fenced ```mermaid and bare ``` flowchart blocks produce .doc-mermaid-block
    expect((html.match(/class="doc-mermaid-block"/g) ?? []).length).toBe(2);
    expect(html).toContain('data-mermaid="flowchart TD');
    expect(html).toContain('data-mermaid="flowchart LR');

    // H4 rendered cleanly
    expect(html).toContain('<h4 id=');
    expect(html).not.toContain('<p>#### 2.');

    // Multi-line block math & list-nested display math & inline math rendered with data-math (no underscore mangling!)
    expect(html).toContain('class="doc-math-block" data-math="\\Theta(t)');
    expect(html).toContain('data-math="W_{\\text{fast}}(t+1)');
    expect(html).toContain('class="doc-math-inline" data-math="W_{\\text{core}}"');
    expect(html).toContain('data-math="-\\Delta\\mathcal{F}_t^{(k)} &lt; \\varepsilon_{\\text{halt}}"');
    expect(html).not.toContain('<em>text{core}</em>');
    expect(html).not.toContain('<em>fast</em>');

    // Ordered list items 1, 2 (with nested display math + continuation paragraph), and 3 stay in a single <ol>!
    expect((html.match(/<ol>/g) ?? []).length).toBe(1);
    expect((html.match(/<li>/g) ?? []).length).toBe(3);

    // Currency $5 and $10 is NOT treated as LaTeX math
    expect(html).toContain('Costs $5 and $10 today');

    // Round-trip back to Markdown keeps mermaid, block math & inline math intact
    const roundTripMd = htmlToMarkdown(html);
    expect(roundTripMd).toContain('```mermaid\nflowchart TD');
    expect(roundTripMd).toContain('$$\n\\Theta(t)');
    expect(roundTripMd).toContain('$W_{\\text{core}}$');

    // Stale legacy HTML auto-upgrade check (existing pre-v2.4.1 docs in DB!)
    const legacyStaleHtml =
      '<pre><code>flowchart TD\n  A --> B</code></pre>\n<p>$$\\Theta(t) = 1$$</p>\n<p>#### 2. 标题</p>\n<p>1. 第一条</p>';
    expect(needsMarkdownReRender(paperMd, legacyStaleHtml)).toBe(true);
    expect(needsMarkdownReRender(paperMd, html)).toBe(false);

    // End-to-end official.docs get_doc automatically re-renders legacy stored content_html
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;
    const created = await bundle.kernel.invokeAction<{ doc: { id: string } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        docType: 'richtext',
        title: 'legacy-paper',
        contentHtml: legacyStaleHtml,
        contentMd: paperMd,
      },
      owner
    );
    const loaded = await bundle.kernel.invokeAction<{ doc: { contentHtml: string; contentMd: string } }>(
      'official.docs',
      'get_doc',
      { docId: created.doc.id },
      owner
    );
    expect(loaded.doc.contentHtml).toContain('class="doc-mermaid-block"');
    expect(loaded.doc.contentHtml).toContain('data-math="\\Theta(t)');
    expect(loaded.doc.contentHtml).toContain('<h4 id=');
    expect(loaded.doc.contentHtml).toContain('<ol>');
  });
});
