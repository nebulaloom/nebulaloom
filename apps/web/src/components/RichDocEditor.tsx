import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  Bold,
  CheckSquare,
  Code,
  Code2,
  Columns2,
  Eye,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table,
  Underline,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import {
  escapeHtml,
  extractDocHeadingsFromHtml,
  extractDocHeadingsFromMarkdown,
  htmlToMarkdown,
  markdownToHtml,
  sanitizeDocHtml,
  sanitizeUrl,
  toggleMarkdownTaskCheckbox,
} from '../lib/doc-markdown';
import { enhanceDocRichElements, stripTransientRichWidgets } from '../lib/doc-rich-enhancer';
import { resolveMediaUrl } from '../lib/server-connection';

export type DocEditMode = 'rich' | 'split' | 'markdown';

interface RichDocEditorProps {
  docId: string;
  html: string;
  markdown: string;
  remoteVersionTick?: number;
  readOnly?: boolean;
  paperFooter?: ReactNode;
  onChange: (next: { html?: string; markdown?: string; source?: 'html' | 'markdown' }) => void;
  onSave?: () => void;
  onUploadImage?: (file: File) => Promise<string>;
}

const CODE_LANGUAGES = [
  'mermaid',
  'ts',
  'js',
  'python',
  'bash',
  'json',
  'sql',
  'go',
  'rust',
  'yaml',
  'html',
  'css',
  'text',
];

const CALLOUT_KINDS: Array<{ key: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION'; zh: string; en: string; color: string }> = [
  { key: 'NOTE', zh: '说明 NOTE', en: 'NOTE', color: 'text-sky-300 border-sky-500/40 bg-sky-500/10' },
  { key: 'TIP', zh: '技巧 TIP', en: 'TIP', color: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10' },
  { key: 'IMPORTANT', zh: '重要 IMPORTANT', en: 'IMPORTANT', color: 'text-violet-300 border-violet-500/40 bg-violet-500/10' },
  { key: 'WARNING', zh: '注意 WARNING', en: 'WARNING', color: 'text-amber-300 border-amber-500/40 bg-amber-500/10' },
  { key: 'CAUTION', zh: '警告 CAUTION', en: 'CAUTION', color: 'text-rose-300 border-rose-500/40 bg-rose-500/10' },
];

function hydrateMediaUrlsInHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml.replace(
    /(<img\b[^>]*\bsrc\s*=\s*")(\/api\/storage\/files\/[^"]+)(")/gi,
    (_, prefix: string, path: string, suffix: string) => `${prefix}${escapeHtml(resolveMediaUrl(path))}${suffix}`
  );
}

function dehydrateMediaUrlsInHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml.replace(
    /(<img\b[^>]*\bsrc\s*=\s*")([^"]*\/api\/storage\/files\/[^"?#]+)([^"]*")/gi,
    (_, prefix: string, fullPath: string) => {
      const idx = fullPath.indexOf('/api/storage/files/');
      const rel = idx >= 0 ? fullPath.slice(idx) : fullPath;
      return `${prefix}${rel}"`;
    }
  );
}

export function RichDocEditor({
  docId,
  html,
  markdown,
  remoteVersionTick = 0,
  readOnly = false,
  paperFooter,
  onChange,
  onSave,
  onUploadImage,
}: RichDocEditorProps) {
  const { l } = useI18n();
  const { effectiveTheme } = useTheme();
  const docTheme: 'dark' | 'light' = effectiveTheme === 'light' || effectiveTheme === 'warm' ? 'light' : 'dark';
  const [mode, setMode] = useState<DocEditMode>('rich');
  const [showOutline, setShowOutline] = useState(false);
  const [activePopover, setActivePopover] = useState<'none' | 'link' | 'image' | 'callout' | 'code'>('none');
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkText, setLinkText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageAlt, setImageAlt] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const editorRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const lastAppliedKeyRef = useRef<string>('');

  // Authoritative rendered HTML for preview / rich display
  const effectiveHtml = useMemo(() => {
    const base = html?.trim() ? sanitizeDocHtml(html) : markdownToHtml(markdown || '');
    return hydrateMediaUrlsInHtml(base);
  }, [html, markdown]);

  const effectiveMarkdown = useMemo(() => {
    if (markdown !== undefined && markdown !== '') return markdown;
    if (html?.trim()) return htmlToMarkdown(html);
    return '';
  }, [markdown, html]);

  const headings = useMemo(() => {
    if (mode === 'rich') {
      const fromHtml = extractDocHeadingsFromHtml(html || '');
      return fromHtml.length > 0 ? fromHtml : extractDocHeadingsFromMarkdown(effectiveMarkdown);
    }
    return extractDocHeadingsFromMarkdown(effectiveMarkdown);
  }, [mode, html, effectiveMarkdown]);

  const docMetrics = useMemo(() => {
    const plain = effectiveMarkdown.trim();
    const lines = plain ? plain.split('\n').length : 0;
    const chars = plain.replace(/\s+/g, '').length;
    return { lines, chars };
  }, [effectiveMarkdown]);

  // Synchronize contentEditable DOM when doc changes, remote update arrives, or switching back to rich mode
  useEffect(() => {
    if (mode !== 'rich' || !editorRef.current) return;
    const key = `${docId}:${remoteVersionTick}:rich`;
    if (lastAppliedKeyRef.current !== key) {
      editorRef.current.innerHTML = effectiveHtml || '<p><br></p>';
      lastAppliedKeyRef.current = key;
    }
  }, [docId, remoteVersionTick, mode, effectiveHtml]);

  // Progressively render LaTeX Math (KaTeX) & Mermaid SVG diagrams in Rich & Split Preview modes
  useEffect(() => {
    if (mode === 'markdown') return;
    const container = mode === 'rich' ? editorRef.current : previewRef.current;
    if (!container) return;
    const signal = { cancelled: false };
    const timer = window.setTimeout(() => {
      void enhanceDocRichElements(container, { theme: docTheme, signal });
    }, mode === 'split' ? 120 : 16);
    return () => {
      signal.cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, effectiveHtml, docId, remoteVersionTick, docTheme]);

  // Force re-sync when switching FROM markdown/split BACK to rich mode
  const switchMode = (nextMode: DocEditMode) => {
    if (nextMode === mode) return;
    setActivePopover('none');
    if (nextMode === 'rich') {
      lastAppliedKeyRef.current = '';
    }
    setMode(nextMode);
  };

  const emitFromRichDom = () => {
    if (!editorRef.current || readOnly) return;
    const stripped = stripTransientRichWidgets(editorRef.current);
    const cleanHtml = sanitizeDocHtml(dehydrateMediaUrlsInHtml(stripped));
    const convertedMd = htmlToMarkdown(cleanHtml);
    onChange({ html: cleanHtml, markdown: convertedMd, source: 'html' });
  };

  const emitFromMarkdown = (nextMd: string) => {
    if (readOnly) return;
    const renderedHtml = markdownToHtml(nextMd);
    onChange({ markdown: nextMd, html: renderedHtml, source: 'markdown' });
  };

  const saveRichSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreRichSelection = () => {
    editorRef.current?.focus();
    const range = savedRangeRef.current;
    if (range) {
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  };

  const execRich = (cmd: string, value?: string) => {
    if (readOnly) return;
    restoreRichSelection();
    document.execCommand(cmd, false, value);
    emitFromRichDom();
  };

  const insertRichHtml = (snippet: string) => {
    if (readOnly) return;
    restoreRichSelection();
    document.execCommand('insertHTML', false, snippet);
    emitFromRichDom();
  };

  // Insert or wrap text at current selection inside Markdown textarea
  const applyMarkdownAction = (
    transform: (selected: string) => { text: string; selectStartOffset?: number; selectEndOffset?: number }
  ) => {
    if (readOnly) return;
    const el = textareaRef.current;
    const cur = effectiveMarkdown;
    if (!el) {
      const res = transform('');
      emitFromMarkdown(cur ? `${cur}\n${res.text}` : res.text);
      return;
    }
    const start = el.selectionStart ?? cur.length;
    const end = el.selectionEnd ?? cur.length;
    const selected = cur.slice(start, end);
    const { text, selectStartOffset, selectEndOffset } = transform(selected);
    const next = cur.slice(0, start) + text + cur.slice(end);
    emitFromMarkdown(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const s = selectStartOffset !== undefined ? start + selectStartOffset : start + text.length;
      const e = selectEndOffset !== undefined ? start + selectEndOffset : s;
      el.setSelectionRange(s, e);
    });
  };

  const prefixMarkdownLines = (prefix: string) => {
    applyMarkdownAction((sel) => {
      const target = sel || l('内容', 'Text');
      const prefixed = target
        .split('\n')
        .map((line) => `${prefix}${line}`)
        .join('\n');
      return { text: prefixed, selectStartOffset: prefix.length, selectEndOffset: prefixed.length };
    });
  };

  const wrapMarkdownInline = (before: string, after: string, fallback: string) => {
    applyMarkdownAction((sel) => {
      const body = sel || fallback;
      return {
        text: `${before}${body}${after}`,
        selectStartOffset: before.length,
        selectEndOffset: before.length + body.length,
      };
    });
  };

  // Unified toolbar actions across Rich Text / Split / Markdown modes
  const handleHeading = (level: 1 | 2 | 3 | 4 | 0) => {
    if (mode === 'rich') {
      execRich('formatBlock', level === 0 ? '<p>' : `<h${level}>`);
    } else if (level === 0) {
      applyMarkdownAction((sel) => ({ text: sel.replace(/^#{1,6}\s+/gm, '') }));
    } else {
      prefixMarkdownLines(`${'#'.repeat(level)} `);
    }
  };

  const handleInline = (kind: 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'code') => {
    if (mode === 'rich') {
      if (kind === 'bold') execRich('bold');
      else if (kind === 'italic') execRich('italic');
      else if (kind === 'underline') execRich('underline');
      else if (kind === 'strike') execRich('strikeThrough');
      else if (kind === 'highlight') {
        const sel = window.getSelection()?.toString() || l('高亮重点', 'Highlight');
        insertRichHtml(`<mark>${escapeHtml(sel)}</mark>&nbsp;`);
      } else if (kind === 'code') {
        const sel = window.getSelection()?.toString() || 'code';
        insertRichHtml(`<code>${escapeHtml(sel)}</code>&nbsp;`);
      }
      return;
    }
    if (kind === 'bold') wrapMarkdownInline('**', '**', l('加粗文本', 'Bold text'));
    else if (kind === 'italic') wrapMarkdownInline('*', '*', l('斜体文本', 'Italic text'));
    else if (kind === 'underline') wrapMarkdownInline('<u>', '</u>', l('下划线文本', 'Underlined'));
    else if (kind === 'strike') wrapMarkdownInline('~~', '~~', l('删除线文本', 'Strikethrough'));
    else if (kind === 'highlight') wrapMarkdownInline('==', '==', l('高亮重点', 'Highlight'));
    else if (kind === 'code') wrapMarkdownInline('`', '`', 'code');
  };

  const handleList = (kind: 'ul' | 'ol' | 'task') => {
    if (mode === 'rich') {
      if (kind === 'ul') execRich('insertUnorderedList');
      else if (kind === 'ol') execRich('insertOrderedList');
      else {
        insertRichHtml(
          `<ul class="doc-task-list"><li class="doc-task-item" data-checked="false"><input type="checkbox" class="doc-task-checkbox" /> <span>${l('待办事项 1', 'Task item 1')}</span></li><li class="doc-task-item" data-checked="false"><input type="checkbox" class="doc-task-checkbox" /> <span>${l('待办事项 2', 'Task item 2')}</span></li></ul><p><br></p>`
        );
      }
      return;
    }
    if (kind === 'ul') prefixMarkdownLines('- ');
    else if (kind === 'ol') {
      applyMarkdownAction((sel) => {
        const lines = (sel || l('条目一\n条目二', 'Item 1\nItem 2')).split('\n');
        return { text: lines.map((ln, idx) => `${idx + 1}. ${ln}`).join('\n') };
      });
    } else {
      prefixMarkdownLines('- [ ] ');
    }
  };

  const handleQuote = () => {
    if (mode === 'rich') {
      execRich('formatBlock', '<blockquote>');
    } else {
      prefixMarkdownLines('> ');
    }
  };

  const handleInsertCallout = (kind: 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION') => {
    setActivePopover('none');
    if (mode === 'rich') {
      const lower = kind.toLowerCase();
      insertRichHtml(
        `<blockquote class="doc-callout doc-callout-${lower}" data-callout="${lower}"><p class="doc-callout-title">${kind}</p><p>${l('在这里输入提示内容…', 'Write callout details here…')}</p></blockquote><p><br></p>`
      );
    } else {
      applyMarkdownAction((sel) => {
        const body = (sel || l('在这里输入提示内容…', 'Write callout details here…'))
          .split('\n')
          .map((ln) => `> ${ln}`)
          .join('\n');
        return { text: `\n> [!${kind}]\n${body}\n` };
      });
    }
  };

  const handleInsertCodeBlock = (lang: string) => {
    setActivePopover('none');
    const safeLang = lang === 'text' ? '' : lang;
    if (safeLang === 'mermaid') {
      const sample = `flowchart TD\n  A["开始 Start"] --> B["核心处理"]\n  B --> C["完成 Done"]`;
      if (mode === 'rich') {
        insertRichHtml(
          `<div class="doc-mermaid-block" data-mermaid="${escapeHtml(sample)}" data-lang="mermaid" contenteditable="false"><pre data-lang="mermaid"><code class="language-mermaid">${escapeHtml(sample)}</code></pre></div><p><br></p>`
        );
        if (editorRef.current) {
          void enhanceDocRichElements(editorRef.current, { theme: docTheme });
        }
      } else {
        applyMarkdownAction((sel) => {
          const body = sel || sample;
          const fence = `\n\`\`\`mermaid\n${body}\n\`\`\`\n`;
          const bodyStart = `\n\`\`\`mermaid\n`.length;
          return { text: fence, selectStartOffset: bodyStart, selectEndOffset: bodyStart + body.length };
        });
      }
      return;
    }
    if (mode === 'rich') {
      const preAttr = safeLang ? ` data-lang="${safeLang}"` : '';
      const codeAttr = safeLang ? ` class="language-${safeLang}"` : '';
      insertRichHtml(
        `<pre${preAttr}><code${codeAttr}>${l('// 在这里输入代码', '// Write code here')}</code></pre><p><br></p>`
      );
    } else {
      applyMarkdownAction((sel) => {
        const body = sel || l('// 在这里输入代码', '// Write code here');
        const fence = `\n\`\`\`${safeLang}\n${body}\n\`\`\`\n`;
        const bodyStart = `\n\`\`\`${safeLang}\n`.length;
        return { text: fence, selectStartOffset: bodyStart, selectEndOffset: bodyStart + body.length };
      });
    }
  };

  const handleInsertMath = () => {
    const sample = String.raw`E = mc^2,\quad \sum_{i=1}^{n} x_i`;
    if (mode === 'rich') {
      insertRichHtml(
        `<div class="doc-math-block" data-math="${escapeHtml(sample)}" data-display="true" contenteditable="false">${escapeHtml(sample)}</div><p><br></p>`
      );
      if (editorRef.current) {
        void enhanceDocRichElements(editorRef.current, { theme: docTheme });
      }
    } else {
      applyMarkdownAction((sel) => {
        const body = sel || sample;
        const block = `\n$$\n${body}\n$$\n`;
        const bodyStart = '\n$$\n'.length;
        return { text: block, selectStartOffset: bodyStart, selectEndOffset: bodyStart + body.length };
      });
    }
  };

  const handleInsertTable = () => {
    if (mode === 'rich') {
      insertRichHtml(
        `<div class="doc-table-wrap"><table><thead><tr><th>${l('列 1', 'Col 1')}</th><th>${l('列 2', 'Col 2')}</th><th>${l('列 3', 'Col 3')}</th></tr></thead><tbody><tr><td>${l('内容 A', 'Cell A')}</td><td>${l('内容 B', 'Cell B')}</td><td>${l('内容 C', 'Cell C')}</td></tr></tbody></table></div><p><br></p>`
      );
    } else {
      applyMarkdownAction(() => ({
        text: `\n| ${l('列 1', 'Column 1')} | ${l('列 2', 'Column 2')} | ${l('列 3', 'Column 3')} |\n| :--- | :---: | ---: |\n| ${l('内容 A', 'Cell A')} | ${l('内容 B', 'Cell B')} | ${l('内容 C', 'Cell C')} |\n`,
      }));
    }
  };

  const handleInsertHr = () => {
    if (mode === 'rich') {
      execRich('insertHorizontalRule');
    } else {
      applyMarkdownAction(() => ({ text: '\n---\n' }));
    }
  };

  const handleInsertToc = () => {
    if (mode === 'rich') {
      const nextMd = `${effectiveMarkdown.trim()}\n\n[TOC]\n`;
      const rendered = markdownToHtml(nextMd);
      onChange({ html: rendered, markdown: nextMd, source: 'markdown' });
      lastAppliedKeyRef.current = '';
    } else {
      applyMarkdownAction(() => ({ text: '\n[TOC]\n' }));
    }
  };

  const handleInsertDetails = () => {
    if (mode === 'rich') {
      insertRichHtml(
        `<details class="doc-details" open><summary>${l('点击展开详细说明', 'Click to expand details')}</summary><div class="doc-details-body"><p>${l('折叠块正文内容…', 'Collapsible details content…')}</p></div></details><p><br></p>`
      );
    } else {
      applyMarkdownAction((sel) => ({
        text: `\n<details>\n<summary>${l('点击展开详细说明', 'Click to expand details')}</summary>\n\n${sel || l('折叠块正文内容…', 'Collapsible details content…')}\n\n</details>\n`,
      }));
    }
  };

  const handleConfirmLink = () => {
    const safe = sanitizeUrl(linkUrl, false);
    if (!safe) return;
    const label = linkText.trim() || safe;
    setActivePopover('none');
    setLinkUrl('https://');
    setLinkText('');
    if (mode === 'rich') {
      insertRichHtml(
        `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>&nbsp;`
      );
    } else {
      applyMarkdownAction((sel) => ({
        text: `[${sel || label}](${safe})`,
      }));
    }
  };

  const insertImageAsset = (rawUrl: string, alt: string) => {
    const safe = sanitizeUrl(rawUrl, true);
    if (!safe) return;
    const cleanAlt = alt.trim() || 'image';
    if (mode === 'rich') {
      const displaySrc = safe.startsWith('/api/storage/files/') ? resolveMediaUrl(safe) : safe;
      insertRichHtml(
        `<p><img src="${escapeHtml(displaySrc)}" alt="${escapeHtml(cleanAlt)}" loading="lazy" /></p><p><br></p>`
      );
    } else {
      applyMarkdownAction(() => ({
        text: `\n![${cleanAlt}](${safe})\n`,
      }));
    }
  };

  const handleConfirmImageUrl = () => {
    if (!imageUrl.trim()) return;
    insertImageAsset(imageUrl.trim(), imageAlt);
    setActivePopover('none');
    setImageUrl('');
    setImageAlt('');
    setUploadError('');
  };

  const handleLocalImagePicked = async (file: File | null) => {
    if (!file || !onUploadImage) return;
    setUploadingImage(true);
    setUploadError('');
    try {
      const uploadedUrl = await onUploadImage(file);
      insertImageAsset(uploadedUrl, imageAlt || file.name.replace(/\.[^.]+$/, ''));
      setActivePopover('none');
      setImageUrl('');
      setImageAlt('');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingImage(false);
      if (imageFileInputRef.current) imageFileInputRef.current.value = '';
    }
  };

  const slashCommands = useMemo(
    () => [
      { id: 'h1', label: l('一级标题 (H1)', 'Heading 1'), hint: '#', run: () => handleHeading(1) },
      { id: 'h2', label: l('二级标题 (H2)', 'Heading 2'), hint: '##', run: () => handleHeading(2) },
      { id: 'h3', label: l('三级标题 (H3)', 'Heading 3'), hint: '###', run: () => handleHeading(3) },
      { id: 'task', label: l('任务勾选清单', 'Task Checklist'), hint: '- [ ]', run: () => handleList('task') },
      { id: 'table', label: l('表格 (3×3)', 'Markdown Table'), hint: '| |', run: () => handleInsertTable() },
      { id: 'callout', label: l('提示高亮块 (NOTE)', 'Callout Block'), hint: '[!NOTE]', run: () => handleInsertCallout('NOTE') },
      { id: 'code', label: l('代码块', 'Code Block'), hint: '```', run: () => handleInsertCodeBlock('ts') },
      { id: 'mermaid', label: l('Mermaid 流程图', 'Mermaid Diagram'), hint: 'mermaid', run: () => handleInsertCodeBlock('mermaid') },
      { id: 'math', label: l('LaTeX 数学公式', 'LaTeX Math Block'), hint: '$$', run: () => handleInsertMath() },
      { id: 'hr', label: l('分割线', 'Divider'), hint: '---', run: () => handleInsertHr() },
    ],
    [l, mode, effectiveMarkdown]
  );

  const executeSlashCommand = (idx: number) => {
    const cmd = slashCommands[idx];
    setSlashOpen(false);
    setSlashIndex(0);
    if (!cmd) return;
    if (mode === 'rich') {
      // Remove the just-typed '/' trigger character if immediately before caret
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
          const txtNode = range.startContainer as Text;
          if (txtNode.data[range.startOffset - 1] === '/') {
            txtNode.deleteData(range.startOffset - 1, 1);
          }
        }
      }
      saveRichSelection();
    } else if (textareaRef.current) {
      const el = textareaRef.current;
      const pos = el.selectionStart;
      if (pos > 0 && effectiveMarkdown[pos - 1] === '/') {
        const cleaned = effectiveMarkdown.slice(0, pos - 1) + effectiveMarkdown.slice(pos);
        emitFromMarkdown(cleaned);
        window.requestAnimationFrame(() => el.setSelectionRange(pos - 1, pos - 1));
      }
    }
    window.requestAnimationFrame(() => cmd.run());
  };

  // Handle Tab / Shift+Tab indentation, '/' slash palette, and Cmd/Ctrl+S save in Markdown textarea
  const handleMarkdownKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashCommands.length) % slashCommands.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSlashCommand(slashIndex);
        return;
      }
      if (e.key === 'Escape' || e.key === 'Backspace') {
        setSlashOpen(false);
      }
    }
    if (!readOnly && (e.key === '/' || (e.code === 'Slash' && !e.shiftKey)) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const el = e.currentTarget;
      const before = el.selectionStart > 0 ? effectiveMarkdown[el.selectionStart - 1] : '\n';
      if (!before || before === '\n' || before === ' ') {
        setSlashIndex(0);
        setSlashOpen(true);
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave?.();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      handleInline('bold');
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      handleInline('italic');
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const cur = effectiveMarkdown;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (e.shiftKey) {
        const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
        const selectedBlock = cur.slice(lineStart, end);
        const outdented = selectedBlock.replace(/^(?: {1,2}|\t)/gm, '');
        const diff = selectedBlock.length - outdented.length;
        const next = cur.slice(0, lineStart) + outdented + cur.slice(end);
        emitFromMarkdown(next);
        window.requestAnimationFrame(() => {
          el.setSelectionRange(Math.max(lineStart, start - (diff > 0 ? Math.min(2, diff) : 0)), end - diff);
        });
      } else if (start === end) {
        const next = cur.slice(0, start) + '  ' + cur.slice(end);
        emitFromMarkdown(next);
        window.requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
      } else {
        const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
        const selectedBlock = cur.slice(lineStart, end);
        const indented = selectedBlock.replace(/^/gm, '  ');
        const next = cur.slice(0, lineStart) + indented + cur.slice(end);
        emitFromMarkdown(next);
        window.requestAnimationFrame(() => el.setSelectionRange(start + 2, end + (indented.length - selectedBlock.length)));
      }
    }
  };

  // Interactive checkbox toggling inside Split Preview
  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target instanceof HTMLInputElement && target.type === 'checkbox') {
      if (readOnly) {
        e.preventDefault();
        return;
      }
      const idxAttr = target.getAttribute('data-task-index');
      if (idxAttr !== null) {
        const taskIdx = Number(idxAttr);
        if (Number.isFinite(taskIdx)) {
          const nextMd = toggleMarkdownTaskCheckbox(effectiveMarkdown, taskIdx, target.checked);
          emitFromMarkdown(nextMd);
        }
      }
      return;
    }
    const anchor = target.closest('a');
    if (anchor) {
      const href = anchor.getAttribute('href') ?? '';
      if (href.startsWith('#')) {
        e.preventDefault();
        scrollToHeading(href.slice(1));
      }
    }
  };

  // Interactive checkbox toggling inside Rich Text contentEditable
  const handleRichClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target instanceof HTMLInputElement && target.type === 'checkbox') {
      if (readOnly) {
        e.preventDefault();
        return;
      }
      if (target.checked) target.setAttribute('checked', 'checked');
      else target.removeAttribute('checked');
      const li = target.closest('li');
      if (li) li.setAttribute('data-checked', target.checked ? 'true' : 'false');
      emitFromRichDom();
    }
  };

  // Sanitized paste in Rich Text editor (prevents broken external styles/scripts)
  const handleRichPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0 && onUploadImage) {
      const imgFile = Array.from(files).find((f) => f.type.startsWith('image/'));
      if (imgFile) {
        e.preventDefault();
        void handleLocalImagePicked(imgFile);
        return;
      }
    }
    const pastedHtml = e.clipboardData?.getData('text/html');
    if (pastedHtml) {
      e.preventDefault();
      // Strip external mismatched color/background-color styles while preserving semantic structure
      const sanitized = sanitizeDocHtml(pastedHtml).replace(
        /\sstyle="[^"]*"/gi,
        (m) => (/text-align\s*:\s*(left|center|right)/i.test(m) ? m : '')
      );
      document.execCommand('insertHTML', false, sanitized);
      emitFromRichDom();
    }
  };

  const handleRichKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashCommands.length) % slashCommands.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSlashCommand(slashIndex);
        return;
      }
      if (e.key === 'Escape' || e.key === 'Backspace') {
        setSlashOpen(false);
      }
    }
    if (!readOnly && (e.key === '/' || (e.code === 'Slash' && !e.shiftKey)) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      saveRichSelection();
      setSlashIndex(0);
      setSlashOpen(true);
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave?.();
    }
  };

  const scrollToHeading = (id: string) => {
    const container = mode === 'rich' ? editorRef.current : previewRef.current;
    if (!container) return;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"');
    const el = container.querySelector(`[id="${escaped}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const toolBtnCls =
    'p-1.5 rounded-md text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer shrink-0';

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-slate-950/50">
      <input
        ref={imageFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
        className="hidden"
        onChange={(e) => void handleLocalImagePicked(e.target.files?.[0] ?? null)}
      />

      {/* Unified Formatting & Mode Switch Toolbar */}
      <div className="px-2.5 sm:px-3 py-1.5 border-b border-slate-800 bg-slate-900/80 flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        {!readOnly ? (
          <div className="flex flex-wrap items-center gap-0.5 min-w-0">
            {mode === 'rich' && (
              <>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execRich('undo')} title={l('撤销', 'Undo')} className={toolBtnCls}>
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execRich('redo')} title={l('重做', 'Redo')} className={toolBtnCls}>
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
                <span className="w-px h-4 bg-slate-700 mx-1" />
              </>
            )}

            {/* Headings */}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHeading(1)} title={l('一级标题 H1', 'Heading 1')} className={toolBtnCls}>
              <Heading1 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHeading(2)} title={l('二级标题 H2', 'Heading 2')} className={toolBtnCls}>
              <Heading2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHeading(3)} title={l('三级标题 H3', 'Heading 3')} className={toolBtnCls}>
              <Heading3 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHeading(4)} title={l('四级标题 H4', 'Heading 4')} className={toolBtnCls}>
              <Heading4 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHeading(0)} title={l('正文段落', 'Paragraph')} className={toolBtnCls}>
              <Pilcrow className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-4 bg-slate-700 mx-1" />

            {/* Inline Styles */}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('bold')} title={l('加粗 (⌘B)', 'Bold (⌘B)')} className={toolBtnCls}>
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('italic')} title={l('斜体 (⌘I)', 'Italic (⌘I)')} className={toolBtnCls}>
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('underline')} title={l('下划线', 'Underline')} className={toolBtnCls}>
              <Underline className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('strike')} title={l('删除线 ~~text~~', 'Strikethrough')} className={toolBtnCls}>
              <Strikethrough className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('highlight')} title={l('高亮 ==text==', 'Highlight')} className={toolBtnCls}>
              <Highlighter className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleInline('code')} title={l('行内代码 `code`', 'Inline Code')} className={toolBtnCls}>
              <Code2 className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-4 bg-slate-700 mx-1" />

            {/* Lists */}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleList('ul')} title={l('无序列表', 'Bullet List')} className={toolBtnCls}>
              <List className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleList('ol')} title={l('有序列表', 'Numbered List')} className={toolBtnCls}>
              <ListOrdered className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handleList('task')} title={l('任务清单 - [ ]', 'Task Checklist')} className={toolBtnCls}>
              <CheckSquare className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-4 bg-slate-700 mx-1" />

            {/* Blocks & Inserts */}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={handleQuote} title={l('引用块', 'Blockquote')} className={toolBtnCls}>
              <Quote className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={() => setActivePopover((p) => (p === 'callout' ? 'none' : 'callout'))}
              title={l('插入提示块 (Callout: NOTE/TIP/WARNING)', 'Insert Callout Block')}
              className={`${toolBtnCls} ${activePopover === 'callout' ? 'bg-indigo-600/25 text-indigo-300' : ''}`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={() => setActivePopover((p) => (p === 'code' ? 'none' : 'code'))}
              title={l('插入代码块 (支持语言标记)', 'Insert Code Block')}
              className={`${toolBtnCls} ${activePopover === 'code' ? 'bg-indigo-600/25 text-indigo-300' : ''}`}
            >
              <Code className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={handleInsertTable} title={l('插入 GFM 表格', 'Insert Table')} className={toolBtnCls}>
              <Table className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={() => {
                const selectedText =
                  mode === 'rich'
                    ? window.getSelection()?.toString() ?? ''
                    : textareaRef.current
                      ? effectiveMarkdown.slice(textareaRef.current.selectionStart, textareaRef.current.selectionEnd)
                      : '';
                setLinkText(selectedText);
                setActivePopover((p) => (p === 'link' ? 'none' : 'link'));
              }}
              title={l('插入超链接', 'Insert Link')}
              className={`${toolBtnCls} ${activePopover === 'link' ? 'bg-indigo-600/25 text-indigo-300' : ''}`}
            >
              <Link2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={() => {
                setUploadError('');
                setActivePopover((p) => (p === 'image' ? 'none' : 'image'));
              }}
              title={l('插入图片（链接或本地上传）', 'Insert or Upload Image')}
              className={`${toolBtnCls} ${activePopover === 'image' ? 'bg-indigo-600/25 text-indigo-300' : ''}`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
            </button>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={handleInsertHr} title={l('分割线 ---', 'Horizontal Rule')} className={toolBtnCls}>
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={handleInsertMath}
              title={l('插入 LaTeX 数学公式 ($$...$$)', 'Insert LaTeX Math Formula')}
              className="px-1.5 py-1 rounded-md text-[11px] font-serif font-semibold text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer shrink-0"
            >
              Σ
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                saveRichSelection();
              }}
              onClick={() => handleInsertCodeBlock('mermaid')}
              title={l('插入 Mermaid 流程图 / 架构图', 'Insert Mermaid Diagram')}
              className="px-1.5 py-1 rounded-md text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer shrink-0"
            >
              {l('流程图', 'Mermaid')}
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleInsertDetails}
              title={l('插入折叠面板 <details>', 'Insert Collapsible Block')}
              className="px-1.5 py-1 rounded-md text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer shrink-0"
            >
              {l('折叠', 'Toggle')}
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleInsertToc}
              title={l('插入文档自动目录 [TOC]', 'Insert [TOC]')}
              className="px-1.5 py-1 rounded-md text-[11px] font-mono text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer shrink-0"
            >
              TOC
            </button>
            {mode === 'rich' && (
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => execRich('removeFormat')} title={l('清除格式', 'Clear Formatting')} className={toolBtnCls}>
                <RemoveFormatting className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : (
          <div className="text-[11px] text-amber-300/90 flex items-center gap-1.5 px-1">
            <span>{l('当前为只读阅览模式（支持 GFM 完整排版与目录跳转）', 'Read-only viewing mode (full GFM typography & outline)')}</span>
          </div>
        )}

        {/* Right Controls: Outline + 3-Way View Mode Switch */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            title={l('展开/收起文档大纲', 'Toggle Document Outline')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
              showOutline
                ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300'
                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <ListTree className="w-3 h-3" />
            <span>{l('大纲', 'Outline')}</span>
            {headings.length > 0 && <span className="font-mono text-[10px] opacity-80">({headings.length})</span>}
          </button>

          <div className="flex items-center gap-0.5 bg-slate-950 border border-slate-800 rounded-lg p-0.5">
            <button
              type="button"
              onClick={() => switchMode('rich')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                mode === 'rich' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Eye className="w-3 h-3" /> {l('富文本', 'Rich')}
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={() => switchMode('split')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                  mode === 'split' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Columns2 className="w-3 h-3" /> {l('分栏预览', 'Split MD')}
              </button>
            )}
            <button
              type="button"
              onClick={() => switchMode('markdown')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition ${
                mode === 'markdown' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <FileCode2 className="w-3 h-3" /> Markdown
            </button>
          </div>
        </div>
      </div>

      {/* Inline Action Popovers (Link / Image / Callout / Code Language) */}
      {!readOnly && activePopover !== 'none' && (
        <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/95 flex flex-wrap items-center gap-2 text-xs shrink-0">
          {activePopover === 'link' && (
            <>
              <span className="text-slate-400 font-medium">{l('插入链接：', 'Insert Link:')}</span>
              <input
                value={linkText}
                onChange={(e) => setLinkText(e.target.value)}
                placeholder={l('显示文字（可选）', 'Link text (optional)')}
                className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-white text-xs w-40 focus:outline-none focus:border-indigo-500"
              />
              <input
                autoFocus
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleConfirmLink()}
                placeholder="https://..."
                className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-white text-xs w-60 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={handleConfirmLink}
                className="px-3 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
              >
                {l('插入', 'Insert')}
              </button>
            </>
          )}

          {activePopover === 'image' && (
            <>
              <span className="text-slate-400 font-medium">{l('插入图片：', 'Insert Image:')}</span>
              <input
                value={imageAlt}
                onChange={(e) => setImageAlt(e.target.value)}
                placeholder={l('图片说明 Alt', 'Alt text')}
                className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-white text-xs w-36 focus:outline-none focus:border-indigo-500"
              />
              <input
                autoFocus
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleConfirmImageUrl()}
                placeholder={l('图片地址 https://... 或 /api/storage/files/...', 'Image URL https://...')}
                className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-white text-xs w-64 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={handleConfirmImageUrl}
                className="px-3 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
              >
                {l('插入链接', 'Insert URL')}
              </button>
              {onUploadImage && (
                <button
                  type="button"
                  disabled={uploadingImage}
                  onClick={() => imageFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 font-medium cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadingImage ? l('上传中…', 'Uploading…') : l('上传本地图片', 'Upload Local Image')}
                </button>
              )}
              {uploadError && <span className="text-rose-400 text-[11px]">{uploadError}</span>}
            </>
          )}

          {activePopover === 'callout' && (
            <>
              <span className="text-slate-400 font-medium">{l('选择提示块类型：', 'Callout Type:')}</span>
              {CALLOUT_KINDS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => handleInsertCallout(c.key)}
                  className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer hover:brightness-110 ${c.color}`}
                >
                  {l(c.zh, c.en)}
                </button>
              ))}
            </>
          )}

          {activePopover === 'code' && (
            <>
              <span className="text-slate-400 font-medium">{l('选择代码语言：', 'Code Language:')}</span>
              <div className="flex flex-wrap gap-1">
                {CODE_LANGUAGES.map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => handleInsertCodeBlock(lang)}
                    className="px-2 py-0.5 rounded bg-slate-950 hover:bg-indigo-600/30 border border-slate-700 hover:border-indigo-500/50 font-mono text-[11px] text-slate-200 cursor-pointer"
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </>
          )}

          <button
            type="button"
            onClick={() => setActivePopover('none')}
            className="ml-auto p-1 rounded text-slate-400 hover:text-white cursor-pointer"
            title={l('关闭', 'Close')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Editor Body + Optional Outline Sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Slash Command Quick Insert Palette */}
        {slashOpen && !readOnly && (
          <div
            role="menu"
            className="absolute left-6 top-3 z-30 w-64 rounded-xl border border-indigo-500/40 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-1.5 space-y-0.5"
          >
            <div className="px-2 py-1 flex items-center justify-between text-[10px] text-slate-400 border-b border-slate-800 mb-1">
              <span>{l('/ 快捷插入块（↑↓ 选择 · Enter 插入）', '/ Insert Block (↑↓ · Enter)')}</span>
              <button
                type="button"
                onClick={() => setSlashOpen(false)}
                className="text-slate-500 hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
            {slashCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  executeSlashCommand(idx);
                }}
                onMouseEnter={() => setSlashIndex(idx)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition ${
                  slashIndex === idx
                    ? 'bg-indigo-600/30 text-white border border-indigo-500/40'
                    : 'text-slate-300 hover:bg-slate-800 border border-transparent'
                }`}
              >
                <span>{cmd.label}</span>
                <span className="text-[10px] font-mono text-slate-500">{cmd.hint}</span>
              </button>
            ))}
          </div>
        )}

        {/* Document Outline Drawer (overlay below lg so editor stays spacious) */}
        {showOutline && (
          <aside className="absolute inset-y-0 left-0 z-20 lg:static w-56 lg:w-60 shadow-2xl lg:shadow-none border-r border-slate-800 bg-slate-900/95 lg:bg-slate-900/50 backdrop-blur flex flex-col shrink-0 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span>{l('文档目录大纲', 'Document Outline')}</span>
              <button type="button" onClick={() => setShowOutline(false)} className="text-slate-500 hover:text-white cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
              {headings.length === 0 ? (
                <div className="text-[11px] text-slate-500 px-2 py-4 text-center">
                  {l('添加 H1–H6 标题后自动生成目录', 'Add H1–H6 headings to generate an outline')}
                </div>
              ) : (
                headings.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => scrollToHeading(h.id)}
                    style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                    className="w-full text-left py-1 pr-2 rounded-md text-slate-300 hover:text-white hover:bg-slate-800/70 truncate transition cursor-pointer"
                    title={h.text}
                  >
                    <span className="text-[10px] font-mono text-slate-500 mr-1.5">H{h.level}</span>
                    {h.text}
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        {/* Mode 1: Rich Text WYSIWYG Canvas */}
        {mode === 'rich' && (
          <div className="flex-1 overflow-y-auto px-3 sm:px-6 md:px-10 py-5 sm:py-7">
            <div className="max-w-4xl mx-auto rounded-2xl border border-slate-800/90 bg-slate-900/55 shadow-inner px-4 sm:px-8 md:px-10 py-6 sm:py-8 min-h-[70vh] flex flex-col">
              <div
                ref={editorRef}
                contentEditable={!readOnly}
                suppressContentEditableWarning
                onInput={() => {
                  emitFromRichDom();
                  if (!readOnly) {
                    const sel = window.getSelection();
                    if (sel && sel.rangeCount > 0) {
                      const r = sel.getRangeAt(0);
                      if (r.startContainer.nodeType === Node.TEXT_NODE && r.startOffset > 0) {
                        const txt = r.startContainer.textContent ?? '';
                        const ch = txt[r.startOffset - 1];
                        const prev = r.startOffset >= 2 ? txt[r.startOffset - 2] : '\n';
                        if (ch === '/' && (!prev || prev === '\n' || prev === ' ' || prev === '\u00A0')) {
                          saveRichSelection();
                          setSlashIndex(0);
                          setSlashOpen(true);
                        }
                      }
                    }
                  }
                }}
                onBlur={saveRichSelection}
                onClick={handleRichClick}
                onPaste={handleRichPaste}
                onKeyDown={handleRichKeyDown}
                className="nebulaloom-doc-editor flex-1 text-slate-200 text-sm sm:text-[15px] leading-7 focus:outline-none min-h-[55vh]"
              />
              {paperFooter && <div className="mt-10 pt-5 border-t border-slate-800/80">{paperFooter}</div>}
            </div>
          </div>
        )}

        {/* Mode 2: Split Markdown + Live GFM Preview */}
        {mode === 'split' && (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 min-h-0 overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
            <div className="flex flex-col min-h-0 overflow-hidden bg-slate-950/60">
              <div className="px-3 py-1.5 border-b border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400 shrink-0">
                <span className="font-mono">MARKDOWN (GFM)</span>
                <span className="text-[10px] text-slate-500">
                  {l('支持表格 / 公式 LaTeX / Mermaid 流程图 / 任务清单 / 提示块 / [TOC] · ⌘S 保存', 'Tables · LaTeX Math · Mermaid · Tasks · Callouts · [TOC] · ⌘S Save')}
                </span>
              </div>
              <textarea
                ref={textareaRef}
                readOnly={readOnly}
                value={effectiveMarkdown}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  const pos = e.target.selectionStart ?? nextVal.length;
                  if (!readOnly && nextVal.length === effectiveMarkdown.length + 1 && pos > 0 && nextVal[pos - 1] === '/') {
                    const prev = pos >= 2 ? nextVal[pos - 2] : '\n';
                    if (!prev || prev === '\n' || prev === ' ') {
                      setSlashIndex(0);
                      setSlashOpen(true);
                    }
                  }
                  emitFromMarkdown(nextVal);
                }}
                onKeyDown={handleMarkdownKeyDown}
                spellCheck={false}
                placeholder={l('输入标准 GFM Markdown…', 'Write GFM Markdown…')}
                className="flex-1 w-full bg-transparent px-4 py-4 text-xs sm:text-[13px] font-mono text-slate-200 leading-6 focus:outline-none resize-none overflow-y-auto"
              />
            </div>
            <div ref={previewRef} onClick={handlePreviewClick} className="flex-1 overflow-y-auto px-4 sm:px-7 py-5 bg-slate-900/35">
              <div className="max-w-3xl mx-auto">
                <div
                  className="nebulaloom-doc-editor text-slate-200 text-sm sm:text-[15px] leading-7"
                  dangerouslySetInnerHTML={{
                    __html:
                      effectiveHtml ||
                      `<p class="text-slate-500">${escapeHtml(l('在左侧输入 Markdown，右侧实时预览完整排版效果…', 'Type Markdown on the left for live GFM preview…'))}</p>`,
                  }}
                />
                {paperFooter && <div className="mt-10 pt-5 border-t border-slate-800/80">{paperFooter}</div>}
              </div>
            </div>
          </div>
        )}

        {/* Mode 3: Full-Width Markdown Source */}
        {mode === 'markdown' && (
          <div className="flex-1 overflow-y-auto px-3 sm:px-6 md:px-10 py-5 sm:py-7">
            <div className="max-w-4xl mx-auto rounded-2xl border border-slate-800/90 bg-slate-900/55 shadow-inner px-4 sm:px-7 py-5 min-h-[70vh] flex flex-col">
              <textarea
                ref={textareaRef}
                readOnly={readOnly}
                value={effectiveMarkdown}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  const pos = e.target.selectionStart ?? nextVal.length;
                  if (!readOnly && nextVal.length === effectiveMarkdown.length + 1 && pos > 0 && nextVal[pos - 1] === '/') {
                    const prev = pos >= 2 ? nextVal[pos - 2] : '\n';
                    if (!prev || prev === '\n' || prev === ' ') {
                      setSlashIndex(0);
                      setSlashOpen(true);
                    }
                  }
                  emitFromMarkdown(nextVal);
                }}
                onKeyDown={handleMarkdownKeyDown}
                spellCheck={false}
                placeholder={l(
                  '支持完整 GFM Markdown：# H1–H6、**粗体**、*斜体*、~~删除线~~、==高亮==、任务清单 - [ ]、表格、> [!NOTE] 提示块、```ts 代码块、链接、图片、脚注与 [TOC]…',
                  'Full GFM Markdown: H1–H6, **bold**, *italic*, ~~strike~~, ==highlight==, - [ ] tasks, tables, > [!NOTE] callouts, fenced code, links, images, footnotes & [TOC]…'
                )}
                className="flex-1 w-full bg-transparent text-xs sm:text-sm font-mono text-slate-200 leading-6 focus:outline-none resize-none min-h-[55vh]"
              />
              {paperFooter && <div className="mt-8 pt-5 border-t border-slate-800/80">{paperFooter}</div>}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Compact Status Bar */}
      <div className="px-3 py-1 border-t border-slate-800/80 bg-slate-900/60 flex items-center justify-between text-[11px] text-slate-500 shrink-0">
        <span className="truncate">
          {mode === 'rich'
            ? l('富文本模式 · 实时与 Markdown 双向无损同步', 'Rich Text · Live bidirectional GFM sync')
            : mode === 'split'
              ? l('分栏模式 · 左侧编辑 Markdown，右侧实时交互预览（可直接勾选任务）', 'Split Mode · Live GFM preview & interactive task checkboxes')
              : l('Markdown 源码模式 · 支持 Tab 缩进与 ⌘S 快捷保存', 'Markdown Source · Tab indent & ⌘S save')}
        </span>
        <span className="font-mono shrink-0">
          {docMetrics.lines} {l('行', 'lines')} · {docMetrics.chars} {l('字', 'chars')}
        </span>
      </div>
    </div>
  );
}
