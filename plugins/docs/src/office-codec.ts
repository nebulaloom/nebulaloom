import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';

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

export function sanitizeDocHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
}

export function stripHtmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToMarkdownApprox(html: string): string {
  let out = sanitizeDocHtml(html);
  out = out.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, t: string) => `# ${stripHtmlToText(t)}\n\n`);
  out = out.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, t: string) => `## ${stripHtmlToText(t)}\n\n`);
  out = out.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, t: string) => `### ${stripHtmlToText(t)}\n\n`);
  out = out.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**');
  out = out.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**');
  out = out.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*');
  out = out.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  out = out.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t: string) => `- ${stripHtmlToText(t)}\n`);
  out = out.replace(
    /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi,
    (_, t: string) => `> ${stripHtmlToText(t)}\n\n`
  );
  return stripHtmlToText(out);
}

export function markdownToBasicHtml(md: string): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

  const lines = md.split('\n');
  const htmlParts: string[] = [];
  let inList = false;
  let inCode = false;
  let codeBuf: string[] = [];

  const flushList = () => {
    if (inList) {
      htmlParts.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      flushList();
      if (inCode) {
        htmlParts.push(`<pre><code>${esc(codeBuf.join('\n'))}</code></pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (line.startsWith('### ')) {
      flushList();
      htmlParts.push(`<h3>${inline(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      flushList();
      htmlParts.push(`<h2>${inline(line.slice(3))}</h2>`);
    } else if (line.startsWith('# ')) {
      flushList();
      htmlParts.push(`<h1>${inline(line.slice(2))}</h1>`);
    } else if (line.startsWith('> ')) {
      flushList();
      htmlParts.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`);
    } else if (line.trim() === '---') {
      flushList();
      htmlParts.push('<hr />');
    } else if (line.trim() === '') {
      flushList();
    } else {
      flushList();
      htmlParts.push(`<p>${inline(line)}</p>`);
    }
  }
  flushList();
  return htmlParts.join('\n');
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
  const html = sanitizeDocHtml(htmlRes.value || `<p>${textRes.value}</p>`);
  const plainText = (textRes.value || stripHtmlToText(html)).trim();
  const markdown = htmlToMarkdownApprox(html) || plainText;
  return { html, markdown, plainText };
}

export async function exportDocxBuffer(input: {
  title: string;
  html?: string;
  markdown?: string;
}): Promise<Buffer> {
  const sourceHtml = input.html?.trim()
    ? sanitizeDocHtml(input.html)
    : markdownToBasicHtml(input.markdown ?? '');

  const children: Array<Paragraph | Table> = [];

  // Parse top-level block tags (h1-h3, p, li, blockquote, pre, table) cleanly into genuine OOXML nodes
  const blockRegex =
    /<(h1|h2|h3|p|li|blockquote|pre|table)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let foundBlocks = false;

  while ((match = blockRegex.exec(sourceHtml)) !== null) {
    foundBlocks = true;
    const tag = match[1]!.toLowerCase();
    const inner = match[2]!;

    if (tag === 'table') {
      const rowMatches = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
      const tableRows: TableRow[] = [];
      for (const rm of rowMatches) {
        const cellMatches = [...rm[1]!.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
        if (cellMatches.length === 0) continue;
        tableRows.push(
          new TableRow({
            children: cellMatches.map((cm) => {
              const isHeader = cm[1]!.toLowerCase() === 'th';
              const cellText = stripHtmlToText(cm[2]!);
              return new TableCell({
                width: { size: Math.floor(9000 / cellMatches.length), type: WidthType.DXA },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: cellText, bold: isHeader })],
                  }),
                ],
              });
            }),
          })
        );
      }
      if (tableRows.length > 0) {
        children.push(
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
      continue;
    }

    const text = stripHtmlToText(inner);
    if (!text) continue;

    if (tag === 'h1') {
      children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_1 }));
    } else if (tag === 'h2') {
      children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_2 }));
    } else if (tag === 'h3') {
      children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_3 }));
    } else if (tag === 'li') {
      children.push(new Paragraph({ text, bullet: { level: 0 } }));
    } else if (tag === 'blockquote') {
      children.push(
        new Paragraph({
          indent: { left: 480 },
          children: [new TextRun({ text, italics: true, color: '475569' })],
        })
      );
    } else if (tag === 'pre') {
      children.push(
        new Paragraph({
          children: [new TextRun({ text, font: 'Courier New', size: 20 })],
        })
      );
    } else {
      // Preserve inline bold/italic segments inside paragraphs
      const runs: TextRun[] = [];
      const segments = inner.split(/(<(?:strong|b|em|i|code)\b[^>]*>[\s\S]*?<\/(?:strong|b|em|i|code)>)/gi);
      for (const seg of segments) {
        if (!seg) continue;
        const boldMatch = /^<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>$/i.exec(seg);
        const italicMatch = /^<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>$/i.exec(seg);
        const codeMatch = /^<code\b[^>]*>([\s\S]*?)<\/code>$/i.exec(seg);
        if (boldMatch) {
          runs.push(new TextRun({ text: stripHtmlToText(boldMatch[1]!), bold: true }));
        } else if (italicMatch) {
          runs.push(new TextRun({ text: stripHtmlToText(italicMatch[1]!), italics: true }));
        } else if (codeMatch) {
          runs.push(new TextRun({ text: stripHtmlToText(codeMatch[1]!), font: 'Courier New' }));
        } else {
          const clean = stripHtmlToText(seg);
          if (clean) runs.push(new TextRun({ text: clean }));
        }
      }
      children.push(new Paragraph({ children: runs.length > 0 ? runs : [new TextRun(text)] }));
    }
  }

  if (!foundBlocks) {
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

// ==================== Excel (.xlsx / .csv) Codec ====================

function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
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
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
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

function normalizeGrid(rawRows: string[][], minRows = 12, minCols = 6): string[][] {
  const maxCols = Math.max(
    minCols,
    ...rawRows.map((r) => r.length)
  );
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
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('formula' in val && typeof val.formula === 'string') {
      return `=${val.formula}`;
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('');
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text;
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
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
    const rawRows = parseCsvRows(buf.toString('utf8'));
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

    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r);
      const arr: string[] = [];
      for (let c = 1; c <= colCount; c++) {
        const xlCell = row.getCell(c);
        const strVal = excelCellToString(xlCell.value);
        arr.push(strVal);

        const st: Record<string, unknown> = {};
        if (xlCell.font?.bold) st.bl = 1;
        if (xlCell.font?.italic) st.it = 1;
        if (xlCell.font?.underline) st.ul = { s: 1 };
        if (xlCell.font?.size) st.fs = xlCell.font.size;
        const fontRgb = normalizeRgbHex(xlCell.font?.color?.argb);
        if (fontRgb) st.cl = { rgb: fontRgb };
        if (xlCell.fill && xlCell.fill.type === 'pattern' && 'fgColor' in xlCell.fill) {
          const bgRgb = normalizeRgbHex(xlCell.fill.fgColor?.argb);
          if (bgRgb) st.bg = { rgb: bgRgb };
        }
        if (xlCell.alignment?.horizontal === 'center') st.ht = 2;
        else if (xlCell.alignment?.horizontal === 'right') st.ht = 3;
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
      cellData,
      mergeData,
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
            name: filename.replace(/\.(xlsx|xls|csv)$/i, ''),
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

interface UniverStyleLike {
  bl?: number;
  it?: number;
  ul?: { s?: number };
  fs?: number;
  cl?: { rgb?: string };
  bg?: { rgb?: string };
  ht?: number;
  vt?: number;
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
            xlCell.value = { formula: formula.startsWith('=') ? formula.slice(1) : formula };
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

            if (styleObj.ht || styleObj.vt) {
              xlCell.alignment = {
                ...(styleObj.ht === 2
                  ? { horizontal: 'center' }
                  : styleObj.ht === 3
                    ? { horizontal: 'right' }
                    : {}),
                ...(styleObj.vt === 2 ? { vertical: 'middle' } : {}),
              };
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

    // Set comfortable column widths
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
  // Trim trailing all-empty rows for clean CSV
  const rows = [...sheet.rows];
  while (rows.length > 1 && rows[rows.length - 1]!.every((c) => !c.trim())) {
    rows.pop();
  }
  return '\uFEFF' + rows.map((r) => r.map((c) => escapeCsv(c ?? '')).join(',')).join('\n');
}

// ==================== Lightweight PDF Text Indexer ====================

export function extractPdfPlainText(buf: Buffer): string {
  try {
    const latin = buf.toString('latin1');
    const chunks: string[] = [];
    // Extract literal strings inside PDF text operators `(...) Tj` / `[(...)] TJ`
    const matches = latin.matchAll(/\(([^()\\]{2,200})\)\s*(?:Tj|'|")/g);
    for (const m of matches) {
      const cleaned = m[1]!.replace(/[^\x20-\x7E\u4e00-\u9fa5]/g, ' ').trim();
      if (cleaned.length >= 2) chunks.push(cleaned);
      if (chunks.length >= 200) break;
    }
    return chunks.join(' ').slice(0, 6000);
  } catch {
    return '';
  }
}
