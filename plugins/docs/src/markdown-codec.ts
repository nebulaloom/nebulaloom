// Shared zero-dependency GFM Markdown <-> Safe HTML codec & lightweight HTML tree parser.
// Designed for deterministic parity between Node server (`plugins/docs`) and Web/Desktop/Mobile (`apps/web`).

export interface DocHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  id: string;
}

export interface HtmlNode {
  type: 'element' | 'text';
  tag?: string;
  attrs?: Record<string, string>;
  children?: HtmlNode[];
  text?: string;
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const DANGEROUS_CONTAINER_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'style',
  'svg',
  'math',
  'form',
  'textarea',
  'select',
  'option',
  'button',
  'noscript',
  'template',
  'head',
  'title',
];

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function isSafeUrl(rawUrl: string, allowDataImage = false): boolean {
  const trimmed = decodeHtmlEntities(rawUrl).replace(/[\u0000-\u001F\u007F]+/g, '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return !trimmed.startsWith('//');
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('mailto:') || lower.startsWith('tel:')) {
    return true;
  }
  if (allowDataImage && SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return true;
  }
  // Reject any explicit scheme (javascript:, vbscript:, data:, file:, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return false;
  }
  return true;
}

export function sanitizeUrl(rawUrl: string, allowDataImage = false): string {
  const trimmed = rawUrl.trim();
  return isSafeUrl(trimmed, allowDataImage) ? trimmed : '';
}

function sanitizeInlineStyle(styleVal: string): string {
  const cleaned = styleVal
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(';')
    .map((decl) => decl.trim())
    .filter((decl) => {
      if (!decl) return false;
      const lower = decl.toLowerCase();
      if (
        lower.includes('expression(') ||
        lower.includes('javascript:') ||
        lower.includes('vbscript:') ||
        lower.includes('url(') ||
        lower.includes('@import') ||
        lower.includes('behavior:') ||
        lower.includes('-moz-binding')
      ) {
        return false;
      }
      const prop = lower.split(':')[0]?.trim() ?? '';
      return (
        prop === 'text-align' ||
        prop === 'color' ||
        prop === 'background-color' ||
        prop === 'width' ||
        prop === 'max-width' ||
        prop === 'height' ||
        prop === 'font-weight' ||
        prop === 'font-style' ||
        prop === 'text-decoration' ||
        prop === 'vertical-align'
      );
    })
    .join('; ');
  return cleaned;
}

export function sanitizeDocHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  let out = rawHtml;

  // Strip dangerous containers including their content
  for (const tag of DANGEROUS_CONTAINER_TAGS) {
    const pairRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    const openOnlyRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    out = out.replace(pairRe, '').replace(openOnlyRe, '');
  }

  // Strip dangerous void tags (meta, base, link)
  out = out.replace(/<(?:meta|base|link)\b[^>]*\/?>/gi, '');

  // Restrict <input> strictly to task-list checkboxes
  out = out.replace(/<input\b([^>]*)>/gi, (full, attrsStr: string) => {
    if (!/\btype\s*=\s*(?:"checkbox"|'checkbox'|checkbox\b)/i.test(attrsStr)) {
      return '';
    }
    const isChecked = /\bchecked(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i.test(attrsStr);
    const isDisabled = /\bdisabled(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i.test(attrsStr);
    const idxMatch = /\bdata-task-index\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i.exec(attrsStr);
    const idx = idxMatch ? (idxMatch[1] ?? idxMatch[2] ?? idxMatch[3]) : undefined;
    const parts = ['<input type="checkbox" class="doc-task-checkbox"'];
    if (idx !== undefined) parts.push(`data-task-index="${idx}"`);
    if (isChecked) parts.push('checked');
    if (isDisabled) parts.push('disabled');
    return `${parts.join(' ')} />`;
  });

  // Strip event handlers & srcdoc/formaction attributes
  out = out
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Sanitize href, src, and style attributes on remaining tags
  out = out.replace(/<([a-z][a-z0-9]*)\b([^>]*)>/gi, (full, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!rawAttrs.trim()) return full;
    const sanitizedAttrs = rawAttrs.replace(
      /\b(href|src|style)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (_, attrName: string, dq?: string, sq?: string, uq?: string) => {
        const lowerAttr = attrName.toLowerCase();
        const val = dq ?? sq ?? uq ?? '';
        if (lowerAttr === 'style') {
          const safeStyle = sanitizeInlineStyle(val);
          return safeStyle ? `style="${escapeHtml(safeStyle)}"` : '';
        }
        const allowDataImg = lowerAttr === 'src' && tag === 'img';
        const safe = sanitizeUrl(val, allowDataImg);
        if (!safe) return '';
        return `${lowerAttr}="${escapeHtml(decodeHtmlEntities(safe))}"`;
      }
    );
    return `<${rawTag}${sanitizedAttrs}>`;
  });

  return out.trim();
}

export function stripHtmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|section|article|summary)>/gi, '\n')
      .replace(/<\/(td|th)>/gi, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function slugifyHeading(text: string, used?: Map<string, number>): string {
  const base = text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-') || 'section';
  if (!used) return base;
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

// ==================== Lightweight Pure-TS HTML Tree Parser ====================

function parseHtmlAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    const name = m[1]!.toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeHtmlEntities(val);
  }
  return attrs;
}

export function parseHtmlNodes(rawHtml: string): HtmlNode[] {
  const html = sanitizeDocHtml(rawHtml);
  const root: HtmlNode = { type: 'element', tag: 'root', attrs: {}, children: [] };
  const stack: HtmlNode[] = [root];

  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9]*)\s*>|<([a-zA-Z][a-zA-Z0-9]*)([^>]*?)(\/?)>/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  const pushText = (txt: string) => {
    if (!txt) return;
    const parent = stack[stack.length - 1]!;
    parent.children!.push({ type: 'text', text: decodeHtmlEntities(txt) });
  };

  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > lastIdx) {
      pushText(html.slice(lastIdx, match.index));
    }
    lastIdx = tokenRe.lastIndex;

    const full = match[0]!;
    if (full.startsWith('<!--')) continue;

    if (match[1]) {
      // Closing tag
      const closeTag = match[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const tag = match[2]!.toLowerCase();
    const rawAttrs = match[3] ?? '';
    const selfClosing = match[4] === '/' || VOID_HTML_TAGS.has(tag);

    // Auto-close implicit siblings like <li> inside <li> or <p> inside <p>
    if (tag === 'li' && stack[stack.length - 1]?.tag === 'li') {
      stack.pop();
    } else if (tag === 'p' && stack[stack.length - 1]?.tag === 'p') {
      stack.pop();
    } else if ((tag === 'td' || tag === 'th') && (stack[stack.length - 1]?.tag === 'td' || stack[stack.length - 1]?.tag === 'th')) {
      stack.pop();
    } else if (tag === 'tr' && stack[stack.length - 1]?.tag === 'tr') {
      stack.pop();
    }

    const node: HtmlNode = {
      type: 'element',
      tag,
      attrs: parseHtmlAttributes(rawAttrs),
      children: [],
    };
    stack[stack.length - 1]!.children!.push(node);

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (lastIdx < html.length) {
    pushText(html.slice(lastIdx));
  }

  return root.children ?? [];
}

export function extractNodeText(node: HtmlNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.tag === 'br') return '\n';
  return (node.children ?? []).map(extractNodeText).join('');
}

// ==================== Full GFM Markdown -> Safe HTML ====================

interface RefLinkDef {
  url: string;
  title?: string;
}

interface MarkdownParseContext {
  refLinks: Map<string, RefLinkDef>;
  footnotes: Map<string, string>;
  usedFootnotes: string[];
  headings: DocHeading[];
  usedSlugs: Map<string, number>;
  taskCounter: { count: number };
}

const CALLOUT_LABELS: Record<string, string> = {
  note: 'NOTE',
  info: 'INFO',
  tip: 'TIP',
  important: 'IMPORTANT',
  warning: 'WARNING',
  caution: 'CAUTION',
};

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  let codeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|' && !inCode) {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (trimmed[i + run] === '`') run++;
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      cur += '`'.repeat(run);
      i += run - 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine: string): Array<'left' | 'center' | 'right' | null> | null {
  const trimmed = sepLine.trim();
  if (!trimmed.includes('-')) return null;
  if (!/^\|?[\s:|-]+\|?$/.test(trimmed)) return null;
  const cols = splitTableRow(trimmed);
  if (cols.length === 0) return null;
  const aligns: Array<'left' | 'center' | 'right' | null> = [];
  for (const col of cols) {
    const c = col.trim();
    if (!/^:?-{1,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}

function parseMarkdownDestAndTitle(raw: string): { url: string; title?: string } {
  const s = raw.trim();
  if (!s) return { url: '' };
  let url = '';
  let rest = '';
  if (s.startsWith('<')) {
    const endAngle = s.indexOf('>');
    if (endAngle > 0) {
      url = s.slice(1, endAngle).trim();
      rest = s.slice(endAngle + 1).trim();
    } else {
      url = s;
    }
  } else {
    // Allow balanced parentheses inside URLs (e.g. Wikipedia links)
    let depth = 0;
    let splitIdx = s.length;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (ch === '(') depth++;
      else if (ch === ')' && depth > 0) depth--;
      else if (/\s/.test(ch) && depth === 0) {
        splitIdx = i;
        break;
      }
    }
    url = s.slice(0, splitIdx).trim();
    rest = s.slice(splitIdx).trim();
  }
  let title: string | undefined;
  if (rest) {
    const tm = /^(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))$/.exec(rest);
    if (tm) title = tm[1] ?? tm[2] ?? tm[3];
  }
  return { url, title };
}

function parseInlineMarkdown(raw: string, ctx: MarkdownParseContext): string {
  if (!raw) return '';
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const id = tokens.length;
    tokens.push(html);
    return `\u0000T${id}\u0000`;
  };

  let s = raw;

  // 1. Protect inline code spans (supporting multi-backtick spans like ``code `here` ``)
  s = s.replace(/(`+)([\s\S]*?)\1/g, (_, _ticks: string, body: string) => {
    const cleaned = body.startsWith(' ') && body.endsWith(' ') && body.trim().length > 0
      ? body.slice(1, -1)
      : body;
    return stash(`<code>${escapeHtml(cleaned)}</code>`);
  });

  // 1b. Protect Display LaTeX Math inside paragraphs/list-items: $$...$$ and \[...\]
  s = s.replace(/(^|[^\\])\$\$([\s\S]+?)\$\$/g, (_, lead: string, tex: string) => {
    const cleanTex = tex.trim();
    if (!cleanTex) return `${lead}$$$$`;
    return `${lead}${stash(`<span class="doc-math-block" data-math="${escapeHtml(cleanTex)}" data-display="true" contenteditable="false">${escapeHtml(cleanTex)}</span>`)}`;
  });
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => {
    const cleanTex = tex.trim();
    if (!cleanTex) return '\\[\\]';
    return stash(`<span class="doc-math-block" data-math="${escapeHtml(cleanTex)}" data-display="true" contenteditable="false">${escapeHtml(cleanTex)}</span>`);
  });

  // 1c. Protect Inline LaTeX Math: $...$ (currency-safe: no leading/trailing space) and \(...\)
  s = s.replace(
    /(^|[^\\$])\$(?!\s)((?:\\.|[^$\\])+?)(?<!\s)\$(?!\d)/g,
    (full, lead: string, tex: string) => {
      if (tex.includes('\n\n')) return full;
      const cleanTex = tex.trim();
      if (!cleanTex) return full;
      return `${lead}${stash(`<span class="doc-math-inline" data-math="${escapeHtml(cleanTex)}" contenteditable="false">${escapeHtml(cleanTex)}</span>`)}`;
    }
  );
  s = s.replace(/\\\(([^\n]+?)\\\)/g, (_, tex: string) => {
    const cleanTex = tex.trim();
    if (!cleanTex) return '\\(\\)';
    return stash(`<span class="doc-math-inline" data-math="${escapeHtml(cleanTex)}" contenteditable="false">${escapeHtml(cleanTex)}</span>`);
  });

  // 2. Protect backslash escapes (including \$ for literal currency)
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|~^=<>$])/g, (_, ch: string) => stash(escapeHtml(ch)));

  // 3. Protect safe inline HTML tags (<br>, <u>, <sub>, <sup>, <kbd>, <mark>, <del>, <s>, <a>, <img>, <span>, <strong>, <em>)
  s = s.replace(
    /<(\/?)(br|u|sub|sup|kbd|mark|del|s|strong|b|em|i|span|a|img)\b([^>]*)>/gi,
    (full) => stash(sanitizeDocHtml(full))
  );

  // 4. Autolinks <https://...> or <email@host>
  s = s.replace(/<(https?:\/\/[^\s<>]+)>/gi, (_, url: string) => {
    const safe = sanitizeUrl(url);
    if (!safe) return escapeHtml(`<${url}>`);
    return stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`);
  });
  s = s.replace(/<([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})>/g, (_, email: string) => {
    return stash(`<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`);
  });

  // 5. Escape remaining raw HTML brackets
  s = escapeHtml(s);

  // 6. Images: ![alt](url "title")
  s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt: string, dest: string) => {
    const { url, title } = parseMarkdownDestAndTitle(decodeHtmlEntities(dest));
    const safe = sanitizeUrl(url, true);
    if (!safe) return full;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(decodeHtmlEntities(alt))}"${titleAttr} loading="lazy" />`);
  });

  // 7. Reference images: ![alt][ref]
  s = s.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, (full, alt: string, refKey: string) => {
    const key = (refKey || alt).trim().toLowerCase();
    const def = ctx.refLinks.get(key);
    if (!def) return full;
    const safe = sanitizeUrl(def.url, true);
    if (!safe) return full;
    const titleAttr = def.title ? ` title="${escapeHtml(def.title)}"` : '';
    return stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(decodeHtmlEntities(alt))}"${titleAttr} loading="lazy" />`);
  });

  // 8. Footnote references: [^id]
  s = s.replace(/\[\^([a-zA-Z0-9_-]+)\]/g, (full, fnId: string) => {
    if (!ctx.footnotes.has(fnId)) return full;
    let num = ctx.usedFootnotes.indexOf(fnId) + 1;
    if (num === 0) {
      ctx.usedFootnotes.push(fnId);
      num = ctx.usedFootnotes.length;
    }
    const safeId = encodeURIComponent(fnId);
    return stash(
      `<sup class="doc-footnote-ref"><a href="#fn-${safeId}" id="fnref-${safeId}">[${num}]</a></sup>`
    );
  });

  // 9. Inline links: [label](url "title") (allows stashed tokens inside label, e.g. badges/code)
  s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (full, label: string, dest: string) => {
    const { url, title } = parseMarkdownDestAndTitle(decodeHtmlEntities(dest));
    const safe = sanitizeUrl(url, false);
    if (!safe) return full;
    const isExternal = /^https?:\/\//i.test(safe);
    const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    const renderedLabel = formatInlineEmphasis(label);
    return stash(`<a href="${escapeHtml(safe)}"${titleAttr}${targetAttr}>${renderedLabel}</a>`);
  });

  // 10. Reference links: [label][ref]
  s = s.replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (full, label: string, refKey: string) => {
    const key = (refKey || label).trim().toLowerCase();
    const def = ctx.refLinks.get(key);
    if (!def) return full;
    const safe = sanitizeUrl(def.url, false);
    if (!safe) return full;
    const isExternal = /^https?:\/\//i.test(safe);
    const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    const titleAttr = def.title ? ` title="${escapeHtml(def.title)}"` : '';
    const renderedLabel = formatInlineEmphasis(label);
    return stash(`<a href="${escapeHtml(safe)}"${titleAttr}${targetAttr}>${renderedLabel}</a>`);
  });

  // 11. GFM Bare URL autolinks (ASCII URL chars only so trailing CJK punctuation/text is never swallowed)
  s = s.replace(
    /(^|[^A-Za-z0-9_/"'=])((?:https?:\/\/)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g,
    (_, lead: string, rawUrl: string) => {
      let urlPart = rawUrl;
      let trailing = '';
      // Strip trailing ASCII sentence punctuation
      const pm = /^(.*?)([.,;:!?]+)$/.exec(urlPart);
      if (pm) {
        urlPart = pm[1]!;
        trailing = pm[2]! + trailing;
      }
      // Strip unmatched trailing closing parens/brackets
      while (urlPart.endsWith(')')) {
        const opens = (urlPart.match(/\(/g) ?? []).length;
        const closes = (urlPart.match(/\)/g) ?? []).length;
        if (closes > opens) {
          urlPart = urlPart.slice(0, -1);
          trailing = ')' + trailing;
        } else {
          break;
        }
      }
      const safe = sanitizeUrl(decodeHtmlEntities(urlPart), false);
      if (!safe) return `${lead}${rawUrl}`;
      return `${lead}${stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`)}${trailing}`;
    }
  );

  // 12. Emphasis, strikethrough, highlight, underline, sup/sub
  s = formatInlineEmphasis(s);

  // 13. Restore stashed tokens (multiple passes in case a link label contained stashed code/img)
  for (let pass = 0; pass < 3 && s.includes('\u0000T'); pass++) {
    s = s.replace(/\u0000T(\d+)\u0000/g, (_, idx: string) => tokens[Number(idx)] ?? '');
  }

  return s;
}

function formatInlineEmphasis(input: string): string {
  let s = input;
  // Bold + Italic: ***text*** or ___text___
  s = s.replace(/\*\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/(^|[^\p{L}\p{N}])___([^\s_](?:[^_]*?[^\s_])?)___(?=$|[^\p{L}\p{N}])/gu, '$1<strong><em>$2</em></strong>');

  // Bold: **text** or __text__
  s = s.replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\p{L}\p{N}])__([^\s_](?:[\s\S]*?[^\s_])?)__(?=$|[^\p{L}\p{N}])/gu, '$1<strong>$2</strong>');

  // Italic: *text* or _text_ (word-boundary safe so snake_case_var stays intact)
  s = s.replace(/\*([^\s*](?:[^*\n]*?[^\s*])?)\*/g, '<em>$1</em>');
  s = s.replace(/(^|[^\p{L}\p{N}])_([^\s_](?:[^_\n]*?[^\s_])?)_(?=$|[^\p{L}\p{N}])/gu, '$1<em>$2</em>');

  // Strikethrough: ~~text~~
  s = s.replace(/~~([^\s~](?:[^~\n]*?[^\s~])?)~~/g, '<del>$1</del>');

  // Highlight: ==text==
  s = s.replace(/==([^\s=](?:[^=\n]*?[^\s=])?)==/g, '<mark>$1</mark>');

  // Underline: ++text++
  s = s.replace(/\+\+([^\s+](?:[^+\n]*?[^\s+])?)\+\+/g, '<u>$1</u>');

  // Superscript ^x^ and Subscript ~x~ (single token without whitespace)
  s = s.replace(/\^([^\s^\n]+)\^/g, '<sup>$1</sup>');
  s = s.replace(/(^|[^~])~([^\s~\n]+)~(?!~)/g, '$1<sub>$2</sub>');

  return s;
}

function isHorizontalRule(line: string): boolean {
  const t = line.trim();
  return /^(?:\*(?:\s*\*){2,}|-(?:\s*-){2,}|_(?:\s*_){2,})$/.test(t);
}

interface ParsedListItem {
  indent: number;
  ordered: boolean;
  startNum: number;
  checked?: boolean;
  lines: string[];
}

function matchListLine(line: string): { indent: number; ordered: boolean; startNum: number; checked?: boolean; content: string } | null {
  const ulMatch = /^([ \t]*)([-*+])[ \t]+([\s\S]*)$/.exec(line);
  if (ulMatch) {
    const indent = ulMatch[1]!.replace(/\t/g, '  ').length;
    const rawContent = ulMatch[3]!;
    const taskMatch = /^\[([ xX])\][ \t]+([\s\S]*)$/.exec(rawContent);
    if (taskMatch) {
      return {
        indent,
        ordered: false,
        startNum: 1,
        checked: taskMatch[1]!.toLowerCase() === 'x',
        content: taskMatch[2]!,
      };
    }
    return { indent, ordered: false, startNum: 1, content: rawContent };
  }
  const olMatch = /^([ \t]*)(\d{1,9})[.)][ \t]+([\s\S]*)$/.exec(line);
  if (olMatch) {
    const indent = olMatch[1]!.replace(/\t/g, '  ').length;
    return {
      indent,
      ordered: true,
      startNum: Number(olMatch[2]),
      content: olMatch[3]!,
    };
  }
  return null;
}

function renderListItems(items: ParsedListItem[], ctx: MarkdownParseContext): string {
  if (items.length === 0) return '';
  const baseIndent = items[0]!.indent;
  const out: string[] = [];
  let idx = 0;

  while (idx < items.length) {
    const groupOrdered = items[idx]!.ordered;
    const groupStart = items[idx]!.startNum;
    const groupItems: Array<{ item: ParsedListItem; children: ParsedListItem[] }> = [];

    while (idx < items.length && items[idx]!.indent <= baseIndent && items[idx]!.ordered === groupOrdered) {
      const current = items[idx]!;
      idx++;
      const children: ParsedListItem[] = [];
      while (idx < items.length && items[idx]!.indent > baseIndent) {
        children.push(items[idx]!);
        idx++;
      }
      groupItems.push({ item: current, children });
    }

    const isTaskList = !groupOrdered && groupItems.some((g) => g.item.checked !== undefined);
    const openTag = groupOrdered
      ? groupStart !== 1
        ? `<ol start="${groupStart}">`
        : '<ol>'
      : isTaskList
        ? '<ul class="doc-task-list">'
        : '<ul>';
    const closeTag = groupOrdered ? '</ol>' : '</ul>';

    const liHtml = groupItems.map(({ item, children }) => {
      // Join list item lines with newline first so multi-line $$...$$ display math inside list items stays intact
      const bodyJoined = item.lines.join('\n');
      const bodyHtml = parseInlineMarkdown(bodyJoined, ctx).replace(/\n/g, '<br />');
      const nestedHtml = children.length > 0 ? `\n${renderListItems(children, ctx)}` : '';
      if (item.checked !== undefined) {
        const taskIdx = ctx.taskCounter.count++;
        const checkedAttr = item.checked ? ' checked' : '';
        return `<li class="doc-task-item" data-checked="${item.checked ? 'true' : 'false'}"><input type="checkbox" class="doc-task-checkbox" data-task-index="${taskIdx}"${checkedAttr} /> <span>${bodyHtml}</span>${nestedHtml}</li>`;
      }
      return `<li>${bodyHtml}${nestedHtml}</li>`;
    });

    out.push(`${openTag}\n${liHtml.join('\n')}\n${closeTag}`);
  }

  return out.join('\n');
}

function renderBlocks(lines: string[], ctx: MarkdownParseContext): string {
  const htmlParts: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed === '') {
      i++;
      continue;
    }

    // 1. Fenced code block (``` or ~~~), with dedicated Mermaid diagram container
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const lang = fenceMatch[2]!.trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i++;
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const rawCode = codeLines.join('\n');
      const safeLang = lang.replace(/[^a-zA-Z0-9_+#.-]/g, '');
      const isAutoMermaid = !safeLang && MERMAID_HEADER_RE.test(rawCode.trimStart());
      if (safeLang.toLowerCase() === 'mermaid' || isAutoMermaid) {
        htmlParts.push(
          `<div class="doc-mermaid-block" data-mermaid="${escapeHtml(rawCode)}" data-lang="mermaid" contenteditable="false"><pre data-lang="mermaid"><code class="language-mermaid">${escapeHtml(rawCode)}</code></pre></div>`
        );
      } else {
        const preAttr = safeLang ? ` data-lang="${escapeHtml(safeLang)}"` : '';
        const codeAttr = safeLang ? ` class="language-${escapeHtml(safeLang)}"` : '';
        htmlParts.push(`<pre${preAttr}><code${codeAttr}>${escapeHtml(rawCode)}</code></pre>`);
      }
      continue;
    }

    // 1b. Block LaTeX Math: $$...$$ (single-line or multi-line) and \[...\]
    if (/^ {0,3}\$\$/.test(line)) {
      const afterOpen = line.replace(/^ {0,3}\$\$/, '');
      const singleEndIdx = afterOpen.indexOf('$$');
      if (singleEndIdx >= 0 && afterOpen.slice(singleEndIdx + 2).trim() === '') {
        const tex = afterOpen.slice(0, singleEndIdx).trim();
        htmlParts.push(
          `<div class="doc-math-block" data-math="${escapeHtml(tex)}" data-display="true" contenteditable="false">${escapeHtml(tex)}</div>`
        );
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (afterOpen.trim()) mathLines.push(afterOpen);
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const closeIdx = cur.indexOf('$$');
        if (closeIdx >= 0) {
          const beforeClose = cur.slice(0, closeIdx);
          if (beforeClose.trim()) mathLines.push(beforeClose);
          i++;
          break;
        }
        mathLines.push(cur);
        i++;
      }
      const tex = mathLines.join('\n').trim();
      htmlParts.push(
        `<div class="doc-math-block" data-math="${escapeHtml(tex)}" data-display="true" contenteditable="false">${escapeHtml(tex)}</div>`
      );
      continue;
    }
    if (/^ {0,3}\\\[\s*$/.test(line) || /^ {0,3}\\\[.+\\\]\s*$/.test(line)) {
      const singleM = /^ {0,3}\\\[([\s\S]+?)\\\]\s*$/.exec(line);
      if (singleM) {
        const tex = singleM[1]!.trim();
        htmlParts.push(
          `<div class="doc-math-block" data-math="${escapeHtml(tex)}" data-display="true" contenteditable="false">${escapeHtml(tex)}</div>`
        );
        i++;
        continue;
      }
      const mathLines: string[] = [];
      i++;
      while (i < lines.length && !/^ {0,3}\\\]\s*$/.test(lines[i]!)) {
        mathLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const tex = mathLines.join('\n').trim();
      htmlParts.push(
        `<div class="doc-math-block" data-math="${escapeHtml(tex)}" data-display="true" contenteditable="false">${escapeHtml(tex)}</div>`
      );
      continue;
    }

    // 2. [TOC] placeholder
    if (/^\[{1,2}toc\]{1,2}$/i.test(trimmed)) {
      htmlParts.push('<!--NEBULALOOM_TOC-->');
      i++;
      continue;
    }

    // 3. ATX Heading (# .. ######)
    const headingMatch = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      const rawText = headingMatch[2]!.trim();
      const rendered = parseInlineMarkdown(rawText, ctx);
      const plainText = stripHtmlToText(rendered);
      const id = slugifyHeading(plainText, ctx.usedSlugs);
      ctx.headings.push({ level, text: plainText, id });
      htmlParts.push(`<h${level} id="${escapeHtml(id)}">${rendered}</h${level}>`);
      i++;
      continue;
    }

    // 4. Horizontal Rule
    if (isHorizontalRule(line)) {
      htmlParts.push('<hr />');
      i++;
      continue;
    }

    // 5. Collapsible <details> block
    if (/^<details\b[^>]*>/i.test(trimmed)) {
      const blockLines: string[] = [line];
      let depth = 1;
      i++;
      while (i < lines.length && depth > 0) {
        const cur = lines[i]!;
        if (/<details\b/i.test(cur)) depth++;
        if (/<\/details>/i.test(cur)) depth--;
        blockLines.push(cur);
        i++;
      }
      const joined = blockLines.join('\n');
      const detMatch = /^<details\b([^>]*)>([\s\S]*?)<\/details>$/i.exec(joined.trim());
      if (detMatch) {
        const openAttr = /\bopen\b/i.test(detMatch[1]!) ? ' open' : '';
        let inner = detMatch[2]!.trim();
        let summaryHtml = '';
        const sumMatch = /^<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(inner);
        if (sumMatch) {
          summaryHtml = `<summary>${parseInlineMarkdown(sumMatch[1]!.trim(), ctx)}</summary>`;
          inner = inner.slice(sumMatch[0]!.length).trim();
        }
        const innerHtml = inner ? renderBlocks(inner.split('\n'), ctx) : '';
        htmlParts.push(`<details class="doc-details"${openAttr}>${summaryHtml}<div class="doc-details-body">${innerHtml}</div></details>`);
      } else {
        htmlParts.push(sanitizeDocHtml(joined));
      }
      continue;
    }

    // 6. Blockquote & GitHub/Lark Admonition Callouts (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}>\s?/, ''));
        i++;
      }
      const firstLine = quoteLines[0]?.trim() ?? '';
      const calloutMatch = /^\[!(NOTE|INFO|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.+))?$/i.exec(firstLine);
      if (calloutMatch) {
        const kind = calloutMatch[1]!.toLowerCase();
        const customTitle = calloutMatch[2]?.trim();
        const title = customTitle || CALLOUT_LABELS[kind] || kind.toUpperCase();
        const innerHtml = renderBlocks(quoteLines.slice(1), ctx);
        htmlParts.push(
          `<blockquote class="doc-callout doc-callout-${kind}" data-callout="${kind}"><p class="doc-callout-title">${escapeHtml(title)}</p>${innerHtml}</blockquote>`
        );
      } else {
        const innerHtml = renderBlocks(quoteLines, ctx);
        htmlParts.push(`<blockquote>${innerHtml}</blockquote>`);
      }
      continue;
    }

    // 7. GFM Pipe Table (header line + delimiter line)
    if (
      i + 1 < lines.length &&
      line.includes('|') &&
      parseTableAlignments(lines[i + 1]!) !== null
    ) {
      const alignments = parseTableAlignments(lines[i + 1]!)!;
      const headerCells = splitTableRow(line);
      const colCount = Math.max(headerCells.length, alignments.length);
      const bodyRows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (!rowLine.trim() || !rowLine.includes('|')) break;
        if (/^ {0,3}(#{1,6}\s|>|```|~~~)/.test(rowLine)) break;
        bodyRows.push(splitTableRow(rowLine));
        i++;
      }

      const alignStyle = (c: number) => {
        const a = alignments[c];
        return a ? ` style="text-align:${a}"` : '';
      };

      const theadCells = Array.from({ length: colCount }, (_, c) =>
        `<th${alignStyle(c)}>${parseInlineMarkdown(headerCells[c] ?? '', ctx)}</th>`
      ).join('');
      const tbodyHtml = bodyRows
        .map((r) => {
          const tds = Array.from({ length: colCount }, (_, c) =>
            `<td${alignStyle(c)}>${parseInlineMarkdown(r[c] ?? '', ctx)}</td>`
          ).join('');
          return `<tr>${tds}</tr>`;
        })
        .join('\n');

      htmlParts.push(
        `<div class="doc-table-wrap"><table><thead><tr>${theadCells}</tr></thead>${tbodyHtml ? `<tbody>\n${tbodyHtml}\n</tbody>` : ''}</table></div>`
      );
      continue;
    }

    // 8. Lists (unordered, ordered, task lists, nested)
    if (matchListLine(line)) {
      const items: ParsedListItem[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const matched = matchListLine(cur);
        if (matched) {
          items.push({
            indent: matched.indent,
            ordered: matched.ordered,
            startNum: matched.startNum,
            checked: matched.checked,
            lines: [matched.content],
          });
          i++;
          continue;
        }
        // Blank line may separate loose list items OR indented continuation paragraphs/math inside the current item
        if (cur.trim() === '') {
          let lookahead = i + 1;
          while (lookahead < lines.length && lines[lookahead]!.trim() === '') lookahead++;
          const nextLine = lines[lookahead];
          if (nextLine && matchListLine(nextLine)) {
            i = lookahead;
            continue;
          }
          if (nextLine && /^[ \t]{2,}\S/.test(nextLine) && items.length > 0 && !isHorizontalRule(nextLine)) {
            items[items.length - 1]!.lines.push('');
            i = lookahead;
            continue;
          }
          break;
        }
        // Indented continuation line belonging to the previous list item
        if (/^[ \t]{2,}\S/.test(cur) && items.length > 0 && !isHorizontalRule(cur)) {
          items[items.length - 1]!.lines.push(cur.trim());
          i++;
          continue;
        }
        break;
      }
      htmlParts.push(renderListItems(items, ctx));
      continue;
    }

    // 9. Indented Code Block (4 spaces or leading tab)
    if (/^(?: {4}|\t)\S/.test(line)) {
      const codeLines: string[] = [];
      while (i < lines.length && (/^(?: {4}|\t)/.test(lines[i]!) || lines[i]!.trim() === '')) {
        codeLines.push(lines[i]!.replace(/^(?: {4}|\t)/, ''));
        i++;
      }
      while (codeLines.length > 0 && codeLines[codeLines.length - 1]!.trim() === '') {
        codeLines.pop();
      }
      htmlParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // 10. Raw safe HTML block (<table>, <div>, <hr>, etc.)
    if (/^<(?:table|div|section|article|figure|figcaption|hr)\b/i.test(trimmed)) {
      const tagMatch = /^<([a-zA-Z0-9]+)/.exec(trimmed);
      const tagName = tagMatch?.[1]?.toLowerCase() ?? '';
      if (tagName === 'hr' || trimmed.endsWith(`</${tagName}>`)) {
        htmlParts.push(sanitizeDocHtml(line));
        i++;
        continue;
      }
      const rawBlock: string[] = [line];
      i++;
      const closeTagRe = new RegExp(`<\\/${tagName}>`, 'i');
      while (i < lines.length && !closeTagRe.test(lines[i]!)) {
        rawBlock.push(lines[i]!);
        i++;
      }
      if (i < lines.length) {
        rawBlock.push(lines[i]!);
        i++;
      }
      htmlParts.push(sanitizeDocHtml(rawBlock.join('\n')));
      continue;
    }

    // 11. Setext Heading (line followed by === or ---)
    if (i + 1 < lines.length && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1]!) && !trimmed.startsWith('-')) {
      const level: 1 | 2 = lines[i + 1]!.trim().startsWith('=') ? 1 : 2;
      const rendered = parseInlineMarkdown(trimmed, ctx);
      const plainText = stripHtmlToText(rendered);
      const id = slugifyHeading(plainText, ctx.usedSlugs);
      ctx.headings.push({ level, text: plainText, id });
      htmlParts.push(`<h${level} id="${escapeHtml(id)}">${rendered}</h${level}>`);
      i += 2;
      continue;
    }

    // 12. Paragraph (merge contiguous plain lines until blank line or block start)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        nextTrim === '' ||
        /^ {0,3}(`{3,}|~{3,})/.test(next) ||
        /^ {0,3}\$\$/.test(next) ||
        /^ {0,3}\\\[\s*$/.test(next) ||
        /^ {0,3}#{1,6}[ \t]+/.test(next) ||
        /^ {0,3}>/.test(next) ||
        isHorizontalRule(next) ||
        /^\[{1,2}toc\]{1,2}$/i.test(nextTrim) ||
        /^<(?:details|table|div|section|hr)\b/i.test(nextTrim) ||
        matchListLine(next) !== null ||
        (i + 1 < lines.length && next.includes('|') && parseTableAlignments(lines[i + 1]!) !== null)
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }

    // Join paragraph lines before inline parsing so multi-line $...$ / $$...$$ spans inside a paragraph stay intact
    const joinedPara = paraLines.map((ln) => ln.replace(/(?:\\| {2,})$/, '')).join('\n');
    const renderedPara = parseInlineMarkdown(joinedPara, ctx).replace(/\n/g, '<br />');
    htmlParts.push(`<p>${renderedPara}</p>`);
  }

  return htmlParts.join('\n');
}

function buildTocHtml(headings: DocHeading[]): string {
  if (headings.length === 0) return '';
  const minLevel = Math.min(...headings.map((h) => h.level));
  const items = headings
    .map((h) => {
      const depth = Math.max(0, h.level - minLevel);
      return `<li class="doc-toc-item" data-depth="${depth}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`;
    })
    .join('\n');
  return `<nav class="doc-toc" data-toc="true"><div class="doc-toc-title">Table of Contents</div><ul>\n${items}\n</ul></nav>`;
}

export function markdownToHtml(md: string): string {
  if (!md) return '';
  const normalized = md.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  const ctx: MarkdownParseContext = {
    refLinks: new Map(),
    footnotes: new Map(),
    usedFootnotes: [],
    headings: [],
    usedSlugs: new Map(),
    taskCounter: { count: 0 },
  };

  // Pre-pass: extract reference link definitions `[id]: url "title"` and footnotes `[^id]: body` outside fences
  const bodyLines: string[] = [];
  let inFence = false;
  let fenceCloseRe: RegExp | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (!inFence) {
      const fm = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fm) {
        inFence = true;
        fenceCloseRe = new RegExp(`^ {0,3}${fm[1]![0]}{${fm[1]!.length},}\\s*$`);
        bodyLines.push(line);
        continue;
      }
      // Footnote definition: [^id]: text
      const fnMatch = /^ {0,3}\[\^([a-zA-Z0-9_-]+)\]:[ \t]*(.*)$/.exec(line);
      if (fnMatch) {
        const fnId = fnMatch[1]!;
        const fnParts = [fnMatch[2]!.trim()];
        while (i + 1 < rawLines.length && /^(?: {2,}|\t)\S/.test(rawLines[i + 1]!)) {
          i++;
          fnParts.push(rawLines[i]!.trim());
        }
        ctx.footnotes.set(fnId, fnParts.join(' ').trim());
        continue;
      }
      // Reference link definition: [label]: url "title"
      const refMatch = /^ {0,3}\[([^\]]+)\]:[ \t]*(.+)$/.exec(line);
      if (refMatch && !refMatch[1]!.startsWith('^')) {
        const key = refMatch[1]!.trim().toLowerCase();
        const parsed = parseMarkdownDestAndTitle(refMatch[2]!);
        if (parsed.url) {
          ctx.refLinks.set(key, parsed);
          continue;
        }
      }
    } else if (fenceCloseRe && fenceCloseRe.test(line)) {
      inFence = false;
      fenceCloseRe = null;
    }
    bodyLines.push(line);
  }

  let html = renderBlocks(bodyLines, ctx);

  // Replace [TOC] placeholders with generated TOC
  if (html.includes('<!--NEBULALOOM_TOC-->')) {
    const tocHtml = buildTocHtml(ctx.headings);
    html = html.replace(/<!--NEBULALOOM_TOC-->/g, tocHtml);
  }

  // Append referenced footnotes section
  if (ctx.usedFootnotes.length > 0) {
    const fnItems = ctx.usedFootnotes
      .map((fnId) => {
        const rawDef = ctx.footnotes.get(fnId) ?? '';
        const safeId = encodeURIComponent(fnId);
        return `<li id="fn-${safeId}" data-footnote-id="${escapeHtml(fnId)}">${parseInlineMarkdown(rawDef, ctx)} <a href="#fnref-${safeId}" class="doc-footnote-backref">↩</a></li>`;
      })
      .join('\n');
    html += `\n<section class="doc-footnotes" data-footnotes="true"><hr /><ol>\n${fnItems}\n</ol></section>`;
  }

  return sanitizeDocHtml(html);
}

export function extractDocHeadingsFromMarkdown(md: string): DocHeading[] {
  const ctx: MarkdownParseContext = {
    refLinks: new Map(),
    footnotes: new Map(),
    usedFootnotes: [],
    headings: [],
    usedSlugs: new Map(),
    taskCounter: { count: 0 },
  };
  renderBlocks(md.replace(/\r\n?/g, '\n').split('\n'), ctx);
  return ctx.headings;
}

export function extractDocHeadingsFromHtml(html: string): DocHeading[] {
  const nodes = parseHtmlNodes(html);
  const headings: DocHeading[] = [];
  const used = new Map<string, number>();
  const walk = (list: HtmlNode[]) => {
    for (const node of list) {
      if (node.type === 'element' && node.tag && /^h[1-6]$/.test(node.tag)) {
        const level = Number(node.tag[1]) as 1 | 2 | 3 | 4 | 5 | 6;
        const text = extractNodeText(node).trim();
        if (text) {
          const id = node.attrs?.id || slugifyHeading(text, used);
          headings.push({ level, text, id });
        }
      } else if (node.children?.length) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return headings;
}

// ==================== Lossless HTML -> GFM Markdown ====================

function formatInlineCodeMd(code: string): string {
  const ticks = code.includes('`') ? '``' : '`';
  const padded = code.startsWith('`') || code.endsWith('`') ? ` ${code} ` : code;
  return `${ticks}${padded}${ticks}`;
}

function serializeInlineNodes(nodes: HtmlNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      parts.push(node.text ?? '');
      continue;
    }
    const tag = node.tag ?? '';
    const attrs = node.attrs ?? {};
    const children = node.children ?? [];

    if (tag === 'span' && attrs['data-math'] !== undefined) {
      const tex = attrs['data-math'].trim();
      if (tex) {
        if (attrs['data-display'] === 'true' || attrs.class?.includes('doc-math-block')) {
          parts.push(`\n$$${tex}$$\n`);
        } else {
          parts.push(`$${tex}$`);
        }
      }
      continue;
    }

    if (tag === 'br') {
      parts.push('\n');
    } else if (tag === 'strong' || tag === 'b') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`**${inner}**`);
    } else if (tag === 'em' || tag === 'i') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`*${inner}*`);
    } else if (tag === 'del' || tag === 's' || tag === 'strike') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`~~${inner}~~`);
    } else if (tag === 'mark') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`==${inner}==`);
    } else if (tag === 'u') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`<u>${inner}</u>`);
    } else if (tag === 'sup') {
      // Preserve footnote refs cleanly as [^id]
      const aChild = children.find((c) => c.type === 'element' && c.tag === 'a');
      if (attrs.class?.includes('doc-footnote-ref') && aChild?.attrs?.href?.startsWith('#fn-')) {
        const fnId = decodeURIComponent(aChild.attrs.href.slice(4));
        parts.push(`[^${fnId}]`);
      } else {
        const inner = serializeInlineNodes(children).trim();
        if (inner) parts.push(`^${inner}^`);
      }
    } else if (tag === 'sub') {
      const inner = serializeInlineNodes(children).trim();
      if (inner) parts.push(`~${inner}~`);
    } else if (tag === 'kbd') {
      const inner = extractNodeText(node).trim();
      if (inner) parts.push(`<kbd>${inner}</kbd>`);
    } else if (tag === 'code') {
      const inner = extractNodeText(node);
      if (inner) parts.push(formatInlineCodeMd(inner));
    } else if (tag === 'a') {
      if (attrs.class?.includes('doc-footnote-backref')) continue;
      const href = attrs.href?.trim() ?? '';
      const label = serializeInlineNodes(children).trim() || href;
      const title = attrs.title ? ` "${attrs.title.replace(/"/g, '\\"')}"` : '';
      if (href) {
        parts.push(`[${label}](${href}${title})`);
      } else {
        parts.push(label);
      }
    } else if (tag === 'img') {
      const src = attrs.src?.trim() ?? '';
      const alt = (attrs.alt ?? '').replace(/\]/g, '\\]');
      const title = attrs.title ? ` "${attrs.title.replace(/"/g, '\\"')}"` : '';
      if (src) {
        parts.push(`![${alt}](${src}${title})`);
      }
    } else if (tag === 'input' && attrs.type === 'checkbox') {
      // Handled at <li> level
      continue;
    } else {
      parts.push(serializeInlineNodes(children));
    }
  }
  return parts.join('');
}

function serializeTableNode(tableNode: HtmlNode): string {
  const rows: Array<{ cells: string[]; aligns: Array<'left' | 'center' | 'right' | null>; isHeader: boolean }> = [];

  const collectRows = (node: HtmlNode, inHead: boolean) => {
    for (const child of node.children ?? []) {
      if (child.type !== 'element') continue;
      if (child.tag === 'thead') collectRows(child, true);
      else if (child.tag === 'tbody' || child.tag === 'tfoot') collectRows(child, false);
      else if (child.tag === 'tr') {
        const cells: string[] = [];
        const aligns: Array<'left' | 'center' | 'right' | null> = [];
        let hasTh = false;
        for (const cell of child.children ?? []) {
          if (cell.type === 'element' && (cell.tag === 'th' || cell.tag === 'td')) {
            if (cell.tag === 'th') hasTh = true;
            const rawText = serializeInlineNodes(cell.children ?? [])
              .trim()
              .replace(/\n+/g, '<br>')
              .replace(/\|/g, '\\|');
            cells.push(rawText);
            const st = cell.attrs?.style ?? '';
            const alignAttr = cell.attrs?.align?.toLowerCase() ?? '';
            if (/text-align\s*:\s*center/i.test(st) || alignAttr === 'center') aligns.push('center');
            else if (/text-align\s*:\s*right/i.test(st) || alignAttr === 'right') aligns.push('right');
            else if (/text-align\s*:\s*left/i.test(st) || alignAttr === 'left') aligns.push('left');
            else aligns.push(null);
          }
        }
        if (cells.length > 0) {
          rows.push({ cells, aligns, isHeader: inHead || hasTh });
        }
      }
    }
  };

  collectRows(tableNode, false);
  if (rows.length === 0) return '';

  const colCount = Math.max(...rows.map((r) => r.cells.length));
  const header = rows[0]!;
  const body = rows.slice(1);

  const padRow = (cells: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => cells[i] ?? '').join(' | ')} |`;

  const sepRow = `| ${Array.from({ length: colCount }, (_, i) => {
    const a = header.aligns[i];
    if (a === 'center') return ':---:';
    if (a === 'right') return '---:';
    if (a === 'left') return ':---';
    return '---';
  }).join(' | ')} |`;

  return [padRow(header.cells), sepRow, ...body.map((r) => padRow(r.cells))].join('\n');
}

function serializeListNode(listNode: HtmlNode, depth: number): string {
  const isOrdered = listNode.tag === 'ol';
  const startNum = Number(listNode.attrs?.start ?? '1') || 1;
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  let counter = startNum;

  for (const child of listNode.children ?? []) {
    if (child.type !== 'element' || child.tag !== 'li') continue;
    const liAttrs = child.attrs ?? {};
    const liChildren = child.children ?? [];

    // Detect task checkbox
    const checkbox = liChildren.find(
      (c) => c.type === 'element' && c.tag === 'input' && c.attrs?.type === 'checkbox'
    );
    let taskPrefix = '';
    if (liAttrs['data-checked'] === 'true' || (checkbox && 'checked' in (checkbox.attrs ?? {}))) {
      taskPrefix = '[x] ';
    } else if (liAttrs['data-checked'] === 'false' || checkbox) {
      taskPrefix = '[ ] ';
    }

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

    const text = serializeInlineNodes(inlineNodes).trim().replace(/\n+/g, `\n${indent}  `);
    const bullet = isOrdered ? `${counter++}. ` : `- ${taskPrefix}`;
    lines.push(`${indent}${bullet}${text}`);

    for (const sub of nestedLists) {
      const subMd = serializeListNode(sub, depth + 1);
      if (subMd) lines.push(subMd);
    }
  }

  return lines.join('\n');
}

function serializeBlockNodes(nodes: HtmlNode[]): string {
  const blocks: string[] = [];

  for (const node of nodes) {
    if (node.type === 'text') {
      const t = (node.text ?? '').trim();
      if (t) blocks.push(t);
      continue;
    }

    const tag = node.tag ?? '';
    const attrs = node.attrs ?? {};
    const children = node.children ?? [];

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = serializeInlineNodes(children).trim();
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
      continue;
    }

    if (tag === 'hr') {
      blocks.push('---');
      continue;
    }

    if (tag === 'nav' && (attrs['data-toc'] === 'true' || attrs.class?.includes('doc-toc'))) {
      blocks.push('[TOC]');
      continue;
    }

    if (tag === 'section' && (attrs['data-footnotes'] === 'true' || attrs.class?.includes('doc-footnotes'))) {
      const ol = children.find((c) => c.type === 'element' && c.tag === 'ol');
      if (ol) {
        const fnLines: string[] = [];
        for (const li of ol.children ?? []) {
          if (li.type !== 'element' || li.tag !== 'li') continue;
          const fnId = li.attrs?.['data-footnote-id'] || (li.attrs?.id?.replace(/^fn-/, '') ?? '1');
          const text = serializeInlineNodes(li.children ?? []).trim();
          if (text) fnLines.push(`[^${fnId}]: ${text}`);
        }
        if (fnLines.length > 0) blocks.push(fnLines.join('\n'));
      }
      continue;
    }

    if (tag === 'pre') {
      const codeChild = children.find((c) => c.type === 'element' && c.tag === 'code');
      const rawCode = codeChild ? extractNodeText(codeChild) : extractNodeText(node);
      const classLang = /language-([a-zA-Z0-9_+#.-]+)/.exec(codeChild?.attrs?.class ?? '')?.[1] ?? '';
      const lang = attrs['data-lang'] || classLang;
      const fence = rawCode.includes('```') ? '````' : '```';
      blocks.push(`${fence}${lang}\n${rawCode.replace(/\n$/, '')}\n${fence}`);
      continue;
    }

    if (tag === 'blockquote') {
      const callout = attrs['data-callout']?.toUpperCase();
      if (callout) {
        const bodyChildren = children.filter(
          (c) => !(c.type === 'element' && c.attrs?.class?.includes('doc-callout-title'))
        );
        const titleNode = children.find(
          (c) => c.type === 'element' && c.attrs?.class?.includes('doc-callout-title')
        );
        const customTitle = titleNode ? extractNodeText(titleNode).trim() : '';
        const header = customTitle && customTitle.toUpperCase() !== callout ? `[!${callout}] ${customTitle}` : `[!${callout}]`;
        const innerMd = serializeBlockNodes(bodyChildren);
        const prefixed = innerMd
          .split('\n')
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n');
        blocks.push(`> ${header}\n${prefixed}`);
      } else {
        const innerMd = serializeBlockNodes(children);
        if (innerMd) {
          blocks.push(
            innerMd
              .split('\n')
              .map((l) => (l ? `> ${l}` : '>'))
              .join('\n')
          );
        }
      }
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      const listMd = serializeListNode(node, 0);
      if (listMd) blocks.push(listMd);
      continue;
    }

    if (tag === 'table') {
      const tableMd = serializeTableNode(node);
      if (tableMd) blocks.push(tableMd);
      continue;
    }

    if (tag === 'details') {
      const sum = children.find((c) => c.type === 'element' && c.tag === 'summary');
      const rest = children.filter((c) => c !== sum);
      const sumText = sum ? serializeInlineNodes(sum.children ?? []).trim() : 'Details';
      const restMd = serializeBlockNodes(rest);
      blocks.push(`<details>\n<summary>${sumText}</summary>\n\n${restMd}\n\n</details>`);
      continue;
    }

    if (tag === 'div' && attrs['data-math'] !== undefined) {
      const tex = attrs['data-math'].trim();
      if (tex) blocks.push(tex.includes('\n') ? `$$\n${tex}\n$$` : `$$${tex}$$`);
      continue;
    }

    if (tag === 'div' && (attrs['data-mermaid'] !== undefined || attrs.class?.includes('doc-mermaid-block'))) {
      const src = (attrs['data-mermaid'] ?? extractNodeText(node)).replace(/\n$/, '');
      if (src.trim()) blocks.push(`\`\`\`mermaid\n${src}\n\`\`\``);
      continue;
    }

    if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'figure') {
      // Unwrap wrapper divs (like doc-table-wrap or contentEditable divs)
      const hasBlockChildren = children.some(
        (c) =>
          c.type === 'element' &&
          ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'pre', 'blockquote', 'hr', 'details', 'nav', 'section'].includes(c.tag ?? '')
      );
      if (hasBlockChildren) {
        const inner = serializeBlockNodes(children);
        if (inner) blocks.push(inner);
      } else {
        const inline = serializeInlineNodes(children).trim();
        if (inline) blocks.push(inline);
      }
      continue;
    }

    if (tag === 'p') {
      const text = serializeInlineNodes(children).trim();
      if (text) blocks.push(text);
      continue;
    }

    // Fallback inline element at root
    const inline = serializeInlineNodes([node]).trim();
    if (inline) blocks.push(inline);
  }

  return blocks.join('\n\n');
}

export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  const nodes = parseHtmlNodes(html);
  return serializeBlockNodes(nodes)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MERMAID_HEADER_RE =
  /^\s*(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|gantt|pie|mindmap|timeline|journey|gitGraph|quadrantChart|xychart-beta)\b/m;

/**
 * Detects whether a document's stored `contentHtml` was generated by the legacy
 * minimal parser and is missing modern GFM / LaTeX Math / Mermaid rendering.
 * Used on read so existing imported Markdown docs upgrade automatically without re-importing.
 */
export function needsMarkdownReRender(
  contentMd: string | null | undefined,
  contentHtml: string | null | undefined
): boolean {
  const md = (contentMd ?? '').trim();
  if (!md) return false;
  const html = (contentHtml ?? '').trim();
  if (!html) return true;

  // Unrendered H4-H6 headings left literally inside <p>#### ...
  if (/<p>\s*#{4,6}\s+/.test(html)) return true;
  // Unrendered ordered list items left as <p>1. ...
  if (/^\s*\d+\.\s+/m.test(md) && /<p>\s*1\.\s+/.test(html) && !/<ol[\s>]/.test(html)) return true;
  // Unrendered GFM tables
  if (/\n\|?[^|\n]+\|[^|\n]+\n\|?[\s:|-]+\|/m.test(md) && !/<table[\s>]/.test(html)) return true;
  // Unrendered GFM task lists
  if (/^\s*[-*+]\s+\[[ xX]\]\s+/m.test(md) && !/doc-task-checkbox/.test(html)) return true;
  // Unrendered GitHub/Lark callouts
  if (/^\s*>\s*\[!(?:NOTE|INFO|TIP|IMPORTANT|WARNING|CAUTION)\]/im.test(md) && !/data-callout=/.test(html)) {
    return true;
  }
  // Unrendered Mermaid diagrams (fenced ```mermaid or raw mermaid code block)
  if (
    (/```mermaid\b/i.test(md) || MERMAID_HEADER_RE.test(md)) &&
    !/data-mermaid=|data-lang="mermaid"/i.test(html)
  ) {
    return true;
  }
  // Unrendered LaTeX math ($$...$$ or inline $...$ with TeX commands like \text, \mathbb, \mathcal, \frac, \sum, _, ^)
  if (
    (/\$\$[\s\S]+?\$\$/.test(md) || /\$[^$\n]*\\(?:text|mathbb|mathcal|frac|sum|sqrt|alpha|beta|gamma|delta|theta|kappa|eta|lambda|sigma|omega|Delta|Theta|left|right|top|perp|to|in|cdot|times|dots|varepsilon|big)[^$\n]*\$/.test(md)) &&
    !/data-math=/i.test(html)
  ) {
    return true;
  }
  return false;
}

/**
 * Toggle the N-th GFM task list checkbox (`- [ ]` / `- [x]`) in raw Markdown source (skipping fenced code blocks).
 */
export function toggleMarkdownTaskCheckbox(md: string, taskIndex: number, checked: boolean): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  let inFence = false;
  let fenceCloseRe: RegExp | null = null;
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!inFence) {
      const fm = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fm) {
        inFence = true;
        fenceCloseRe = new RegExp(`^ {0,3}${fm[1]![0]}{${fm[1]!.length},}\\s*$`);
        continue;
      }
      const taskRe = /^([ \t]*[-*+][ \t]+\[)([ xX])(\][ \t]+[\s\S]*)$/;
      const m = taskRe.exec(line);
      if (m) {
        if (seen === taskIndex) {
          lines[i] = `${m[1]}${checked ? 'x' : ' '}${m[3]}`;
          return lines.join('\n');
        }
        seen++;
      }
    } else if (fenceCloseRe && fenceCloseRe.test(line)) {
      inFence = false;
      fenceCloseRe = null;
    }
  }
  return md;
}
