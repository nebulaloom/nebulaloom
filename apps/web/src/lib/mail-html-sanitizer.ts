export type SafeHtmlTag =
  | 'p'
  | 'div'
  | 'span'
  | 'br'
  | 'hr'
  | 'a'
  | 'b'
  | 'strong'
  | 'i'
  | 'em'
  | 'u'
  | 's'
  | 'del'
  | 'ins'
  | 'small'
  | 'sub'
  | 'sup'
  | 'ul'
  | 'ol'
  | 'li'
  | 'dl'
  | 'dt'
  | 'dd'
  | 'blockquote'
  | 'pre'
  | 'code'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'table'
  | 'thead'
  | 'tbody'
  | 'tfoot'
  | 'tr'
  | 'th'
  | 'td'
  | 'img';

export type SafeHtmlNode =
  | { type: 'text'; text: string }
  | { type: 'blocked_image'; alt: string }
  | {
      type: 'element';
      tag: SafeHtmlTag;
      attrs: Record<string, string | number>;
      children: SafeHtmlNode[];
    };

export interface SanitizeMailHtmlResult {
  nodes: SafeHtmlNode[];
  blockedImagesCount: number;
}

const ALLOWED_TAGS = new Set<string>([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'ins',
  'small',
  'sub',
  'sup',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'blockquote',
  'pre',
  'code',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'img',
]);

const DROP_SUBTREE_TAGS = new Set<string>([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'option',
  'svg',
  'math',
  'template',
  'noscript',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'map',
  'area',
]);

const VOID_TAGS = new Set<string>(['br', 'hr', 'img']);

export function sanitizeSafeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (/^https?:\/\//i.test(cleaned) || /^mailto:/i.test(cleaned)) {
    return raw.trim();
  }
  return null;
}

export function sanitizeSafeImageSrc(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (/^https?:\/\//i.test(cleaned)) {
    return raw.trim();
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (_m, ent: string) => {
    const low = ent.toLowerCase();
    if (low === 'amp') return '&';
    if (low === 'lt') return '<';
    if (low === 'gt') return '>';
    if (low === 'quot') return '"';
    if (low === 'apos') return "'";
    if (low === 'nbsp') return ' ';
    if (low.startsWith('#x')) {
      const code = Number.parseInt(low.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (low.startsWith('#')) {
      const code = Number.parseInt(low.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return '';
  });
}

function parseRawAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const key = m[1]!.toLowerCase();
    const val = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

function buildSafeElementAttrs(
  tag: SafeHtmlTag,
  getAttr: (name: string) => string | null,
  allowRemoteImages: boolean,
  counter: { blockedImagesCount: number }
): { kind: 'element'; attrs: Record<string, string | number> } | { kind: 'blocked_image'; alt: string } | { kind: 'drop' } {
  if (tag === 'img') {
    const safeSrc = sanitizeSafeImageSrc(getAttr('src'));
    if (!safeSrc) return { kind: 'drop' };
    const alt = (getAttr('alt') ?? '').slice(0, 140);
    if (!allowRemoteImages) {
      counter.blockedImagesCount += 1;
      return { kind: 'blocked_image', alt };
    }
    return {
      kind: 'element',
      attrs: {
        src: safeSrc,
        alt,
        loading: 'lazy',
        referrerPolicy: 'no-referrer',
      },
    };
  }

  const attrs: Record<string, string | number> = {};
  if (tag === 'a') {
    const safeHref = sanitizeSafeHref(getAttr('href'));
    if (safeHref) {
      attrs.href = safeHref;
      attrs.target = '_blank';
      attrs.rel = 'noopener noreferrer nofollow';
    }
  } else if (tag === 'td' || tag === 'th') {
    const colSpan = Number.parseInt(getAttr('colspan') ?? '', 10);
    const rowSpan = Number.parseInt(getAttr('rowspan') ?? '', 10);
    if (Number.isFinite(colSpan) && colSpan >= 1 && colSpan <= 20) attrs.colSpan = colSpan;
    if (Number.isFinite(rowSpan) && rowSpan >= 1 && rowSpan <= 20) attrs.rowSpan = rowSpan;
  }
  return { kind: 'element', attrs };
}

function sanitizeViaDomParser(rawHtml: string, allowRemoteImages: boolean): SanitizeMailHtmlResult {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  const counter = { blockedImagesCount: 0 };

  const walk = (node: Node, depth: number): SafeHtmlNode[] => {
    if (depth > 32) return [];
    if (node.nodeType === 3) {
      const text = node.textContent ?? '';
      return text ? [{ type: 'text', text }] : [];
    }
    if (node.nodeType !== 1) return [];
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tag)) return [];

    if (!ALLOWED_TAGS.has(tag)) {
      const unwrapped: SafeHtmlNode[] = [];
      for (const child of Array.from(el.childNodes)) {
        unwrapped.push(...walk(child, depth + 1));
      }
      return unwrapped;
    }

    const safeTag = tag as SafeHtmlTag;
    const attrCheck = buildSafeElementAttrs(
      safeTag,
      (name) => el.getAttribute(name),
      allowRemoteImages,
      counter
    );
    if (attrCheck.kind === 'drop') return [];
    if (attrCheck.kind === 'blocked_image') {
      return [{ type: 'blocked_image', alt: attrCheck.alt }];
    }

    const children: SafeHtmlNode[] = VOID_TAGS.has(safeTag)
      ? []
      : Array.from(el.childNodes).flatMap((child) => walk(child, depth + 1));
    return [{ type: 'element', tag: safeTag, attrs: attrCheck.attrs, children }];
  };

  const nodes = Array.from(doc.body.childNodes).flatMap((child) => walk(child, 0));
  return { nodes, blockedImagesCount: counter.blockedImagesCount };
}

function sanitizeViaPureTokenizer(rawHtml: string, allowRemoteImages: boolean): SanitizeMailHtmlResult {
  const counter = { blockedImagesCount: 0 };
  const cleaned = rawHtml.replace(/<!--[\s\S]*?-->/g, '');
  const root: SafeHtmlNode[] = [];
  const stack: Array<{ tag: string; children: SafeHtmlNode[]; dropped: boolean }> = [
    { tag: '__root__', children: root, dropped: false },
  ];

  const tokenRe = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    const top = stack[stack.length - 1]!;
    if (m[3] !== undefined) {
      if (!top.dropped) {
        const text = decodeHtmlEntities(m[3]);
        if (text) top.children.push({ type: 'text', text });
      }
      continue;
    }

    const rawToken = m[0];
    const tag = m[1]!.toLowerCase();
    const rawAttrs = m[2] ?? '';
    const isClose = rawToken.startsWith('</');
    const isSelfClosing = rawToken.endsWith('/>') || VOID_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (top.dropped || DROP_SUBTREE_TAGS.has(tag)) {
      if (!isSelfClosing) {
        stack.push({ tag, children: [], dropped: true });
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown elements cleanly without preserving attributes
      continue;
    }

    const safeTag = tag as SafeHtmlTag;
    const parsedAttrs = parseRawAttrs(rawAttrs);
    const attrCheck = buildSafeElementAttrs(
      safeTag,
      (name) => (name in parsedAttrs ? parsedAttrs[name]! : null),
      allowRemoteImages,
      counter
    );
    if (attrCheck.kind === 'drop') continue;
    if (attrCheck.kind === 'blocked_image') {
      top.children.push({ type: 'blocked_image', alt: attrCheck.alt });
      continue;
    }

    const elNode: SafeHtmlNode = {
      type: 'element',
      tag: safeTag,
      attrs: attrCheck.attrs,
      children: [],
    };
    top.children.push(elNode);
    if (!isSelfClosing && stack.length < 32) {
      stack.push({ tag: safeTag, children: elNode.children, dropped: false });
    }
  }

  return { nodes: root, blockedImagesCount: counter.blockedImagesCount };
}

export function sanitizeMailHtml(
  rawHtml: string,
  options?: { allowRemoteImages?: boolean }
): SanitizeMailHtmlResult {
  const allowRemoteImages = Boolean(options?.allowRemoteImages);
  if (!rawHtml || !rawHtml.trim()) {
    return { nodes: [], blockedImagesCount: 0 };
  }
  if (typeof DOMParser !== 'undefined') {
    return sanitizeViaDomParser(rawHtml, allowRemoteImages);
  }
  return sanitizeViaPureTokenizer(rawHtml, allowRemoteImages);
}
