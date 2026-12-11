import { useState } from 'react';
import {
  ArrowUpRight,
  CheckSquare,
  FileText,
  Loader2,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { apiRequest, invokePluginAction } from '../api';
import { useI18n } from '../i18n';

interface CopilotCitation {
  index: number;
  id: string;
  pluginId: string;
  entityType: string;
  title: string;
  snippet: string;
  route: string;
}

interface CopilotTurn {
  id: string;
  question: string;
  answer: string;
  citations: CopilotCitation[];
  modelName?: string;
}

const QUICK_PROMPTS_ZH = [
  '总结当前团队的项目进度与预算',
  '最近会议纪要里有哪些决议和待办？',
  '查看我最近需要跟进的任务和日程',
  '梳理近期重要邮件与知识库文档',
];

const QUICK_PROMPTS_EN = [
  'Summarize active project progress & budgets',
  'What key decisions came from recent meeting minutes?',
  'Show upcoming tasks and calendar schedule',
  'Find recent important emails and knowledge docs',
];

export function WorkspaceCopilotDrawer({
  open,
  onClose,
  onNavigate,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, locale } = useI18n();
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<CopilotTurn[]>([]);
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const ask = async (qRaw?: string) => {
    const question = (qRaw ?? input).trim();
    if (!question || loading) return;
    setInput('');
    setLoading(true);
    try {
      const res = await apiRequest<{
        answer: string;
        citations: CopilotCitation[];
        modelUsed?: { name: string };
      }>('/api/copilot/ask', {
        method: 'POST',
        body: JSON.stringify({ question }),
      });
      setTurns((prev) => [
        ...prev,
        {
          id: `turn_${Date.now()}`,
          question,
          answer: res.answer,
          citations: res.citations ?? [],
          modelName: res.modelUsed?.name,
        },
      ]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('Copilot 回答失败', 'Copilot failed'), 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveAsTask = async (turn: CopilotTurn) => {
    try {
      await invokePluginAction('official.tasks', 'create_task', {
        title: turn.question.slice(0, 60),
        description: turn.answer,
        priority: 'p2',
      });
      onToast(l('已将 AI 结论转为团队待办', 'Saved Copilot summary to Tasks'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建待办失败', 'Failed to create task'), 'error');
    }
  };

  const handleSaveAsDoc = async (turn: CopilotTurn) => {
    try {
      await invokePluginAction('official.docs', 'create_doc', {
        title: l(`AI 汇总：${turn.question.slice(0, 40)}`, `AI Summary: ${turn.question.slice(0, 40)}`),
        content: `# ${turn.question}\n\n${turn.answer}`,
        docType: 'doc',
      });
      onToast(l('已将 AI 结论沉淀为知识库文档', 'Saved Copilot answer to Docs'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建文档失败', 'Failed to create doc'), 'error');
    }
  };

  const presets = locale === 'zh-CN' || locale === 'zh-TW' ? QUICK_PROMPTS_ZH : QUICK_PROMPTS_EN;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md h-full bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col text-slate-100"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-800 bg-gradient-to-r from-indigo-950/60 to-violet-950/40">
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 flex items-center justify-center shadow">
              <Sparkles className="h-4 w-4 text-white" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white">{l('全局 AI 知识助手', 'Workspace Copilot')}</div>
              <div className="text-[10px] text-slate-400">
                {l('跨文档 / 多维表 / 会议纪要 / 待办 / 日历 / 邮件实时引用检索', 'ACL-safe RAG across Docs, Base, Minutes, Tasks, Calendar & Mail')}
              </div>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {turns.length === 0 ? (
            <div className="space-y-4 pt-4">
              <div className="rounded-2xl border border-indigo-500/25 bg-indigo-950/20 p-4 text-xs text-slate-300 leading-relaxed">
                {l(
                  '你可以用自然语言向我提问组织内的任何信息。每次检索均严格遵循当前账号的 RBAC 与团队隔离权限，并附带可点击直达的来源引用卡片。快捷键 ⌘J / Ctrl+J 可随时呼出。',
                  'Ask anything across your workspace. Every lookup respects your role & workspace permissions and returns clickable source citations. Shortcut: ⌘J / Ctrl+J.'
                )}
              </div>
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-slate-400">{l('试试这样问我', 'Try asking')}</div>
                {presets.map((p) => (
                  <button
                    key={p}
                    onClick={() => void ask(p)}
                    className="w-full text-left rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-xs text-slate-200 hover:border-indigo-500/50 hover:bg-indigo-950/30 transition"
                  >
                    ✨ {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn) => (
              <div key={turn.id} className="space-y-2.5">
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-600 px-3.5 py-2 text-xs text-white">
                    {turn.question}
                  </div>
                </div>
                <div className="rounded-2xl rounded-tl-sm border border-slate-800 bg-slate-900/75 p-3.5 space-y-3">
                  <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-200">{turn.answer}</div>
                  {turn.citations.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                      <div className="text-[10px] font-semibold text-slate-400">
                        {l('参考来源（点击直达）', 'Cited Sources')} ({turn.citations.length})
                      </div>
                      <div className="grid grid-cols-1 gap-1.5">
                        {turn.citations.slice(0, 5).map((c) => (
                          <button
                            key={`${c.pluginId}:${c.id}`}
                            onClick={() => {
                              onNavigate(c.route);
                              onClose();
                            }}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-left hover:border-indigo-500/50 transition"
                          >
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium text-indigo-200 truncate">
                                [{c.index}] {c.title}
                              </div>
                              {c.snippet && (
                                <div className="text-[10px] text-slate-500 truncate">{c.snippet}</div>
                              )}
                            </div>
                            <ArrowUpRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2 border-t border-slate-800/70">
                    <span className="text-[10px] text-slate-500">{turn.modelName || 'Workspace RAG'}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => void handleSaveAsTask(turn)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] text-slate-300 hover:border-emerald-500"
                      >
                        <CheckSquare className="h-3 w-3 text-emerald-400" />
                        {l('转待办', 'To Task')}
                      </button>
                      <button
                        onClick={() => void handleSaveAsDoc(turn)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[10px] text-slate-300 hover:border-sky-500"
                      >
                        <FileText className="h-3 w-3 text-sky-400" />
                        {l('存文档', 'To Doc')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
          {loading && (
            <div className="flex items-center gap-2 text-xs text-indigo-300 px-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {l('正在跨插件检索组织知识并生成引用回答...', 'Searching workspace & synthesizing answer...')}
            </div>
          )}
        </div>

        {/* Input box */}
        <div className="p-3.5 border-t border-slate-800 bg-slate-900/60">
          <div className="flex items-center gap-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void ask();
                }
              }}
              placeholder={l('输入问题，检索文档 / 多维表 / 纪要 / 邮件 / 任务...', 'Ask anything across your workspace...')}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              onClick={() => void ask()}
              disabled={loading || !input.trim()}
              className="rounded-xl bg-indigo-600 p-2 text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
