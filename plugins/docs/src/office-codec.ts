import { inflateRawSync, inflateSync } from 'node:zlib';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import {
  escapeHtml,
  extractNodeText,
  htmlToMarkdown,
  markdownToHtml,
  parseHtmlNodes,
  sanitizeDocHtml,
  stripHtmlToText,
  type HtmlNode,
} from './markdown-codec.js';

export {
  escapeHtml,
  extractDocHeadingsFromHtml,
  extractDocHeadingsFromMarkdown,
  htmlToMarkdown,
  markdownToHtml,
  needsMarkdownReRender,
  parseHtmlNodes,
  sanitizeDocHtml,
  slugifyHeading,
  stripHtmlToText,
  toggleMarkdownTaskCheckbox,
  type DocHeading,
  type HtmlNode,
} from './markdown-codec.js';

// Backwards-compatible aliases kept for external callers & tests
export const markdownToBasicHtml = markdownToHtml;
export const htmlToMarkdownApprox = htmlToMarkdown;

export interface SpreadsheetSheet {
  name: string;
  rows: string[][];
}

export interface SpreadsheetWorkbook {
  sheets: SpreadsheetSheet[];
  activeSheet?: number;
  /** Optional Apache-2.0 Univer IWorkbookData snapshot preserving rich formatting, merges & freeze panes */
  univerSnapshot?: Record<string, unknown>;
}

// ==================== Standalone HTML Export ====================

export function exportStandaloneHtml(input: {
  title: string;
  html?: string;
  markdown?: string;
}): string {
  const safeTitle = escapeHtml(input.title || 'Document');
  const bodyHtml = input.html?.trim()
    ? sanitizeDocHtml(input.html)
    : markdownToHtml(input.markdown ?? '');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif; color: #0f172a; background: #ffffff; line-height: 1.75; max-width: 860px; margin: 0 auto; padding: 36px 28px 64px; font-size: 15px; }
  h1, h2, h3, h4, h5, h6 { color: #0f172a; font-weight: 700; line-height: 1.35; margin: 1.4em 0 0.55em; }
  h1 { font-size: 1.9em; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35em; margin-top: 0.2em; }
  h2 { font-size: 1.45em; border-bottom: 1px solid #f1f5f9; padding-bottom: 0.2em; }
  h3 { font-size: 1.2em; }
  h4 { font-size: 1.05em; }
  h5, h6 { font-size: 0.95em; color: #475569; }
  p { margin: 0.65em 0; }
  a { color: #4f46e5; text-decoration: underline; text-underline-offset: 2px; }
  img { max-width: 100%; height: auto; border-radius: 8px; margin: 10px 0; }
  ul, ol { padding-left: 1.6em; margin: 0.6em 0; }
  ul { list-style: disc; }
  ol { list-style: decimal; }
  ul.doc-task-list { list-style: none; padding-left: 0.4em; }
  li.doc-task-item { display: flex; align-items: flex-start; gap: 8px; margin: 0.3em 0; }
  li.doc-task-item[data-checked="true"] > span { color: #64748b; text-decoration: line-through; }
  blockquote { border-left: 3px solid #6366f1; background: #f8fafc; color: #334155; padding: 10px 14px; margin: 12px 0; border-radius: 0 8px 8px 0; }
  blockquote.doc-callout { border-left-width: 4px; }
  blockquote.doc-callout-note, blockquote.doc-callout-info { border-left-color: #3b82f6; background: #eff6ff; }
  blockquote.doc-callout-tip { border-left-color: #10b981; background: #ecfdf5; }
  blockquote.doc-callout-important { border-left-color: #8b5cf6; background: #f5f3ff; }
  blockquote.doc-callout-warning { border-left-color: #f59e0b; background: #fffbeb; }
  blockquote.doc-callout-caution { border-left-color: #ef4444; background: #fef2f2; }
  .doc-callout-title { font-weight: 700; font-size: 0.85em; letter-spacing: 0.04em; margin: 0 0 6px !important; }
  pre { background: #0f172a; color: #e2e8f0; padding: 14px 16px; border-radius: 8px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.6; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em; background: #f1f5f9; color: #4338ca; padding: 2px 5px; border-radius: 4px; }
  pre code { background: transparent; color: inherit; padding: 0; font-size: inherit; }
  mark { background: #fef08a; color: #0f172a; padding: 1px 4px; border-radius: 3px; }
  del, s { color: #64748b; }
  hr { border: none; border-top: 1px solid #cbd5e1; margin: 20px 0; }
  .doc-table-wrap { overflow-x: auto; margin: 14px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 0.92em; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 11px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  .doc-toc { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin: 14px 0; }
  .doc-toc-title { font-weight: 700; font-size: 0.9em; margin-bottom: 6px; }
  .doc-toc ul { list-style: none; padding-left: 0; margin: 0; }
  .doc-toc li[data-depth="1"] { padding-left: 16px; }
  .doc-toc li[data-depth="2"] { padding-left: 32px; }
  .doc-toc li[data-depth="3"] { padding-left: 48px; }
  details.doc-details { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; margin: 12px 0; background: #f8fafc; }
  details.doc-details > summary { cursor: pointer; font-weight: 600; }
  .doc-footnotes { font-size: 0.86em; color: #475569; margin-top: 28px; }
</style>
</head>
<body>
<article>
<h1>${safeTitle}</h1>
${bodyHtml}
</article>
</body>
</html>`;
}

// ==================== Word (.docx) Codec ====================

export async function importDocxBuffer(buf: Buffer): Promise<{
  html: string;
  markdown: string;
  plainText: string;
}> {
  const [htmlRes, textRes] = await Promise.all([
    mammoth.convertToHtml({ buffer: buf }),
    mammoth.extractRawText({ buffer: buf }),
  ]);
  const html = sanitizeDocHtml(htmlRes.value || `<p>${escapeHtml(textRes.value)}</p>`);
  const plainText = (textRes.value || stripHtmlToText(html)).trim();
  const markdown = htmlToMarkdown(html) || plainText;
  return { html, markdown, plainText };
}

interface DocxInlineStyle {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
  superScript?: boolean;
  subScript?: boolean;
  color?: string;
}

function buildDocxInlineRuns(nodes: HtmlNode[], style: DocxInlineStyle = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];

  for (const node of nodes) {
    if (node.type === 'text') {
      const txt = node.text ?? '';
      if (!txt) continue;
      const lines = txt.split('\n');
      lines.forEach((segment, idx) => {
        if (idx > 0) {
          out.push(new TextRun({ break: 1 }));
        }
        if (segment) {
          out.push(
            new TextRun({
              text: segment,
              bold: style.bold,
              italics: style.italics,
              strike: style.strike,
              superScript: style.superScript,
              subScript: style.subScript,
              underline: style.underline ? { type: UnderlineType.SINGLE } : undefined,
              highlight: style.highlight ? 'yellow' : undefined,
              font: style.code ? 'Courier New' : undefined,
              color: style.color ?? (style.code ? '4338CA' : undefined),
              shading: style.code
                ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' }
                : undefined,
            })
          );
        }
      });
      continue;
    }

    const tag = node.tag ?? '';
    const attrs = node.attrs ?? {};
    const children = node.children ?? [];

    if (tag === 'br') {
      out.push(new TextRun({ break: 1 }));
    } else if (tag === 'input' && attrs.type === 'checkbox') {
      continue;
    } else if (tag === 'strong' || tag === 'b') {
      out.push(...buildDocxInlineRuns(children, { ...style, bold: true }));
    } else if (tag === 'em' || tag === 'i') {
      out.push(...buildDocxInlineRuns(children, { ...style, italics: true }));
    } else if (tag === 'u') {
      out.push(...buildDocxInlineRuns(children, { ...style, underline: true }));
    } else if (tag === 'del' || tag === 's' || tag === 'strike') {
      out.push(...buildDocxInlineRuns(children, { ...style, strike: true }));
    } else if (tag === 'mark') {
      out.push(...buildDocxInlineRuns(children, { ...style, highlight: true }));
    } else if (tag === 'code' || tag === 'kbd') {
      out.push(...buildDocxInlineRuns(children, { ...style, code: true }));
    } else if (tag === 'sup') {
      out.push(...buildDocxInlineRuns(children, { ...style, superScript: true }));
    } else if (tag === 'sub') {
      out.push(...buildDocxInlineRuns(children, { ...style, subScript: true }));
    } else if (tag === 'a') {
      if (attrs.class?.includes('doc-footnote-backref')) continue;
      const href = attrs.href?.trim() ?? '';
      const labelRuns = buildDocxInlineRuns(children, {
        ...style,
        underline: true,
        color: '4F46E5',
      });
      if (/^https?:\/\//i.test(href) && labelRuns.length > 0) {
        out.push(
          new ExternalHyperlink({
            link: href,
            children: labelRuns as TextRun[],
          })
        );
      } else {
        out.push(...labelRuns);
      }
    } else if (tag === 'span' && attrs['data-math'] !== undefined) {
      const tex = attrs['data-math'].trim() || extractNodeText(node).trim();
      if (tex) {
        out.push(new TextRun({ text: tex, italics: true, font: 'Cambria Math', color: '1E293B' }));
      }
    } else if (tag === 'img') {
      const alt = attrs.alt?.trim() || attrs.src?.trim() || 'image';
      out.push(new TextRun({ text: `[图片: ${alt}]`, italics: true, color: '64748B' }));
    } else {
      out.push(...buildDocxInlineRuns(children, style));
    }
  }

  return out;
}

const DOCX_HEADING_MAP: Record<string, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  h1: HeadingLevel.HEADING_1,
  h2: HeadingLevel.HEADING_2,
  h3: HeadingLevel.HEADING_3,
  h4: HeadingLevel.HEADING_4,
  h5: HeadingLevel.HEADING_5,
  h6: HeadingLevel.HEADING_6,
};

const DOCX_CALLOUT_COLORS: Record<string, { border: string; fill: string }> = {
  note: { border: '3B82F6', fill: 'EFF6FF' },
  info: { border: '3B82F6', fill: 'EFF6FF' },
  tip: { border: '10B981', fill: 'ECFDF5' },
  important: { border: '8B5CF6', fill: 'F5F3FF' },
  warning: { border: 'F59E0B', fill: 'FFFBEB' },
  caution: { border: 'EF4444', fill: 'FEF2F2' },
};

function parseDocxAlignment(node: HtmlNode): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  const st = node.attrs?.style ?? '';
  const align = node.attrs?.align?.toLowerCase() ?? '';
  if (/text-align\s*:\s*center/i.test(st) || align === 'center') return AlignmentType.CENTER;
  if (/text-align\s*:\s*right/i.test(st) || align === 'right') return AlignmentType.RIGHT;
  if (/text-align\s*:\s*left/i.test(st) || align === 'left') return AlignmentType.LEFT;
  return undefined;
}

function appendDocxList(
  listNode: HtmlNode,
  out: Array<Paragraph | Table>,
  depth: number
): void {
  const isOrdered = listNode.tag === 'ol';
  let counter = Number(listNode.attrs?.start ?? '1') || 1;

  for (const child of listNode.children ?? []) {
    if (child.type !== 'element' || child.tag !== 'li') continue;
    const liAttrs = child.attrs ?? {};
    const liChildren = child.children ?? [];
    const checkbox = liChildren.find(
      (c) => c.type === 'element' && c.tag === 'input' && c.attrs?.type === 'checkbox'
    );
    const isTask = liAttrs['data-checked'] !== undefined || Boolean(checkbox);
    const isChecked =
      liAttrs['data-checked'] === 'true' || Boolean(checkbox && 'checked' in (checkbox.attrs ?? {}));

    const inlineNodes: HtmlNode[] = [];
    const nestedLists: HtmlNode[] = [];
    for (const c of liChildren) {
      if (c.type === 'element' && (c.tag === 'ul' || c.tag === 'ol')) {
        nestedLists.push(c);
      } else if (c.type === 'element' && c.tag === 'input' && c.attrs?.type === 'checkbox') {
        continue;
      } else {
        inlineNodes.push(c);
      }
    }

    const runs = buildDocxInlineRuns(
      inlineNodes,
      isTask && isChecked ? { strike: true, color: '64748B' } : {}
    );

    if (isTask) {
      out.push(
        new Paragraph({
          indent: { left: 360 + depth * 360 },
          spacing: { after: 80 },
          children: [
            new TextRun({ text: isChecked ? '☑ ' : '☐ ', bold: true, color: isChecked ? '10B981' : '64748B' }),
            ...runs,
          ],
        })
      );
    } else if (isOrdered) {
      out.push(
        new Paragraph({
          indent: { left: 360 + depth * 360, hanging: 260 },
          spacing: { after: 80 },
          children: [new TextRun({ text: `${counter++}. `, bold: true }), ...runs],
        })
      );
    } else {
      out.push(
        new Paragraph({
          bullet: { level: Math.min(depth, 4) },
          spacing: { after: 80 },
          children: runs.length > 0 ? runs : [new TextRun('')],
        })
      );
    }

    for (const sub of nestedLists) {
      appendDocxList(sub, out, depth + 1);
    }
  }
}

function appendDocxTable(tableNode: HtmlNode, out: Array<Paragraph | Table>): void {
  const trNodes: HtmlNode[] = [];
  const collectTr = (n: HtmlNode) => {
    for (const c of n.children ?? []) {
      if (c.type !== 'element') continue;
      if (c.tag === 'tr') trNodes.push(c);
      else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') collectTr(c);
    }
  };
  collectTr(tableNode);
  if (trNodes.length === 0) return;

  const tableRows: TableRow[] = [];
  for (const tr of trNodes) {
    const cells = (tr.children ?? []).filter(
      (c) => c.type === 'element' && (c.tag === 'th' || c.tag === 'td')
    );
    if (cells.length === 0) continue;
    tableRows.push(
      new TableRow({
        tableHeader: cells.every((c) => c.tag === 'th'),
        children: cells.map((cell) => {
          const isHeader = cell.tag === 'th';
          const runs = buildDocxInlineRuns(cell.children ?? [], isHeader ? { bold: true } : {});
          const alignment = parseDocxAlignment(cell);
          return new TableCell({
            width: { size: Math.floor(9000 / cells.length), type: WidthType.DXA },
            shading: isHeader
              ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' }
              : undefined,
            children: [
              new Paragraph({
                alignment,
                children: runs.length > 0 ? runs : [new TextRun('')],
              }),
            ],
          });
        }),
      })
    );
  }

  if (tableRows.length > 0) {
    out.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
          insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
          insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
        },
        rows: tableRows,
      })
    );
  }
}

function appendDocxBlocks(nodes: HtmlNode[], out: Array<Paragraph | Table>): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      const txt = (node.text ?? '').trim();
      if (txt) out.push(new Paragraph({ children: [new TextRun(txt)] }));
      continue;
    }

    const tag = node.tag ?? '';
    const attrs = node.attrs ?? {};
    const children = node.children ?? [];

    if (DOCX_HEADING_MAP[tag]) {
      const runs = buildDocxInlineRuns(children);
      if (runs.length > 0) {
        out.push(
          new Paragraph({
            heading: DOCX_HEADING_MAP[tag],
            spacing: { before: 220, after: 100 },
            children: runs,
          })
        );
      }
      continue;
    }

    if (tag === 'hr') {
      out.push(
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' } },
          spacing: { before: 140, after: 140 },
          children: [],
        })
      );
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      appendDocxList(node, out, 0);
      continue;
    }

    if (tag === 'table') {
      appendDocxTable(node, out);
      continue;
    }

    if (tag === 'pre') {
      const codeChild = children.find((c) => c.type === 'element' && c.tag === 'code');
      const rawCode = (codeChild ? extractNodeText(codeChild) : extractNodeText(node)).replace(/\n$/, '');
      const lang = attrs['data-lang'] || /language-([a-zA-Z0-9_+#.-]+)/.exec(codeChild?.attrs?.class ?? '')?.[1] || '';
      const codeRuns: TextRun[] = [];
      if (lang) {
        codeRuns.push(new TextRun({ text: `[${lang}]`, bold: true, font: 'Courier New', size: 18, color: '6366F1' }));
        codeRuns.push(new TextRun({ break: 1 }));
      }
      const codeLines = rawCode.split('\n');
      codeLines.forEach((ln, idx) => {
        if (idx > 0) codeRuns.push(new TextRun({ break: 1 }));
        codeRuns.push(new TextRun({ text: ln || ' ', font: 'Courier New', size: 19, color: '1E293B' }));
      });
      out.push(
        new Paragraph({
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' },
          border: {
            top: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
            bottom: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
            left: { style: BorderStyle.SINGLE, size: 6, color: '94A3B8' },
            right: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
          },
          indent: { left: 180, right: 180 },
          spacing: { before: 120, after: 120 },
          children: codeRuns,
        })
      );
      continue;
    }

    if (tag === 'blockquote') {
      const callout = attrs['data-callout']?.toLowerCase();
      const palette = callout ? DOCX_CALLOUT_COLORS[callout] ?? DOCX_CALLOUT_COLORS.note! : { border: '6366F1', fill: 'F8FAFC' };
      const textRuns: ParagraphChild[] = [];
      const text = extractNodeText(node).trim();
      if (callout) {
        const titleNode = children.find((c) => c.type === 'element' && c.attrs?.class?.includes('doc-callout-title'));
        const bodyNodes = children.filter((c) => c !== titleNode);
        if (titleNode) {
          textRuns.push(new TextRun({ text: extractNodeText(titleNode).trim(), bold: true, color: palette.border }));
          textRuns.push(new TextRun({ break: 1 }));
        }
        const bodyText = bodyNodes.map(extractNodeText).join('\n').trim();
        bodyText.split('\n').forEach((ln, idx) => {
          if (idx > 0) textRuns.push(new TextRun({ break: 1 }));
          textRuns.push(new TextRun({ text: ln, color: '334155' }));
        });
      } else {
        text.split('\n').forEach((ln, idx) => {
          if (idx > 0) textRuns.push(new TextRun({ break: 1 }));
          textRuns.push(new TextRun({ text: ln, italics: true, color: '475569' }));
        });
      }
      if (textRuns.length > 0) {
        out.push(
          new Paragraph({
            indent: { left: 360 },
            shading: { type: ShadingType.CLEAR, color: 'auto', fill: palette.fill },
            border: { left: { style: BorderStyle.SINGLE, size: 12, color: palette.border } },
            spacing: { before: 100, after: 100 },
            children: textRuns,
          })
        );
      }
      continue;
    }

    if (tag === 'details') {
      const sum = children.find((c) => c.type === 'element' && c.tag === 'summary');
      const rest = children.filter((c) => c !== sum);
      if (sum) {
        out.push(
          new Paragraph({
            spacing: { before: 120, after: 60 },
            children: [new TextRun({ text: `▸ ${extractNodeText(sum).trim()}`, bold: true })],
          })
        );
      }
      appendDocxBlocks(rest, out);
      continue;
    }

    if (tag === 'div' && attrs['data-math'] !== undefined) {
      const tex = attrs['data-math'].trim() || extractNodeText(node).trim();
      if (tex) {
        out.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' },
            spacing: { before: 120, after: 120 },
            children: [new TextRun({ text: tex, italics: true, font: 'Cambria Math', size: 22, color: '0F172A' })],
          })
        );
      }
      continue;
    }

    if (tag === 'div' && (attrs['data-mermaid'] !== undefined || attrs.class?.includes('doc-mermaid-block'))) {
      const src = (attrs['data-mermaid'] ?? extractNodeText(node)).replace(/\n$/, '');
      const mRuns: TextRun[] = [
        new TextRun({ text: '[Mermaid 图表源码]', bold: true, font: 'Courier New', size: 18, color: '6366F1' }),
      ];
      for (const ln of src.split('\n')) {
        mRuns.push(new TextRun({ break: 1 }));
        mRuns.push(new TextRun({ text: ln || ' ', font: 'Courier New', size: 18, color: '1E293B' }));
      }
      out.push(
        new Paragraph({
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F1F5F9' },
          border: { left: { style: BorderStyle.SINGLE, size: 6, color: '6366F1' } },
          indent: { left: 180, right: 180 },
          spacing: { before: 120, after: 120 },
          children: mRuns,
        })
      );
      continue;
    }

    if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'nav' || tag === 'figure') {
      const hasBlock = children.some(
        (c) =>
          c.type === 'element' &&
          ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'ul', 'ol', 'table', 'pre', 'blockquote', 'hr', 'details', 'section', 'nav'].includes(c.tag ?? '')
      );
      if (hasBlock) {
        appendDocxBlocks(children, out);
      } else {
        const runs = buildDocxInlineRuns(children);
        if (runs.length > 0) out.push(new Paragraph({ spacing: { after: 100 }, children: runs }));
      }
      continue;
    }

    if (tag === 'p') {
      const runs = buildDocxInlineRuns(children);
      if (runs.length > 0) {
        const opts: IParagraphOptions = {
          alignment: parseDocxAlignment(node),
          spacing: { after: 110 },
          children: runs,
        };
        out.push(new Paragraph(opts));
      }
      continue;
    }

    // Inline node directly at root
    const runs = buildDocxInlineRuns([node]);
    if (runs.length > 0) {
      out.push(new Paragraph({ spacing: { after: 100 }, children: runs }));
    }
  }
}

export async function exportDocxBuffer(input: {
  title: string;
  html?: string;
  markdown?: string;
}): Promise<Buffer> {
  const sourceHtml = input.html?.trim()
    ? sanitizeDocHtml(input.html)
    : markdownToHtml(input.markdown ?? '');

  const children: Array<Paragraph | Table> = [];
  const parsedNodes = parseHtmlNodes(sourceHtml);
  appendDocxBlocks(parsedNodes, children);

  if (children.length === 0) {
    children.push(new Paragraph({ text: input.title, heading: HeadingLevel.HEADING_1 }));
    for (const line of (input.markdown ?? stripHtmlToText(sourceHtml)).split('\n')) {
      if (line.trim()) children.push(new Paragraph(line));
    }
  }

  const doc = new Document({
    title: input.title,
    creator: 'NebulaLoom Knowledge Base',
    sections: [{ properties: {}, children }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

// ==================== Excel (.xlsx / .csv / .tsv) Codec ====================

function parseDelimitedRows(rawText: string, delimiter: ',' | '\t' | ';'): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"' && cell.length === 0) {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cell);
        cell = '';
      } else if (ch === '\r') {
        // ignore CR
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function detectCsvDelimiter(text: string, isTsv: boolean): ',' | '\t' | ';' {
  if (isTsv) return '\t';
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQ = false;
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commas++;
      else if (ch === ';') semis++;
      else if (ch === '\t') tabs++;
    }
  }
  if (commas === 0 && tabs > 0) return '\t';
  if (commas === 0 && semis > 0) return ';';
  return ',';
}

function normalizeGrid(rawRows: string[][], minRows = 12, minCols = 6): string[][] {
  const maxCols = Math.max(minCols, ...rawRows.map((r) => r.length));
  const totalRows = Math.max(minRows, rawRows.length);
  const grid: string[][] = [];
  for (let r = 0; r < totalRows; r++) {
    const src = rawRows[r] ?? [];
    const padded = new Array<string>(maxCols).fill('');
    for (let c = 0; c < src.length; c++) {
      padded[c] = src[c] ?? '';
    }
    grid.push(padded);
  }
  return grid;
}

function excelCellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (val instanceof Date) {
    const iso = val.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
  }
  if (typeof val === 'object') {
    if ('formula' in val && typeof val.formula === 'string') {
      return `=${val.formula}`;
    }
    if ('sharedFormula' in val) {
      const res = 'result' in val ? val.result : undefined;
      if (res instanceof Date) return res.toISOString().slice(0, 10);
      if (typeof res === 'object' && res && 'error' in res) return String((res as { error: string }).error);
      if (res !== undefined && res !== null) return String(res);
      return '';
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('');
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text;
    }
    if ('error' in val && typeof (val as { error?: unknown }).error === 'string') {
      return String((val as { error: string }).error);
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      if (val.result instanceof Date) return val.result.toISOString().slice(0, 10);
      if (typeof val.result === 'object' && 'error' in val.result) {
        return String((val.result as { error: string }).error);
      }
      return String(val.result);
    }
  }
  return '';
}

export function workbookToPlainText(wb: SpreadsheetWorkbook): string {
  const lines: string[] = [];
  for (const sheet of wb.sheets) {
    lines.push(`[${sheet.name}]`);
    for (const row of sheet.rows) {
      const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
      if (nonEmpty.length > 0) lines.push(nonEmpty.join(' | '));
    }
  }
  return lines.join('\n').slice(0, 20000);
}

function normalizeRgbHex(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toLowerCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(clean)) return `#${clean.slice(2).toLowerCase()}`;
  return undefined;
}

function rgbToExcelArgb(raw?: string): string | undefined {
  const hex = normalizeRgbHex(raw);
  if (!hex) return undefined;
  return `FF${hex.slice(1).toUpperCase()}`;
}

function parseA1Range(a1: string): { startRow: number; endRow: number; startColumn: number; endColumn: number } | null {
  const parts = a1.split(':');
  if (parts.length !== 2) return null;
  const parseRef = (ref: string) => {
    const m = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
    if (!m) return null;
    let col = 0;
    const upper = m[1]!.toUpperCase();
    for (let i = 0; i < upper.length; i++) {
      col = col * 26 + (upper.charCodeAt(i) - 64);
    }
    return { row: Number(m[2]) - 1, col: col - 1 };
  };
  const s = parseRef(parts[0]!);
  const e = parseRef(parts[1]!);
  if (!s || !e) return null;
  return {
    startRow: Math.min(s.row, e.row),
    endRow: Math.max(s.row, e.row),
    startColumn: Math.min(s.col, e.col),
    endColumn: Math.max(s.col, e.col),
  };
}

export async function importExcelBuffer(
  buf: Buffer,
  filename: string
): Promise<{ workbook: SpreadsheetWorkbook; plainText: string }> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const text = buf.toString('utf8');
    const delimiter = detectCsvDelimiter(text, lower.endsWith('.tsv'));
    const rawRows = parseDelimitedRows(text, delimiter);
    const workbook: SpreadsheetWorkbook = {
      sheets: [{ name: 'Sheet1', rows: normalizeGrid(rawRows) }],
      activeSheet: 0,
    };
    return { workbook, plainText: workbookToPlainText(workbook) };
  }

  const xl = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await xl.xlsx.load(buf as any);

  const sheets: SpreadsheetSheet[] = [];
  const univerSheetOrder: string[] = [];
  const univerSheets: Record<string, Record<string, unknown>> = {};
  const univerStyles: Record<string, Record<string, unknown>> = {};
  const styleKeyToId = new Map<string, string>();

  const internStyle = (style: Record<string, unknown>): string | undefined => {
    if (Object.keys(style).length === 0) return undefined;
    const key = JSON.stringify(style);
    const existing = styleKeyToId.get(key);
    if (existing) return existing;
    const id = `st_${styleKeyToId.size + 1}`;
    styleKeyToId.set(key, id);
    univerStyles[id] = style;
    return id;
  };

  xl.eachSheet((ws) => {
    const sheetIdx = sheets.length;
    const sheetId = `sheet_${sheetIdx + 1}`;
    const rawRows: string[][] = [];
    const rowCount = ws.actualRowCount || ws.rowCount;
    const colCount = Math.max(6, ws.actualColumnCount || ws.columnCount || 6);
    const cellData: Record<number, Record<number, Record<string, unknown>>> = {};
    const rowData: Record<number, { h: number }> = {};

    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r);
      if (typeof row.height === 'number' && row.height > 0) {
        rowData[r - 1] = { h: Math.min(240, Math.max(18, Math.round(row.height / 0.75))) };
      }
      const arr: string[] = [];
      for (let c = 1; c <= colCount; c++) {
        const xlCell = row.getCell(c);
        const strVal = excelCellToString(xlCell.value);
        arr.push(strVal);

        const st: Record<string, unknown> = {};
        if (xlCell.font?.bold) st.bl = 1;
        if (xlCell.font?.italic) st.it = 1;
        if (xlCell.font?.underline) st.ul = { s: 1 };
        if (xlCell.font?.strike) st.st = { s: 1 };
        if (xlCell.font?.size) st.fs = xlCell.font.size;
        const fontRgb = normalizeRgbHex(xlCell.font?.color?.argb);
        if (fontRgb) st.cl = { rgb: fontRgb };
        if (xlCell.fill && xlCell.fill.type === 'pattern' && 'fgColor' in xlCell.fill) {
          const bgRgb = normalizeRgbHex(xlCell.fill.fgColor?.argb);
          if (bgRgb) st.bg = { rgb: bgRgb };
        }
        if (xlCell.alignment?.horizontal === 'center') st.ht = 2;
        else if (xlCell.alignment?.horizontal === 'right') st.ht = 3;
        else if (xlCell.alignment?.horizontal === 'left') st.ht = 1;
        if (xlCell.alignment?.vertical === 'top') st.vt = 1;
        else if (xlCell.alignment?.vertical === 'middle') st.vt = 2;
        else if (xlCell.alignment?.vertical === 'bottom') st.vt = 3;
        if (xlCell.alignment?.wrapText) st.tb = 3;
        if (xlCell.numFmt && xlCell.numFmt !== 'General') {
          st.n = { pattern: xlCell.numFmt };
        }

        const styleId = internStyle(st);
        const trimmed = strVal.trim();
        if (trimmed !== '' || styleId) {
          if (!cellData[r - 1]) cellData[r - 1] = {};
          const uCell: Record<string, unknown> = {};
          if (trimmed.startsWith('=') && trimmed.length > 1) {
            uCell.f = trimmed;
            if (xlCell.value && typeof xlCell.value === 'object' && 'result' in xlCell.value) {
              const cached = xlCell.value.result;
              if (typeof cached === 'number') {
                uCell.v = cached;
                uCell.t = 2;
              } else if (typeof cached === 'string') {
                uCell.v = cached;
                uCell.t = 1;
              }
            }
          } else if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
            uCell.v = Number(trimmed);
            uCell.t = 2;
          } else if (trimmed === 'TRUE' || trimmed === 'FALSE') {
            uCell.v = trimmed === 'TRUE' ? 1 : 0;
            uCell.t = 3;
          } else if (strVal !== '') {
            uCell.v = strVal;
            uCell.t = 1;
          }
          if (styleId) uCell.s = styleId;
          cellData[r - 1]![c - 1] = uCell;
        }
      }
      rawRows.push(arr);
    }

    const columnData: Record<number, { w: number }> = {};
    for (let c = 1; c <= colCount; c++) {
      const w = ws.getColumn(c).width;
      if (typeof w === 'number' && w > 0) {
        columnData[c - 1] = { w: Math.min(360, Math.max(70, Math.round(w * 7.8))) };
      }
    }

    const mergeData: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }> = [];
    const rawMerges = (ws.model as { merges?: string[] } | undefined)?.merges ?? [];
    for (const m of rawMerges) {
      const parsed = parseA1Range(m);
      if (parsed) mergeData.push(parsed);
    }

    // Preserve frozen panes from Excel worksheet views
    let freeze: { xSplit: number; ySplit: number; startRow: number; startColumn: number } | undefined;
    const firstView = Array.isArray(ws.views) ? ws.views[0] : undefined;
    if (firstView && firstView.state === 'frozen') {
      const xSplit = Number((firstView as { xSplit?: number }).xSplit ?? 0);
      const ySplit = Number((firstView as { ySplit?: number }).ySplit ?? 0);
      if (xSplit > 0 || ySplit > 0) {
        freeze = { xSplit, ySplit, startRow: ySplit, startColumn: xSplit };
      }
    }

    const name = ws.name || `Sheet${sheetIdx + 1}`;
    sheets.push({
      name,
      rows: normalizeGrid(rawRows),
    });
    univerSheetOrder.push(sheetId);
    univerSheets[sheetId] = {
      id: sheetId,
      name,
      rowCount: Math.max(80, rowCount + 30),
      columnCount: Math.max(26, colCount + 8),
      defaultColumnWidth: 110,
      defaultRowHeight: 28,
      columnData,
      rowData,
      cellData,
      mergeData,
      ...(freeze ? { freeze } : {}),
    };
  });

  if (sheets.length === 0) {
    sheets.push({ name: 'Sheet1', rows: normalizeGrid([]) });
  }
  const workbook: SpreadsheetWorkbook = {
    sheets,
    activeSheet: 0,
    ...(univerSheetOrder.length > 0
      ? {
          univerSnapshot: {
            id: `imported_${Date.now()}`,
            name: filename.replace(/\.(xlsx|xls|csv|tsv)$/i, ''),
            appVersion: '3.0.0-alpha',
            styles: univerStyles,
            sheetOrder: univerSheetOrder,
            sheets: univerSheets,
          },
        }
      : {}),
  };
  return { workbook, plainText: workbookToPlainText(workbook) };
}

interface UniverBorderSideLike {
  s?: number;
  cl?: { rgb?: string };
}

interface UniverStyleLike {
  bl?: number;
  it?: number;
  ul?: { s?: number };
  st?: { s?: number };
  fs?: number;
  cl?: { rgb?: string };
  bg?: { rgb?: string };
  ht?: number;
  vt?: number;
  tb?: number;
  bd?: {
    t?: UniverBorderSideLike;
    b?: UniverBorderSideLike;
    l?: UniverBorderSideLike;
    r?: UniverBorderSideLike;
  };
  n?: { pattern?: string };
}

interface UniverCellLike {
  v?: string | number | boolean | null;
  f?: string | null;
  t?: number;
  s?: string | UniverStyleLike | null;
  p?: { body?: { dataStream?: string } };
}

interface UniverSheetLike {
  name?: string;
  cellData?: Record<string, Record<string, UniverCellLike>>;
  columnData?: Record<string, { w?: number }>;
  rowData?: Record<string, { h?: number }>;
  mergeData?: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }>;
  freeze?: { xSplit?: number; ySplit?: number };
}

export async function exportExcelBuffer(workbook: SpreadsheetWorkbook): Promise<Buffer> {
  const xl = new ExcelJS.Workbook();
  xl.creator = 'NebulaLoom Knowledge Base';
  xl.created = new Date();

  const snap = workbook.univerSnapshot as
    | {
        sheetOrder?: string[];
        sheets?: Record<string, UniverSheetLike>;
        styles?: Record<string, UniverStyleLike>;
      }
    | undefined;

  if (snap?.sheets && Object.keys(snap.sheets).length > 0) {
    const order = snap.sheetOrder?.length ? snap.sheetOrder : Object.keys(snap.sheets);
    const stylesDict = snap.styles ?? {};

    for (const [idx, sheetId] of order.entries()) {
      const uSheet = snap.sheets[sheetId];
      if (!uSheet) continue;
      const ws = xl.addWorksheet((uSheet.name || `Sheet${idx + 1}`).slice(0, 31));
      const cellData = uSheet.cellData ?? {};

      for (const [rKey, rowObj] of Object.entries(cellData)) {
        const r = Number(rKey);
        if (!Number.isFinite(r) || !rowObj) continue;
        const xlRow = ws.getRow(r + 1);
        for (const [cKey, cell] of Object.entries(rowObj)) {
          const c = Number(cKey);
          if (!Number.isFinite(c) || !cell) continue;
          const xlCell = xlRow.getCell(c + 1);

          if (typeof cell.f === 'string' && cell.f.trim()) {
            const formula = cell.f.trim();
            xlCell.value = {
              formula: formula.startsWith('=') ? formula.slice(1) : formula,
              ...(cell.v !== undefined && cell.v !== null && (typeof cell.v === 'number' || typeof cell.v === 'string')
                ? { result: cell.v }
                : {}),
            };
          } else if (cell.p?.body?.dataStream) {
            xlCell.value = cell.p.body.dataStream.replace(/[\r\n]+$/g, '');
          } else if (cell.v !== undefined && cell.v !== null) {
            if (cell.t === 3) {
              xlCell.value = Boolean(cell.v);
            } else if (cell.t === 2 && typeof cell.v === 'number') {
              xlCell.value = cell.v;
            } else {
              xlCell.value = cell.v;
            }
          }

          const styleObj =
            typeof cell.s === 'string'
              ? stylesDict[cell.s]
              : cell.s && typeof cell.s === 'object'
                ? cell.s
                : undefined;

          if (styleObj) {
            const font: Partial<ExcelJS.Font> = {};
            if (styleObj.bl === 1) font.bold = true;
            if (styleObj.it === 1) font.italic = true;
            if (styleObj.ul?.s === 1) font.underline = true;
            if (styleObj.st?.s === 1) font.strike = true;
            if (typeof styleObj.fs === 'number') font.size = styleObj.fs;
            const fontArgb = rgbToExcelArgb(styleObj.cl?.rgb);
            if (fontArgb) font.color = { argb: fontArgb };
            if (Object.keys(font).length > 0) xlCell.font = font;

            const bgArgb = rgbToExcelArgb(styleObj.bg?.rgb);
            if (bgArgb) {
              xlCell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: bgArgb },
              };
            }

            if (styleObj.ht || styleObj.vt || styleObj.tb === 3) {
              xlCell.alignment = {
                ...(styleObj.ht === 1
                  ? { horizontal: 'left' }
                  : styleObj.ht === 2
                    ? { horizontal: 'center' }
                    : styleObj.ht === 3
                      ? { horizontal: 'right' }
                      : {}),
                ...(styleObj.vt === 1
                  ? { vertical: 'top' }
                  : styleObj.vt === 2
                    ? { vertical: 'middle' }
                    : styleObj.vt === 3
                      ? { vertical: 'bottom' }
                      : {}),
                ...(styleObj.tb === 3 ? { wrapText: true } : {}),
              };
            }

            if (styleObj.bd) {
              const border: Partial<ExcelJS.Borders> = {};
              const toSide = (side?: UniverBorderSideLike): Partial<ExcelJS.Border> | undefined => {
                if (!side || !side.s) return undefined;
                const argb = rgbToExcelArgb(side.cl?.rgb);
                return { style: 'thin', ...(argb ? { color: { argb } } : {}) };
              };
              const top = toSide(styleObj.bd.t);
              const bottom = toSide(styleObj.bd.b);
              const left = toSide(styleObj.bd.l);
              const right = toSide(styleObj.bd.r);
              if (top) border.top = top;
              if (bottom) border.bottom = bottom;
              if (left) border.left = left;
              if (right) border.right = right;
              if (Object.keys(border).length > 0) xlCell.border = border;
            }

            if (styleObj.n?.pattern) {
              xlCell.numFmt = styleObj.n.pattern;
            }
          }
        }
        xlRow.commit();
      }

      if (uSheet.columnData) {
        for (const [cKey, colInfo] of Object.entries(uSheet.columnData)) {
          const c = Number(cKey);
          if (Number.isFinite(c) && typeof colInfo?.w === 'number' && colInfo.w > 0) {
            ws.getColumn(c + 1).width = Math.max(8, Math.round(colInfo.w / 7.5));
          }
        }
      }
      if (uSheet.rowData) {
        for (const [rKey, rowInfo] of Object.entries(uSheet.rowData)) {
          const r = Number(rKey);
          if (Number.isFinite(r) && typeof rowInfo?.h === 'number' && rowInfo.h > 0) {
            ws.getRow(r + 1).height = Math.round(rowInfo.h * 0.75);
          }
        }
      }
      if (Array.isArray(uSheet.mergeData)) {
        for (const m of uSheet.mergeData) {
          try {
            ws.mergeCells(m.startRow + 1, m.startColumn + 1, m.endRow + 1, m.endColumn + 1);
          } catch {
            // ignore overlapping merges
          }
        }
      }
      if (uSheet.freeze && ((uSheet.freeze.xSplit ?? 0) > 0 || (uSheet.freeze.ySplit ?? 0) > 0)) {
        ws.views = [
          {
            state: 'frozen',
            xSplit: uSheet.freeze.xSplit ?? 0,
            ySplit: uSheet.freeze.ySplit ?? 0,
          },
        ];
      }
    }

    const out = await xl.xlsx.writeBuffer();
    return Buffer.from(out);
  }

  const sheets = workbook.sheets?.length ? workbook.sheets : [{ name: 'Sheet1', rows: [['']] }];
  for (const sheet of sheets) {
    const ws = xl.addWorksheet(sheet.name.slice(0, 31) || 'Sheet');
    const rows = sheet.rows ?? [];
    rows.forEach((row, rIdx) => {
      const xlRow = ws.getRow(rIdx + 1);
      row.forEach((cellVal, cIdx) => {
        const trimmed = (cellVal ?? '').trim();
        const xlCell = xlRow.getCell(cIdx + 1);
        if (trimmed.startsWith('=') && trimmed.length > 1) {
          xlCell.value = { formula: trimmed.slice(1) };
        } else if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
          xlCell.value = Number(trimmed);
        } else {
          xlCell.value = cellVal ?? '';
        }
        if (rIdx === 0 && trimmed !== '') {
          xlCell.font = { bold: true };
          xlCell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFE2E8F0' },
          };
        }
      });
      xlRow.commit();
    });

    const maxCols = Math.max(1, ...rows.map((r) => r.length));
    for (let c = 1; c <= maxCols; c++) {
      let maxLen = 12;
      for (const r of rows) {
        const len = (r[c - 1] ?? '').length;
        if (len > maxLen) maxLen = Math.min(42, len + 4);
      }
      ws.getColumn(c).width = maxLen;
    }
  }

  const out = await xl.xlsx.writeBuffer();
  return Buffer.from(out);
}

export function exportCsvString(workbook: SpreadsheetWorkbook): string {
  const sheet = workbook.sheets[workbook.activeSheet ?? 0] ?? workbook.sheets[0];
  if (!sheet) return '';
  const escapeCsv = (cell: string) => {
    if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
    return cell;
  };
  const rows = [...sheet.rows];
  while (rows.length > 1 && rows[rows.length - 1]!.every((c) => !c.trim())) {
    rows.pop();
  }
  return '\uFEFF' + rows.map((r) => r.map((c) => escapeCsv(c ?? '')).join(',')).join('\n');
}

export function exportTsvString(workbook: SpreadsheetWorkbook): string {
  const sheet = workbook.sheets[workbook.activeSheet ?? 0] ?? workbook.sheets[0];
  if (!sheet) return '';
  const rows = [...sheet.rows];
  while (rows.length > 1 && rows[rows.length - 1]!.every((c) => !c.trim())) {
    rows.pop();
  }
  return rows
    .map((r) => r.map((c) => (c ?? '').replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t'))
    .join('\n');
}

// ==================== PDF Text Indexer (Raw + FlateDecode + TJ + Hex Strings) ====================

function unescapePdfLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        out += ' ';
        i++;
      } else if (next === 't') {
        out += ' ';
        i++;
      } else if (next === '(' || next === ')' || next === '\\') {
        out += next;
        i++;
      } else if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
        const code = parseInt(oct, 8);
        if (code >= 32 && code <= 126) out += String.fromCharCode(code);
        i += oct.length;
      } else {
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  // UTF-16BE BOM (FEFF) used for CJK / Unicode strings in PDFs
  if (padded.toUpperCase().startsWith('FEFF') && padded.length >= 8) {
    let out = '';
    for (let i = 4; i + 3 < padded.length; i += 4) {
      const code = parseInt(padded.slice(i, i + 4), 16);
      if (Number.isFinite(code) && code >= 32) out += String.fromCharCode(code);
    }
    return out;
  }
  const bytes = Buffer.from(padded, 'hex');
  return bytes.toString('latin1');
}

function extractTextFromPdfContentStream(content: string, outChunks: string[]): void {
  // 1. Simple literal strings: (...) Tj / ' / "
  const tjRe = /\(((?:\\.|[^()\\]){1,500})\)\s*(?:Tj|'|")/g;
  let m: RegExpExecArray | null;
  while ((m = tjRe.exec(content)) !== null) {
    const cleaned = unescapePdfLiteral(m[1]!)
      .replace(/[^\x20-\x7E\u4e00-\u9fa5\u3000-\u303F\uFF00-\uFFEF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2) outChunks.push(cleaned);
    if (outChunks.length >= 400) return;
  }

  // 2. Hex strings: <...> Tj
  const hexTjRe = /<([0-9A-Fa-f\s]{4,1000})>\s*Tj/g;
  while ((m = hexTjRe.exec(content)) !== null) {
    const cleaned = decodePdfHexString(m[1]!)
      .replace(/[^\x20-\x7E\u4e00-\u9fa5\u3000-\u303F\uFF00-\uFFEF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2) outChunks.push(cleaned);
    if (outChunks.length >= 400) return;
  }

  // 3. Text positioning arrays: [(Hello) -20 (World)] TJ
  const arrayTjRe = /\[([\s\S]{1,2000}?)\]\s*TJ/g;
  while ((m = arrayTjRe.exec(content)) !== null) {
    const inner = m[1]!;
    const segParts: string[] = [];
    const itemRe = /\(((?:\\.|[^()\\])*)\)|<([0-9A-Fa-f\s]+)>/g;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(inner)) !== null) {
      if (im[1] !== undefined) segParts.push(unescapePdfLiteral(im[1]));
      else if (im[2] !== undefined) segParts.push(decodePdfHexString(im[2]));
    }
    const joined = segParts
      .join('')
      .replace(/[^\x20-\x7E\u4e00-\u9fa5\u3000-\u303F\uFF00-\uFFEF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (joined.length >= 2) outChunks.push(joined);
    if (outChunks.length >= 400) return;
  }
}

export function extractPdfPlainText(buf: Buffer): string {
  try {
    const latin = buf.toString('latin1');
    const chunks: string[] = [];

    // Pass 1: Extract directly from any uncompressed text operators
    extractTextFromPdfContentStream(latin, chunks);

    // Pass 2: Inflate FlateDecode compressed streams (standard in virtually all real PDFs)
    const streamToken = Buffer.from('stream');
    const endStreamToken = Buffer.from('endstream');
    let searchPos = 0;
    let streamsChecked = 0;

    while (searchPos < buf.length && streamsChecked < 64 && chunks.length < 400) {
      const sIdx = buf.indexOf(streamToken, searchPos);
      if (sIdx < 0) break;
      const eIdx = buf.indexOf(endStreamToken, sIdx + 6);
      if (eIdx < 0) break;

      // Check preceding dictionary snippet for /FlateDecode
      const dictStart = Math.max(0, sIdx - 320);
      const dictSnippet = buf.subarray(dictStart, sIdx).toString('latin1');
      let dataStart = sIdx + 6;
      if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
      else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;

      let dataEnd = eIdx;
      while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)) {
        dataEnd--;
      }

      searchPos = eIdx + 9;
      streamsChecked++;

      const rawSlice = buf.subarray(dataStart, dataEnd);
      if (rawSlice.length === 0 || rawSlice.length > 2 * 1024 * 1024) continue;

      if (/\/FlateDecode\b/.test(dictSnippet)) {
        let inflated: Buffer | null = null;
        try {
          inflated = inflateSync(rawSlice);
        } catch {
          try {
            inflated = inflateRawSync(rawSlice);
          } catch {
            inflated = null;
          }
        }
        if (inflated && inflated.length > 0 && inflated.length <= 4 * 1024 * 1024) {
          extractTextFromPdfContentStream(inflated.toString('latin1'), chunks);
        }
      }
    }

    // Deduplicate consecutive identical segments
    const deduped: string[] = [];
    for (const c of chunks) {
      if (deduped[deduped.length - 1] !== c) deduped.push(c);
    }
    return deduped.join(' ').slice(0, 12000);
  } catch {
    return '';
  }
}
