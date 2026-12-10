import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import {
  AlertCircle,
  Bold,
  Code,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Table,
  Type,
  Underline,
  Undo2,
} from 'lucide-react';

export function RichDocEditor({
  docId,
  html,
  markdown,
  readOnly = false,
  remoteVersionTick = 0,
  paperFooter,
  onChange,
}: {
  docId: string;
  html: string;
  markdown: string;
  readOnly?: boolean;
  remoteVersionTick?: number;
  paperFooter?: ReactNode;
  onChange: (next: { html?: string; markdown?: string }) => void;
}) {
  const { l } = useI18n();
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastLocalHtmlRef = useRef<string>(html);
  const [viewMode, setViewMode] = useState<'wysiwyg' | 'markdown'>('wysiwyg');

  // Sync incoming document load or remote collaborator patch into contentEditable without breaking local cursor
  useEffect(() => {
    const el = editorRef.current;
    if (!el || viewMode !== 'wysiwyg') return;
    if (html !== lastLocalHtmlRef.current || el.innerHTML.trim() === '') {
      el.innerHTML = html || '<p><br></p>';
      lastLocalHtmlRef.current = html;
    }
  }, [docId, html, remoteVersionTick, viewMode]);

  const emitCurrentHtml = () => {
    const el = editorRef.current;
    if (!el) return;
    const nextHtml = el.innerHTML;
    lastLocalHtmlRef.current = nextHtml;
    onChange({ html: nextHtml });
  };

  const exec = (cmd: string, value?: string) => {
    if (readOnly || viewMode !== 'wysiwyg') return;
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
    emitCurrentHtml();
  };

  const insertHtmlSnippet = (snippet: string) => {
    if (readOnly || viewMode !== 'wysiwyg') return;
    editorRef.current?.focus();
    document.execCommand('insertHTML', false, snippet);
    emitCurrentHtml();
  };

  const insertTable = () => {
    insertHtmlSnippet(
      l(
        `<table><thead><tr><th>列标题 1</th><th>列标题 2</th><th>列标题 3</th></tr></thead><tbody><tr><td>内容 A1</td><td>内容 B1</td><td>内容 C1</td></tr><tr><td>内容 A2</td><td>内容 B2</td><td>内容 C2</td></tr></tbody></table><p><br></p>`,
        `<table><thead><tr><th>Column 1</th><th>Column 2</th><th>Column 3</th></tr></thead><tbody><tr><td>Cell A1</td><td>Cell B1</td><td>Cell C1</td></tr><tr><td>Cell A2</td><td>Cell B2</td><td>Cell C2</td></tr></tbody></table><p><br></p>`
      )
    );
  };

  const insertCallout = () => {
    insertHtmlSnippet(
      l(
        `<blockquote data-callout="info"><strong>💡 重点提示：</strong>在此输入高亮说明或协作结论...</blockquote><p><br></p>`,
        `<blockquote data-callout="info"><strong>💡 Note:</strong> Enter highlighted notes or team takeaways here...</blockquote><p><br></p>`
      )
    );
  };

  const insertCodeBlock = () => {
    insertHtmlSnippet(
      l(
        `<pre><code>// 在此输入代码片段\nconsole.log('Hello NebulaLoom');</code></pre><p><br></p>`,
        `<pre><code>// Enter code snippet here\nconsole.log('Hello NebulaLoom');</code></pre><p><br></p>`
      )
    );
  };

  const toolbarBtn =
    'p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-800 transition cursor-pointer disabled:opacity-35';

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden bg-slate-950/50">
      {/* Rich Formatting Toolbar */}
      <div className="px-3 md:px-4 py-1.5 border-b border-slate-800 bg-slate-900/75 flex flex-wrap items-center justify-between gap-2 shrink-0">
        {viewMode === 'wysiwyg' ? (
          <div className="flex flex-wrap items-center gap-0.5 min-w-0">
            <button type="button" disabled={readOnly} onClick={() => exec('undo')} title={l('撤销', 'Undo')} className={toolbarBtn}>
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('redo')} title={l('重做', 'Redo')} className={toolbarBtn}>
              <Redo2 className="w-3.5 h-3.5" />
            </button>

            <span className="h-4 w-px bg-slate-800 mx-1.5" />

            <button type="button" disabled={readOnly} onClick={() => exec('formatBlock', 'H1')} title={l('一级标题', 'Heading 1')} className={toolbarBtn}>
              <Heading1 className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('formatBlock', 'H2')} title={l('二级标题', 'Heading 2')} className={toolbarBtn}>
              <Heading2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('formatBlock', 'H3')} title={l('三级标题', 'Heading 3')} className={toolbarBtn}>
              <Heading3 className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('formatBlock', 'P')} title={l('正文段落', 'Paragraph')} className={toolbarBtn}>
              <Type className="w-3.5 h-3.5" />
            </button>

            <span className="h-4 w-px bg-slate-800 mx-1.5" />

            <button type="button" disabled={readOnly} onClick={() => exec('bold')} title={l('加粗', 'Bold')} className={toolbarBtn}>
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('italic')} title={l('斜体', 'Italic')} className={toolbarBtn}>
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('underline')} title={l('下划线', 'Underline')} className={toolbarBtn}>
              <Underline className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('strikeThrough')} title={l('删除线', 'Strikethrough')} className={toolbarBtn}>
              <Strikethrough className="w-3.5 h-3.5" />
            </button>

            <span className="h-4 w-px bg-slate-800 mx-1.5" />

            <button type="button" disabled={readOnly} onClick={() => exec('insertUnorderedList')} title={l('无序列表', 'Bulleted List')} className={toolbarBtn}>
              <List className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('insertOrderedList')} title={l('有序列表', 'Numbered List')} className={toolbarBtn}>
              <ListOrdered className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('formatBlock', 'BLOCKQUOTE')} title={l('引用块', 'Blockquote')} className={toolbarBtn}>
              <Quote className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={insertCodeBlock} title={l('插入代码块', 'Insert Code Block')} className={toolbarBtn}>
              <Code className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={readOnly} onClick={insertTable} title={l('插入表格 (3x3)', 'Insert Table (3x3)')} className={toolbarBtn}>
              <Table className="w-3.5 h-3.5 text-emerald-400" />
            </button>
            <button type="button" disabled={readOnly} onClick={insertCallout} title={l('插入高亮提示块', 'Insert Callout')} className={toolbarBtn}>
              <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
            </button>
            <button type="button" disabled={readOnly} onClick={() => exec('insertHorizontalRule')} title={l('分割线', 'Horizontal Rule')} className={toolbarBtn}>
              <Minus className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="text-xs text-slate-400">
            {l(
              'Markdown 源码模式（保存后自动同步富文本与 Word 导出结构）',
              'Markdown source mode (automatically syncs rich text & Word export structure on save)'
            )}
          </div>
        )}

        <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px] shrink-0 ml-auto">
          <button
            type="button"
            onClick={() => setViewMode('wysiwyg')}
            className={`px-2.5 py-1 rounded-md cursor-pointer ${
              viewMode === 'wysiwyg' ? 'bg-indigo-600 text-white font-medium' : 'text-slate-400 hover:text-white'
            }`}
          >
            {l('富文本', 'Rich Text')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('markdown')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer ${
              viewMode === 'markdown' ? 'bg-indigo-600 text-white font-medium' : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileCode2 className="w-3 h-3" /> Markdown
          </button>
        </div>
      </div>

      {/* Document Paper Canvas */}
      {viewMode === 'wysiwyg' ? (
        <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 sm:py-7">
          <div className="max-w-4xl mx-auto rounded-2xl border border-slate-800/90 bg-slate-900/45 px-4 sm:px-8 py-5 sm:py-7 shadow-xl min-h-[480px]">
            <div
              ref={editorRef}
              contentEditable={!readOnly}
              suppressContentEditableWarning
              onInput={emitCurrentHtml}
              className="nebulaloom-doc-editor outline-none text-slate-200 text-[15px] leading-7 min-h-[420px]"
            />
            {paperFooter && (
              <div className="mt-10 pt-5 border-t border-slate-800/80 select-none">
                {paperFooter}
              </div>
            )}
          </div>
        </div>
      ) : (
        <textarea
          readOnly={readOnly}
          value={markdown}
          onChange={(e) => onChange({ markdown: e.target.value })}
          placeholder={l('输入标准 Markdown...', 'Enter standard Markdown...')}
          className="flex-1 w-full p-6 bg-slate-950 text-sm font-mono text-slate-200 leading-relaxed resize-none focus:outline-none"
        />
      )}
    </div>
  );
}
