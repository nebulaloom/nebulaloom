import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Download,
  ExternalLink,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FileType2,
  FolderPlus,
  FolderTree,
  Globe,
  History,
  Link2,
  Lock,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiRequest, invokePluginAction, resolveMediaUrl } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { escapeHtml, markdownToHtml, needsMarkdownReRender, sanitizeDocHtml } from '../lib/doc-markdown';
import {
  DocMetadataFooter,
  formatDocTimestamp,
  type DocContributorInfo,
  type DocCreatorInfo,
  type DocStatsInfo,
} from '../components/DocMetadataFooter';
import { DocShareModal, type DocShareScope } from '../components/DocShareModal';
import { RichDocEditor } from '../components/RichDocEditor';
import { SpreadsheetEditor, type SpreadsheetWorkbook } from '../components/SpreadsheetEditor';
import {
  readHotCache,
  readMemoryCache,
  readPersistentCache,
  writeHotCache,
  writePersistentCache,
} from '../lib/client-cache';
import { useI18n } from '../i18n';

type DocType = 'richtext' | 'sheet' | 'pdf';

interface DocSpace {
  id: string;
  name: string;
  description: string;
}

interface DocRecord {
  id: string;
  spaceId: string;
  parentId: string | null;
  docType: DocType;
  title: string;
  contentMd: string;
  contentHtml: string | null;
  contentJson: unknown;
  sourceBlobId: string | null;
  sourceFilename: string | null;
  previewUrl: string | null;
  snippet: string;
  version: number;
  shareScope?: DocShareScope;
  publicShareToken?: string | null;
  canEdit?: boolean;
  canManageShare?: boolean;
  isExternalShare?: boolean;
  originWorkspaceId?: string;
  starred?: boolean;
  updatedByName: string;
  createdAt: string;
  updatedAt: string;
}

interface DocRevision {
  id: string;
  docId: string;
  version: number;
  title: string;
  contentMd: string;
  changeSummary: string;
  authorName: string;
  createdAt: string;
}

interface DocComment {
  id: string;
  docId: string;
  anchor: string | null;
  content: string;
  resolved: boolean;
  authorId: string;
  authorName: string;
  createdAt: string;
}

interface CollaboratorInfo {
  userId: string;
  username: string;
  displayName: string;
  mode: string;
}

function downloadBase64File(filename: string, mimeType: string, dataBase64: string) {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function DocTypeIcon({ type }: { type: DocType }) {
  if (type === 'sheet') return <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
  if (type === 'pdf') return <FileType2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
  return <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
}

function buildLineDiff(oldText: string, newText: string): Array<{ kind: 'same' | 'del' | 'add'; line: string }> {
  const a = (oldText || '').split('\n');
  const b = (newText || '').split('\n');
  // Bounded LCS diff for instant browser rendering on typical docs
  if (a.length * b.length > 160_000) {
    return [
      ...a.slice(0, 200).map((line) => ({ kind: 'del' as const, line })),
      ...b.slice(0, 200).map((line) => ({ kind: 'add' as const, line })),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: Array<{ kind: 'same' | 'del' | 'add'; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', line: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'del', line: a[i]! });
      i++;
    } else {
      out.push({ kind: 'add', line: b[j]! });
      j++;
    }
  }
  while (i < m) out.push({ kind: 'del', line: a[i++]! });
  while (j < n) out.push({ kind: 'add', line: b[j++]! });
  return out;
}

export function DocsView({
  initialDocId,
  currentUserId,
  isActive = true,
  realtimeTick = 0,
  lastRealtimeEvent = null,
  onNavigate,
  onToast,
}: {
  initialDocId?: string;
  currentUserId?: string;
  isActive?: boolean;
  realtimeTick?: number;
  lastRealtimeEvent?: { topic: string; payload: unknown; seq: number } | null;
  onNavigate?: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, locale, isEn, localizeText } = useI18n();
  const [spaces, setSpaces] = useState<DocSpace[]>(
    () =>
      readHotCache<{ spaces: DocSpace[]; docs: DocRecord[] }>('docs:workspace', currentUserId)
        ?.spaces ?? []
  );
  const [activeSpaceId, setActiveSpaceId] = useState<string>('');
  const [docs, setDocs] = useState<DocRecord[]>(
    () =>
      readHotCache<{ spaces: DocSpace[]; docs: DocRecord[] }>('docs:workspace', currentUserId)
        ?.docs ?? []
  );
  const [externalSharedDocs, setExternalSharedDocs] = useState<
    Array<{
      id: string;
      title: string;
      docType: DocType;
      originWorkspaceId: string;
      accessLevel: 'view' | 'edit';
      projectName?: string;
      grantedByName: string;
      updatedAt: string;
    }>
  >([]);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 220);
  const [starredOnly, setStarredOnly] = useState(false);
  const workspaceLoadSeqRef = useRef(0);
  const docDetailSeqRef = useRef(0);
  const [diffRevision, setDiffRevision] = useState<DocRevision | null>(null);
  const [confirmRestoreRev, setConfirmRestoreRev] = useState<DocRevision | null>(null);
  const [confirmDeleteDocOpen, setConfirmDeleteDocOpen] = useState(false);
  const [pendingSwitchDocId, setPendingSwitchDocId] = useState<string | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const [activeDoc, setActiveDoc] = useState<DocRecord | null>(null);
  const [revisions, setRevisions] = useState<DocRevision[]>([]);
  const [comments, setComments] = useState<DocComment[]>([]);
  const [collaborators, setCollaborators] = useState<CollaboratorInfo[]>([]);
  const [docCreator, setDocCreator] = useState<DocCreatorInfo | null>(null);
  const [docContributors, setDocContributors] = useState<DocContributorInfo[]>([]);
  const [totalRevisions, setTotalRevisions] = useState<number>(1);
  const [docStats, setDocStats] = useState<DocStatsInfo | null>(null);
  const [liveSyncNotice, setLiveSyncNotice] = useState<string>('');

  // Editable states
  const [editTitle, setEditTitle] = useState('');
  const [editHtml, setEditHtml] = useState('');
  const [editMd, setEditMd] = useState('');
  const [editWorkbook, setEditWorkbook] = useState<SpreadsheetWorkbook>({
    sheets: [{ name: 'Sheet1', rows: [['']] }],
    activeSheet: 0,
  });
  const [remoteVersionTick, setRemoteVersionTick] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [changeSummary, setChangeSummary] = useState('');
  const [versionConflict, setVersionConflict] = useState<{
    docId: string;
    expectedVersion: number;
    currentVersion: number;
    updatedByName: string;
    updatedAt: string;
  } | null>(null);

  // Side drawers & modals
  const [rightDrawer, setRightDrawer] = useState<'none' | 'comments' | 'history' | 'links'>('none');
  const [docUri, setDocUri] = useState<string>('');
  const [linkedEntities, setLinkedEntities] = useState<
    Array<{
      id: string;
      relation: string;
      fromUri: string;
      toUri: string;
      label?: string;
      preview?: { title: string; subtitle?: string; badge?: string; icon?: string; route?: string };
    }>
  >([]);
  const [docTemplates, setDocTemplates] = useState<
    Array<{ id: string; name: string; nameEn: string; category: string; description: string }>
  >([]);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [quickActionBusy, setQuickActionBusy] = useState<'task' | 'event' | null>(null);
  const [showNewMenu, setShowNewMenu] = useState(false);
  const [newDocType, setNewDocType] = useState<'richtext' | 'sheet'>('richtext');
  const [newDocParentId, setNewDocParentId] = useState<string | null>(null);
  const [newDocTitle, setNewDocTitle] = useState('');
  const [showNewSpace, setShowNewSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [desktopTreeOpen, setDesktopTreeOpen] = useState(true);

  // Comments input
  const [commentAnchor, setCommentAnchor] = useState('');
  const [commentText, setCommentText] = useState('');

  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [dragDocId, setDragDocId] = useState<string | null>(null);
  const [dragOverDocId, setDragOverDocId] = useState<string | null>(null);
  const [showSubDocsBar, setShowSubDocsBar] = useState(true);
  const [mobileShowTree, setMobileShowTree] = useState(true);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importParentIdRef = useRef<string | null>(null);
  const livePatchTimerRef = useRef<number | null>(null);
  const editSourceRef = useRef<'html' | 'markdown'>('html');
  const [showPdfExtractedText, setShowPdfExtractedText] = useState(false);

  const applyDocPayload = (
    payload: {
      doc: DocRecord;
      docUri?: string;
      linkedEntities?: Array<{
        id: string;
        relation: string;
        fromUri: string;
        toUri: string;
        label?: string;
        preview?: { title: string; subtitle?: string; badge?: string; icon?: string; route?: string };
      }>;
      revisions: DocRevision[];
      comments: DocComment[];
      collaborators: CollaboratorInfo[];
      creator?: DocCreatorInfo;
      contributors?: DocContributorInfo[];
      totalRevisions?: number;
      stats?: DocStatsInfo;
    },
    opts?: { preserveEdits?: boolean }
  ) => {
    const d = payload.doc;
    setActiveDoc(d);
    setDocUri(payload.docUri ?? '');
    setLinkedEntities(payload.linkedEntities ?? []);
    setRevisions(payload.revisions);
    setComments(payload.comments ?? []);
    setCollaborators(payload.collaborators ?? []);
    setDocCreator(payload.creator ?? null);
    setDocContributors(payload.contributors ?? []);
    setTotalRevisions(payload.totalRevisions ?? payload.revisions.length ?? d.version);
    setDocStats(payload.stats ?? null);
    if (!opts?.preserveEdits) {
      setEditTitle(d.title);
      const shouldReRender =
        d.docType === 'richtext' &&
        Boolean(d.contentMd?.trim()) &&
        (!d.contentHtml?.trim() || needsMarkdownReRender(d.contentMd, d.contentHtml));
      const initialHtml = shouldReRender ? markdownToHtml(d.contentMd) : d.contentHtml ?? '';
      setEditHtml(initialHtml);
      setEditMd(d.contentMd ?? '');
      editSourceRef.current = shouldReRender || !d.contentHtml?.trim() ? 'markdown' : 'html';
      if (d.docType === 'sheet' && d.contentJson && typeof d.contentJson === 'object') {
        setEditWorkbook(d.contentJson as SpreadsheetWorkbook);
      }
      setRemoteVersionTick((t) => t + 1);
      setDirty(false);
      setVersionConflict(null);
      setChangeSummary('');
      setShowPdfExtractedText(false);
    }
    setCommentAnchor(d.docType === 'pdf' ? l('第 1 页', 'Page 1') : '');
    setMobileShowTree(false);
  };

  const loadDocDetail = async (docId: string) => {
    const seq = ++docDetailSeqRef.current;
    type DocDetailPayload = {
      doc: DocRecord;
      docUri?: string;
      linkedEntities?: Array<{
        id: string;
        relation: string;
        fromUri: string;
        toUri: string;
        label?: string;
        preview?: { title: string; subtitle?: string; badge?: string; icon?: string; route?: string };
      }>;
      revisions: DocRevision[];
      comments: DocComment[];
      collaborators: CollaboratorInfo[];
      creator?: DocCreatorInfo;
      contributors?: DocContributorInfo[];
      totalRevisions?: number;
      stats?: DocStatsInfo;
    };
    const cached =
      readMemoryCache<DocDetailPayload>(`docs:detail:${docId}`, currentUserId) ??
      (await readPersistentCache<DocDetailPayload>(`docs:detail:${docId}`, currentUserId));
    if (docDetailSeqRef.current !== seq) return;
    if (cached) {
      applyDocPayload(cached);
    }

    try {
      const res = await invokePluginAction<DocDetailPayload>('official.docs', 'get_doc', { docId });
      writePersistentCache(`docs:detail:${docId}`, res.result, currentUserId);
      if (docDetailSeqRef.current !== seq) return;
      const isSameUnchangedVersion =
        cached &&
        cached.doc.id === res.result.doc.id &&
        cached.doc.version === res.result.doc.version &&
        cached.doc.updatedAt === res.result.doc.updatedAt;
      applyDocPayload(res.result, { preserveEdits: Boolean(isSameUnchangedVersion) });
    } catch (err) {
      if (docDetailSeqRef.current === seq && !cached) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    }
  };

  const loadWorkspace = async (spaceOverride?: string, queryOverride?: string, starredOverride?: boolean) => {
    const sp = spaceOverride !== undefined ? spaceOverride : activeSpaceId;
    const q = queryOverride !== undefined ? queryOverride : debouncedSearchQuery;
    const starOnly = starredOverride !== undefined ? starredOverride : starredOnly;
    const seq = ++workspaceLoadSeqRef.current;
    try {
      const [spRes, docRes, extRes] = await Promise.all([
        invokePluginAction<{ spaces: DocSpace[] }>('official.docs', 'list_spaces'),
        invokePluginAction<{ docs: DocRecord[] }>('official.docs', 'list_docs', {
          spaceId: sp || undefined,
          query: q || undefined,
          starredOnly: starOnly || undefined,
        }),
        invokePluginAction<{
          docs: Array<{
            id: string;
            title: string;
            docType: DocType;
            originWorkspaceId: string;
            accessLevel: 'view' | 'edit';
            grantedByName: string;
            updatedAt: string;
          }>;
        }>('official.docs', 'list_shared_with_me_external').catch(() => null),
      ]);
      if (workspaceLoadSeqRef.current !== seq) return;
      setSpaces(spRes.result.spaces);
      setDocs(docRes.result.docs);
      if (extRes?.result?.docs) {
        setExternalSharedDocs(extRes.result.docs);
      }
      if (!sp && !q && !starOnly) {
        writeHotCache(
          'docs:workspace',
          { spaces: spRes.result.spaces, docs: docRes.result.docs },
          currentUserId
        );
      }

      if (!activeDoc && docRes.result.docs.length > 0) {
        const target = initialDocId
          ? docRes.result.docs.find((d) => d.id === initialDocId) ?? docRes.result.docs[0]!
          : docRes.result.docs[0]!;
        void loadDocDetail(target.id);
      }
    } catch (err) {
      if (workspaceLoadSeqRef.current !== seq) return;
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    void loadWorkspace(activeSpaceId, debouncedSearchQuery, starredOnly);
  }, [activeSpaceId, debouncedSearchQuery, starredOnly]);

  useEffect(() => {
    if (!showExportMenu) return;
    const onDown = (ev: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(ev.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setShowExportMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showExportMenu]);

  const requestOpenDoc = (docId: string) => {
    if (activeDoc?.id === docId) {
      // Cancel any in-flight switch to another doc (A -> B -> A fast-switch race!)
      docDetailSeqRef.current += 1;
      return;
    }
    if (dirty) {
      setPendingSwitchDocId(docId);
      return;
    }
    void loadDocDetail(docId);
  };

  const handleToggleStar = async (docId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      const res = await invokePluginAction<{ docId: string; starred: boolean }>('official.docs', 'toggle_star', {
        docId,
      });
      setDocs((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, starred: res.result.starred } : d))
      );
      if (activeDoc?.id === docId) {
        setActiveDoc((prev) => (prev ? { ...prev, starred: res.result.starred } : prev));
      }
      onToast(res.result.starred ? l('已收藏该文档', 'Starred document') : l('已取消收藏', 'Unstarred document'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await invokePluginAction('official.docs', 'delete_comment', { commentId });
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      onToast(l('已删除批注', 'Comment deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    if (initialDocId) void loadDocDetail(initialDocId);
  }, [initialDocId]);

  // Real-time collaborator presence heartbeat (paused automatically when Docs tab is hidden)
  useEffect(() => {
    if (!isActive || !activeDoc?.id) return;
    const docId = activeDoc.id;
    const beat = () => {
      void invokePluginAction<{ collaborators: CollaboratorInfo[] }>(
        'official.docs',
        'presence_heartbeat',
        { docId, mode: dirty ? 'editing' : 'viewing' }
      )
        .then((r) => setCollaborators(r.result.collaborators ?? []))
        .catch(() => {});
    };
    beat();
    const timer = window.setInterval(beat, 15_000);
    return () => {
      window.clearInterval(timer);
      void invokePluginAction('official.docs', 'presence_leave', { docId }).catch(() => {});
    };
  }, [isActive, activeDoc?.id, dirty]);

  // Handle incoming real-time collaboration WebSocket events!
  useEffect(() => {
    if (!lastRealtimeEvent || !activeDoc) return;
    const { topic, payload } = lastRealtimeEvent;
    const data = payload as Record<string, unknown> | null;
    if (!data) return;

    if (topic === 'docs.presence' && data.docId === activeDoc.id) {
      setCollaborators((data.collaborators as CollaboratorInfo[]) ?? []);
    } else if (
      topic === 'docs.live_patch' &&
      data.docId === activeDoc.id &&
      data.senderId !== currentUserId
    ) {
      const senderName = String(data.senderName ?? l('协作者', 'Collaborator'));
      setLiveSyncNotice(l(`🟢 ${senderName} 正在实时协同编辑`, `🟢 ${senderName} is editing live`));
      window.setTimeout(() => setLiveSyncNotice(''), 3500);

      if (data.patchType === 'richtext') {
        if (typeof data.title === 'string') setEditTitle(data.title);
        if (typeof data.contentHtml === 'string') setEditHtml(data.contentHtml);
        if (typeof data.contentMd === 'string') setEditMd(data.contentMd);
        setRemoteVersionTick((t) => t + 1);
      } else if (data.patchType === 'sheet_snapshot' && data.workbook && typeof data.workbook === 'object') {
        setEditWorkbook(data.workbook as SpreadsheetWorkbook);
        setRemoteVersionTick((t) => t + 1);
      } else if (data.patchType === 'sheet_cell') {
        const sIdx = Number(data.sheetIndex ?? 0);
        const r = Number(data.row ?? 0);
        const c = Number(data.col ?? 0);
        const val = String(data.value ?? '');
        setEditWorkbook((prev) => ({
          ...prev,
          univerSnapshot: undefined,
          sheets: prev.sheets.map((sh, idx) =>
            idx !== sIdx
              ? sh
              : {
                  ...sh,
                  rows: sh.rows.map((row, rIdx) => {
                    if (rIdx !== r) return row;
                    const copy = [...row];
                    copy[c] = val;
                    return copy;
                  }),
                }
          ),
        }));
        setRemoteVersionTick((t) => t + 1);
      }
    } else if (topic === 'docs.comment' && data.docId === activeDoc.id) {
      void invokePluginAction<{ comments: DocComment[] }>('official.docs', 'list_comments', {
        docId: activeDoc.id,
      })
        .then((r) => setComments(r.result.comments ?? []))
        .catch(() => {});
    } else if (topic === 'docs.updated') {
      void loadWorkspace();
    }
  }, [lastRealtimeEvent, realtimeTick]);

  // Debounced live patch broadcaster for RichText
  const scheduleRichTextBroadcast = (next: { html?: string; markdown?: string }) => {
    if (!activeDoc) return;
    if (livePatchTimerRef.current) window.clearTimeout(livePatchTimerRef.current);
    livePatchTimerRef.current = window.setTimeout(() => {
      void invokePluginAction('official.docs', 'broadcast_live_patch', {
        docId: activeDoc.id,
        patchType: 'richtext',
        title: editTitle,
        contentHtml: next.html,
        contentMd: next.markdown,
      }).catch(() => {});
    }, 350);
  };

  const handleSave = async (opts?: { forceOverwrite?: boolean }) => {
    if (!activeDoc) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        docId: activeDoc.id,
        title: editTitle.trim(),
        changeSummary: changeSummary.trim() || l('在线协同编辑保存', 'Saved online edit'),
        expectedVersion: activeDoc.version,
        forceOverwrite: Boolean(opts?.forceOverwrite),
      };
      if (activeDoc.docType === 'sheet') {
        payload.contentJson = editWorkbook;
      } else if (activeDoc.docType === 'richtext') {
        payload.preferredSource = editSourceRef.current;
        if (editSourceRef.current === 'markdown') {
          payload.contentMd = editMd;
          payload.contentHtml = markdownToHtml(editMd);
        } else {
          payload.contentHtml = editHtml;
          if (editMd) payload.contentMd = editMd;
        }
      }

      const res = await invokePluginAction<{
        doc: DocRecord;
        revisions: DocRevision[];
        creator?: DocCreatorInfo;
        contributors?: DocContributorInfo[];
        totalRevisions?: number;
        stats?: DocStatsInfo;
      }>(
        'official.docs',
        'update_doc',
        payload
      );
      setActiveDoc(res.result.doc);
      setRevisions(res.result.revisions);
      if (res.result.creator) setDocCreator(res.result.creator);
      if (res.result.contributors) setDocContributors(res.result.contributors);
      if (typeof res.result.totalRevisions === 'number') setTotalRevisions(res.result.totalRevisions);
      if (res.result.stats) setDocStats(res.result.stats);
      setEditMd(res.result.doc.contentMd);
      setEditHtml(res.result.doc.contentHtml ?? editHtml);
      setDirty(false);
      setVersionConflict(null);
      setChangeSummary('');
      await loadWorkspace();
      onToast(
        l(
          `已保存至 v${res.result.doc.version}（历史快照已归档）`,
          `Saved v${res.result.doc.version} (revision archived)`
        )
      );
    } catch (err) {
      const e = err as Error & {
        status?: number;
        conflict?: {
          docId?: string;
          expectedVersion?: number;
          currentVersion?: number;
          updatedByName?: string;
          updatedAt?: string;
        };
      };
      if (e.status === 409 && e.conflict?.currentVersion) {
        setVersionConflict({
          docId: e.conflict.docId || activeDoc.id,
          expectedVersion: Number(e.conflict.expectedVersion ?? activeDoc.version),
          currentVersion: Number(e.conflict.currentVersion),
          updatedByName: e.conflict.updatedByName || l('其他协作者', 'Another collaborator'),
          updatedAt: e.conflict.updatedAt || '',
        });
      }
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDocTitle.trim()) return;
    try {
      const parentDoc = newDocParentId ? docs.find((d) => d.id === newDocParentId) : undefined;
      const targetSpace = parentDoc?.spaceId || activeSpaceId || spaces[0]?.id || 'spc_eng';
      const res = await invokePluginAction<{ doc: DocRecord }>('official.docs', 'create_doc', {
        spaceId: targetSpace,
        parentId: newDocParentId || undefined,
        docType: newDocType,
        title: newDocTitle.trim(),
      });
      if (newDocParentId) {
        setCollapsedIds((prev) => {
          const next = new Set(prev);
          next.delete(newDocParentId);
          return next;
        });
      }
      setNewDocTitle('');
      setNewDocParentId(null);
      setShowNewMenu(false);
      await loadWorkspace();
      await loadDocDetail(res.result.doc.id);
      const createdTitle = localizeText(res.result.doc.title);
      onToast(
        newDocType === 'sheet'
          ? l(`已创建在线表格「${createdTitle}」`, `Created spreadsheet "${createdTitle}"`)
          : l(`已创建协同文档「${createdTitle}」`, `Created document "${createdTitle}"`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const buf = await file.arrayBuffer();
      const dataBase64 = arrayBufferToBase64(buf);
      const targetParentId = importParentIdRef.current ?? newDocParentId ?? null;
      const parentDoc = targetParentId ? docs.find((d) => d.id === targetParentId) : undefined;
      const targetSpace = parentDoc?.spaceId || activeSpaceId || spaces[0]?.id || 'spc_eng';
      const res = await invokePluginAction<{ doc: DocRecord }>('official.docs', 'import_file', {
        spaceId: targetSpace,
        parentId: targetParentId || undefined,
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64,
      });
      if (targetParentId) {
        setCollapsedIds((prev) => {
          const next = new Set(prev);
          next.delete(targetParentId);
          return next;
        });
      }
      setNewDocParentId(null);
      setShowNewMenu(false);
      await loadWorkspace();
      await loadDocDetail(res.result.doc.id);
      onToast(
        parentDoc
          ? l(
              `已导入「${file.name}」到「${localizeText(parentDoc.title)}」下！`,
              `Imported "${file.name}" under "${localizeText(parentDoc.title)}"!`
            )
          : l(`已导入「${file.name}」！`, `Imported "${file.name}"!`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setImporting(false);
      importParentIdRef.current = null;
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleMoveDoc = async (docId: string, nextParentId: string | null) => {
    if (!docId || docId === nextParentId) return;
    try {
      await invokePluginAction('official.docs', 'move_doc', {
        docId,
        parentId: nextParentId,
      });
      if (nextParentId) {
        setCollapsedIds((prev) => {
          const next = new Set(prev);
          next.delete(nextParentId);
          return next;
        });
      }
      await loadWorkspace();
      if (activeDoc?.id === docId) {
        await loadDocDetail(docId);
      }
      const targetTitle = nextParentId ? docs.find((d) => d.id === nextParentId)?.title : null;
      const localizedTarget = targetTitle ? localizeText(targetTitle) : null;
      onToast(
        localizedTarget
          ? l(`已移动为「${localizedTarget}」的子文档`, `Moved under "${localizedTarget}"`)
          : l('已移至顶层目录', 'Moved to root level')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const openCreateChildMenu = (parentId: string) => {
    setNewDocParentId(parentId);
    setShowNewMenu(true);
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      next.delete(parentId);
      return next;
    });
  };

  const toggleCollapseNode = (docId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const handleUploadDocImage = async (file: File): Promise<string> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const dataBase64 = btoa(binary);
    const uploaded = await apiRequest<{
      file: { id: string; filename: string; mimeType: string; sizeBytes: number };
    }>('/api/storage/upload', {
      method: 'POST',
      body: {
        filename: file.name,
        mimeType: file.type || 'image/png',
        dataBase64,
      },
    });
    return `/api/storage/files/${uploaded.file.id}`;
  };

  const handleExport = async (format: 'docx' | 'xlsx' | 'csv' | 'tsv' | 'md' | 'html' | 'pdf_source') => {
    if (!activeDoc) return;
    setShowExportMenu(false);
    try {
      // Save unsaved changes before export so exported Office file is 100% up-to-date
      if (dirty) await handleSave();
      const res = await invokePluginAction<{
        filename: string;
        mimeType: string;
        dataBase64: string;
      }>('official.docs', 'export_file', { docId: activeDoc.id, format });
      downloadBase64File(res.result.filename, res.result.mimeType, res.result.dataBase64);
      onToast(l(`已导出标准文件：${res.result.filename}`, `Exported file: ${res.result.filename}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handlePrintPdf = () => {
    if (!activeDoc) return;
    setShowExportMenu(false);
    const win = window.open('', '_blank', 'width=900,height=720');
    if (!win) {
      onToast(l('请允许浏览器弹出打印窗口以导出 PDF', 'Please allow pop-ups to print/export PDF'), 'error');
      return;
    }
    const printTitle = escapeHtml(dirty ? editTitle : localizeText(activeDoc.title));
    const printBody =
      editSourceRef.current === 'markdown'
        ? markdownToHtml(editMd)
        : sanitizeDocHtml(editHtml || markdownToHtml(editMd));
    win.document.write(`<!doctype html><html><head><meta charset="utf-8" /><title>${printTitle}</title>
      <style>
        body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #0f172a; padding: 36px 48px; line-height: 1.75; max-width: 840px; margin: 0 auto; font-size: 14px; }
        h1 { font-size: 24px; border-bottom: 1px solid #cbd5e1; padding-bottom: 8px; }
        h2 { font-size: 19px; margin-top: 24px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
        h3 { font-size: 16px; margin-top: 18px; }
        h4, h5, h6 { font-size: 14px; margin-top: 14px; }
        a { color: #4f46e5; text-decoration: underline; }
        img { max-width: 100%; height: auto; border-radius: 6px; }
        ul.doc-task-list { list-style: none; padding-left: 6px; }
        li.doc-task-item { display: flex; align-items: flex-start; gap: 6px; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }
        th { background: #f1f5f9; }
        blockquote { border-left: 3px solid #6366f1; background: #f8fafc; padding: 8px 14px; margin: 12px 0; }
        blockquote.doc-callout-warning { border-left-color: #f59e0b; background: #fffbeb; }
        blockquote.doc-callout-caution { border-left-color: #ef4444; background: #fef2f2; }
        blockquote.doc-callout-tip { border-left-color: #10b981; background: #ecfdf5; }
        .doc-callout-title { font-weight: 700; margin: 0 0 4px; }
        pre { background: #f1f5f9; padding: 12px; border-radius: 6px; overflow: auto; font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
        code { background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-family: ui-monospace, Menlo, monospace; font-size: 0.9em; }
        pre code { background: transparent; padding: 0; }
        mark { background: #fef08a; padding: 0 3px; }
        hr { border: none; border-top: 1px solid #cbd5e1; margin: 18px 0; }
      </style></head><body><h1>${printTitle}</h1>${printBody}</body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSpaceName.trim()) return;
    try {
      const res = await invokePluginAction<{ space: DocSpace }>('official.docs', 'create_space', {
        name: newSpaceName.trim(),
      });
      setNewSpaceName('');
      setShowNewSpace(false);
      setActiveSpaceId(res.result.space.id);
      await loadWorkspace(res.result.space.id);
      onToast(
        l(`已创建知识库空间「${res.result.space.name}」`, `Created space "${res.result.space.name}"`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDoc || !commentText.trim()) return;
    try {
      const res = await invokePluginAction<{ comment: DocComment }>('official.docs', 'add_comment', {
        docId: activeDoc.id,
        anchor: commentAnchor.trim() || undefined,
        content: commentText.trim(),
      });
      setComments((prev) => [...prev, res.result.comment]);
      setCommentText('');
      onToast(l('已添加协作批注', 'Comment added'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleResolve = async (c: DocComment) => {
    try {
      const res = await invokePluginAction<{ comment: DocComment }>(
        'official.docs',
        'toggle_resolve_comment',
        { commentId: c.id, resolved: !c.resolved }
      );
      setComments((prev) => prev.map((item) => (item.id === c.id ? res.result.comment : item)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const executeRestoreRevision = async (rev: DocRevision) => {
    if (!activeDoc) return;
    try {
      const res = await invokePluginAction<{ doc: DocRecord; revisions: DocRevision[] }>(
        'official.docs',
        'restore_revision',
        { docId: activeDoc.id, revisionId: rev.id }
      );
      setConfirmRestoreRev(null);
      setDiffRevision(null);
      await loadDocDetail(res.result.doc.id);
      await loadWorkspace();
      onToast(
        l(
          `已回滚至 v${rev.version}（新版本 v${res.result.doc.version}）`,
          `Restored to v${rev.version} (new version v${res.result.doc.version})`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRestore = (rev: DocRevision) => {
    setConfirmRestoreRev(rev);
  };

  const executeDeleteDoc = async () => {
    if (!activeDoc) return;
    try {
      await invokePluginAction('official.docs', 'delete_doc', { docId: activeDoc.id });
      setConfirmDeleteDocOpen(false);
      setActiveDoc(null);
      setDirty(false);
      setRevisions([]);
      setComments([]);
      await loadWorkspace();
      onToast(l('已删除文档', 'Document deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteDoc = () => {
    if (!activeDoc) return;
    setConfirmDeleteDocOpen(true);
  };

  // Build collapsible nested document-directory tree (every doc can contain child docs)
  const { docsById, childrenByParent, treeRows } = useMemo(() => {
    const byId = new Map(docs.map((d) => [d.id, d]));
    const childrenMap = new Map<string | null, DocRecord[]>();
    for (const d of docs) {
      const pKey = d.parentId && byId.has(d.parentId) ? d.parentId : null;
      const list = childrenMap.get(pKey) ?? [];
      list.push(d);
      childrenMap.set(pKey, list);
    }
    const ordered: Array<{ doc: DocRecord; depth: number; childCount: number; isCollapsed: boolean }> = [];
    const seen = new Set<string>();
    const walk = (parentId: string | null, depth: number) => {
      for (const item of childrenMap.get(parentId) ?? []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const childCount = (childrenMap.get(item.id) ?? []).length;
        const isCollapsed = collapsedIds.has(item.id);
        ordered.push({ doc: item, depth, childCount, isCollapsed });
        if (!isCollapsed && depth < 12) {
          walk(item.id, depth + 1);
        }
      }
    };
    walk(null, 0);
    return { docsById: byId, childrenByParent: childrenMap, treeRows: ordered };
  }, [docs, collapsedIds]);

  const activeBreadcrumbs = useMemo(() => {
    if (!activeDoc) return [];
    const chain: DocRecord[] = [];
    let cur: DocRecord | undefined = docsById.get(activeDoc.id) ?? activeDoc;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? docsById.get(cur.parentId) : undefined;
    }
    return chain;
  }, [activeDoc, docsById]);

  const activeChildren = useMemo(
    () => (activeDoc ? childrenByParent.get(activeDoc.id) ?? [] : []),
    [activeDoc, childrenByParent]
  );

  const activeSpaceName = useMemo(
    () => localizeText(spaces.find((s) => s.id === activeDoc?.spaceId)?.name ?? ''),
    [spaces, activeDoc?.spaceId, localizeText]
  );

  const newDocParentObj = newDocParentId ? docsById.get(newDocParentId) : undefined;

  useEffect(() => {
    void invokePluginAction<{
      templates: Array<{ id: string; name: string; nameEn: string; category: string; description: string }>;
    }>('official.docs', 'list_doc_templates')
      .then((res) => setDocTemplates(res.result.templates ?? []))
      .catch(() => {});
  }, []);

  const handleCreateFromTemplate = async (templateId: string) => {
    try {
      const res = await invokePluginAction<{ doc: DocRecord }>('official.docs', 'create_from_template', {
        templateId,
        spaceId: activeSpaceId || spaces[0]?.id,
        parentId: newDocParentId,
      });
      setShowTemplatePicker(false);
      setShowNewMenu(false);
      setNewDocParentId(null);
      await loadWorkspace(activeSpaceId, searchQuery);
      await loadDocDetail(res.result.doc.id);
      const tplDocTitle = localizeText(res.result.doc.title);
      onToast(l(`已从模板创建「${tplDocTitle}」`, `Created "${tplDocTitle}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSpawnTaskFromDoc = async () => {
    if (!activeDoc) return;
    setQuickActionBusy('task');
    try {
      const docDisplayTitle = dirty ? editTitle : localizeText(activeDoc.title);
      const title = l(`跟进文档：${docDisplayTitle}`, `Follow up on doc: ${docDisplayTitle}`);
      await invokePluginAction('official.tasks', 'create_task', {
        title,
        description: l(
          `由知识库文档「${docDisplayTitle}」一键派发。`,
          `Created from Knowledge Base doc "${docDisplayTitle}".`
        ),
        priority: 'p1',
        sourceUri: docUri || undefined,
      });
      await loadDocDetail(activeDoc.id);
      onToast(l('已创建关联待办任务并建立双向溯源', 'Linked task created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setQuickActionBusy(null);
    }
  };

  const handleSpawnEventFromDoc = async () => {
    if (!activeDoc) return;
    setQuickActionBusy('event');
    try {
      const startAt = new Date(Date.now() + 3600_000).toISOString();
      const endAt = new Date(Date.now() + 7200_000).toISOString();
      const docDisplayTitle = dirty ? editTitle : localizeText(activeDoc.title);
      await invokePluginAction('official.calendar', 'create_event', {
        title: l(`文档评审：${docDisplayTitle}`, `Doc Review: ${docDisplayTitle}`),
        description: l(
          `围绕知识库文档「${docDisplayTitle}」进行评审讨论。`,
          `Review and discussion for Knowledge Base doc "${docDisplayTitle}".`
        ),
        startAt,
        endAt,
        sourceUri: docUri || undefined,
      });
      await loadDocDetail(activeDoc.id);
      onToast(l('已创建关联评审日程并建立双向溯源', 'Linked calendar event created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setQuickActionBusy(null);
    }
  };

  const openCommentsCount = comments.filter((c) => !c.resolved).length;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Hidden multi-format Office/PDF file importer */}
      <input
        ref={importInputRef}
        type="file"
        accept=".docx,.xlsx,.csv,.tsv,.pdf,.md,.markdown,.txt,.html,.htm"
        className="hidden"
        onChange={(e) => void handleImportFile(e)}
      />

      {/* Left Knowledge Base Directory Sidebar (Responsive & Collapsible) */}
      <aside
        className={`${
          mobileShowTree || !activeDoc ? 'flex w-full' : 'hidden'
        } ${
          desktopTreeOpen ? 'md:flex md:w-60 xl:w-68' : 'md:hidden'
        } border-r border-slate-800 bg-slate-900/55 flex-col shrink-0 min-w-0`}
      >
        <div className="p-3 border-b border-slate-800 flex items-center justify-between gap-1.5 min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-white min-w-0">
            <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
            <span className="truncate">{l('知识库', 'Docs')}</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => setShowNewSpace((v) => !v)}
              title={l('新建知识空间', 'New Space')}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              disabled={importing}
              onClick={() => importInputRef.current?.click()}
              title={l('导入 Word(.docx) / Excel(.xlsx,.csv) / PDF / Markdown', 'Import Word (.docx), Excel (.xlsx/.csv), PDF, or Markdown')}
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/30 text-[11px] font-medium text-emerald-300 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-3 h-3 shrink-0" /> {importing ? l('导入中', 'Importing') : l('导入', 'Import')}
            </button>
            <button
              onClick={() => {
                setNewDocParentId(null);
                setShowNewMenu((v) => !v);
              }}
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-[11px] font-medium text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3 h-3 shrink-0" /> {l('新建', 'New')}
            </button>
          </div>
        </div>

        {/* Create New Space Drawer */}
        {showNewSpace && (
          <form onSubmit={handleCreateSpace} className="p-3 border-b border-slate-800 bg-slate-950/70 space-y-2">
            <input
              required
              value={newSpaceName}
              onChange={(e) => setNewSpaceName(e.target.value)}
              placeholder={l('输入知识库空间名称...', 'Enter space name...')}
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
            />
            <button
              type="submit"
              className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
            >
              {l('创建知识空间', 'Create Space')}
            </button>
          </form>
        )}

        {/* Create New Multi-Format Document Drawer */}
        {showNewMenu && (
          <form onSubmit={handleCreateDoc} className="p-3 border-b border-slate-800 bg-slate-950/80 space-y-2.5">
            <div className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
              {newDocParentObj ? (
                <span className="inline-flex items-center gap-1 text-indigo-300 font-medium truncate">
                  <CornerDownRight className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {l(
                      `在「${localizeText(newDocParentObj.title)}」下新建子文档`,
                      `Child of "${localizeText(newDocParentObj.title)}"`
                    )}
                  </span>
                </span>
              ) : (
                <span>{l('新建顶层文档 / 表格：', 'New root document / sheet:')}</span>
              )}
              <button
                type="button"
                onClick={() => {
                  if (newDocParentId) setNewDocParentId(null);
                  else setShowNewMenu(false);
                }}
                className="text-slate-400 hover:text-white cursor-pointer shrink-0"
                title={newDocParentId ? l('切换为顶层文档', 'Switch to root') : l('关闭', 'Close')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setNewDocType('richtext')}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs border cursor-pointer ${
                  newDocType === 'richtext'
                    ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200 font-semibold'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                <FileText className="w-3.5 h-3.5" /> {l('协同文档', 'Document')}
              </button>
              <button
                type="button"
                onClick={() => setNewDocType('sheet')}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs border cursor-pointer ${
                  newDocType === 'sheet'
                    ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 font-semibold'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" /> {l('在线表格', 'Spreadsheet')}
              </button>
            </div>
            <input
              required
              autoFocus
              value={newDocTitle}
              onChange={(e) => setNewDocTitle(e.target.value)}
              placeholder={
                newDocType === 'sheet'
                  ? l('表格名称（如：月度采购台账）', 'Spreadsheet title...')
                  : newDocParentObj
                    ? l('输入子文档标题...', 'Child document title...')
                    : l('文档标题...', 'Document title...')
              }
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
            />
            <div className="flex gap-1.5">
              <button
                type="submit"
                className="flex-1 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
              >
                {l('立即创建', 'Create')}
              </button>
              <button
                type="button"
                onClick={() => {
                  importParentIdRef.current = newDocParentId;
                  importInputRef.current?.click();
                }}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {newDocParentObj ? l('导入为子文档', 'Import Child') : l('上传 PDF/Office', 'Import File')}
              </button>
            </div>
            {docTemplates.length > 0 && (
              <div className="pt-1 border-t border-slate-800/80 space-y-1.5">
                <button
                  type="button"
                  onClick={() => setShowTemplatePicker((v) => !v)}
                  className="w-full flex items-center justify-between text-[11px] text-indigo-300 hover:text-indigo-200 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="w-3 h-3" /> {l('从内置模板一键创建', 'Start from Template')} ({docTemplates.length})
                  </span>
                  <ChevronDown className={`w-3 h-3 transition ${showTemplatePicker ? 'rotate-180' : ''}`} />
                </button>
                {showTemplatePicker && (
                  <div className="grid grid-cols-1 gap-1 max-h-44 overflow-y-auto pr-0.5">
                    {docTemplates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => void handleCreateFromTemplate(tpl.id)}
                        className="text-left px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-indigo-600/20 border border-slate-800 hover:border-indigo-500/40 transition cursor-pointer"
                      >
                        <div className="text-[11px] font-semibold text-white">
                          {isEn && tpl.nameEn ? tpl.nameEn : tpl.name}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {localizeText(tpl.description)}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </form>
        )}

        {/* Search + Space Pills */}
        <div className="p-2.5 border-b border-slate-800 space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={l('搜文档、Excel 表格、PDF...', 'Search docs, sheets, PDFs...')}
              className="w-full pl-8 pr-6 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => {
                setStarredOnly(false);
                setActiveSpaceId('');
              }}
              className={`px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                activeSpaceId === '' && !starredOnly
                  ? 'bg-indigo-600 text-white keep-white'
                  : 'bg-slate-800/80 text-slate-400 hover:text-white'
              }`}
            >
              {l('全部', 'All')}
            </button>
            <button
              type="button"
              onClick={() => setStarredOnly((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                starredOnly
                  ? 'bg-amber-500/25 border border-amber-500/50 text-amber-200'
                  : 'bg-slate-800/80 text-slate-400 hover:text-amber-300'
              }`}
            >
              <Star className={`w-3 h-3 ${starredOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
              {l('收藏', 'Starred')}
            </button>
            {spaces.map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => {
                  setStarredOnly(false);
                  setActiveSpaceId(sp.id);
                }}
                className={`px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                  activeSpaceId === sp.id && !starredOnly
                    ? 'bg-indigo-600 text-white keep-white'
                    : 'bg-slate-800/80 text-slate-400 hover:text-white'
                }`}
              >
                {localizeText(sp.name)}
              </button>
            ))}
          </div>
        </div>

        {/* Multi-Level Collapsible Document-Directory Tree (Drag & Drop to Nest/Move) */}
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {/* Root Dropzone visible while dragging a nested document */}
          {dragDocId && docsById.get(dragDocId)?.parentId && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverDocId('__ROOT__');
              }}
              onDragLeave={() => setDragOverDocId((cur) => (cur === '__ROOT__' ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                const moving = dragDocId;
                setDragDocId(null);
                setDragOverDocId(null);
                if (moving) void handleMoveDoc(moving, null);
              }}
              className={`mb-1.5 px-2.5 py-1.5 rounded-lg border border-dashed text-[11px] text-center transition ${
                dragOverDocId === '__ROOT__'
                  ? 'border-indigo-400 bg-indigo-500/20 text-indigo-300 font-medium'
                  : 'border-slate-700 bg-slate-950/60 text-slate-400'
              }`}
            >
              {l('松开移至知识库顶层目录', 'Drop here to move to root')}
            </div>
          )}

          {treeRows.length === 0 && (
            <div className="text-center py-8 text-xs text-slate-500">
              {l('暂无文档，可新建协同文档 / 在线表格，或点击上方「导入」上传 Word/Excel/PDF', 'No documents yet. Create a doc/sheet or import Word/Excel/PDF above.')}
            </div>
          )}
          {treeRows.map(({ doc, depth, childCount, isCollapsed }) => {
            const isSelected = activeDoc?.id === doc.id;
            const isDropTarget = dragOverDocId === doc.id && dragDocId !== doc.id;
            return (
              <div
                key={doc.id}
                draggable
                onDragStart={(e) => {
                  setDragDocId(doc.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  setDragDocId(null);
                  setDragOverDocId(null);
                }}
                onDragOver={(e) => {
                  if (!dragDocId || dragDocId === doc.id) return;
                  e.preventDefault();
                  setDragOverDocId(doc.id);
                }}
                onDragLeave={() => setDragOverDocId((cur) => (cur === doc.id ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  const moving = dragDocId;
                  setDragDocId(null);
                  setDragOverDocId(null);
                  if (moving && moving !== doc.id) {
                    void handleMoveDoc(moving, doc.id);
                  }
                }}
                style={{ paddingLeft: `${depth * 14}px` }}
                className={`group flex items-center gap-0.5 rounded-lg transition ${
                  isDropTarget ? 'ring-2 ring-indigo-500 bg-indigo-500/15' : ''
                }`}
              >
                {/* Expand / Collapse Chevron */}
                <button
                  type="button"
                  onClick={() => childCount > 0 && toggleCollapseNode(doc.id)}
                  className={`w-5 h-5 flex items-center justify-center rounded shrink-0 ${
                    childCount > 0
                      ? 'text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer'
                      : 'text-transparent pointer-events-none'
                  }`}
                  title={childCount > 0 ? (isCollapsed ? l('展开子文档', 'Expand') : l('折叠子文档', 'Collapse')) : undefined}
                >
                  {childCount > 0 &&
                    (isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ))}
                </button>

                <button
                  onClick={() => requestOpenDoc(doc.id)}
                  className={`flex-1 min-w-0 text-left px-2 py-1.5 rounded-lg transition cursor-pointer flex items-center gap-2 ${
                    isSelected
                      ? 'bg-indigo-600/20 border border-indigo-500/40 text-white'
                      : 'hover:bg-slate-800/60 border border-transparent text-slate-300'
                  } ${depth > 0 ? 'border-l border-slate-700/70' : ''}`}
                >
                  <DocTypeIcon type={doc.docType} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate flex items-center gap-1.5">
                      <span className="truncate">{localizeText(doc.title)}</span>
                      {childCount > 0 && (
                        <span className="px-1 py-0.2 rounded bg-slate-800 text-[9px] font-mono text-slate-400 shrink-0">
                          {childCount}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono truncate">
                      v{doc.version} · {localizeText(doc.updatedByName)}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={(e) => void handleToggleStar(doc.id, e)}
                  title={doc.starred ? l('取消收藏', 'Unstar') : l('收藏文档', 'Star document')}
                  className={`p-1 rounded shrink-0 cursor-pointer transition ${
                    doc.starred
                      ? 'text-amber-400 opacity-100'
                      : 'text-slate-500 opacity-0 group-hover:opacity-100 hover:text-amber-300'
                  }`}
                >
                  <Star className={`w-3 h-3 ${doc.starred ? 'fill-amber-400' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => openCreateChildMenu(doc.id)}
                  title={l(
                    `在「${localizeText(doc.title)}」下新建子文档`,
                    `New child doc under "${localizeText(doc.title)}"`
                  )}
                  className={`p-1 rounded hover:bg-indigo-600/25 text-slate-400 hover:text-indigo-300 cursor-pointer shrink-0 transition ${
                    isSelected ? 'opacity-80 hover:opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          {externalSharedDocs.length > 0 && (
            <div className="pt-3 mt-2 border-t border-slate-800 space-y-1">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1">
                <Globe className="w-3 h-3" />
                {l(`外部共享给我 (${externalSharedDocs.length})`, `Shared Externally (${externalSharedDocs.length})`)}
              </div>
              {externalSharedDocs.map((ed) => {
                const isSelected = activeDoc?.id === ed.id;
                return (
                  <button
                    key={ed.id}
                    type="button"
                    onClick={() => void loadDocDetail(ed.id)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition cursor-pointer ${
                      isSelected
                        ? 'bg-amber-500/15 border border-amber-500/35 text-white'
                        : 'hover:bg-slate-800/70 text-slate-300'
                    }`}
                  >
                    <DocTypeIcon type={ed.docType} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 text-xs font-medium">
                        <span className="truncate">{localizeText(ed.title)}</span>
                        <span className="px-1 py-0.2 rounded bg-amber-500/20 text-[9px] text-amber-300 shrink-0">
                          {ed.accessLevel === 'edit' ? l('可编辑', 'Edit') : l('只读', 'View')}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {ed.projectName ? `${ed.projectName} · ` : l('外部共享 · ', 'External · ')}
                        {ed.grantedByName}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-2.5 border-t border-slate-800 text-[10px] text-slate-500 text-center">
          {l('文档即目录：点右侧 + 建子文档 · 支持拖拽调整层级', 'Every doc is a folder: click + for sub-docs · Drag to nest')}
        </div>
      </aside>

      {/* Main Collaborative Workspace */}
      <div
        className={`${
          !mobileShowTree && activeDoc ? 'flex' : 'hidden'
        } md:flex flex-1 flex-col min-w-0 overflow-hidden`}
      >
        {!activeDoc ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-500 gap-3 p-6">
            <BookOpen className="w-10 h-10 text-slate-700" />
            <div className="text-sm text-slate-300 font-medium">{l('NebulaLoom 多格式协同知识库', 'NebulaLoom Collaborative Knowledge Base')}</div>
            <div className="text-xs text-slate-500">
              {l(
                '选择左侧文档/表格，或点击左上角「新建」「导入」在线编辑 Word、Excel、PDF 与 Markdown',
                'Select a document or sheet on the left, or click New / Import to edit Word, Excel, PDF, and Markdown online.'
              )}
            </div>
          </div>
        ) : (
          <>
            {/* External Share Context Banner */}
            {activeDoc.isExternalShare && (
              <div className="px-3 md:px-4 py-1.5 border-b border-amber-500/30 bg-amber-500/10 flex items-center gap-2 text-[11px] text-amber-200 shrink-0">
                <Globe className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  {l(
                    `跨组织外部共享文档（${activeDoc.canEdit ? '受控可编辑' : '受控只读'} · 文档数据归属原组织，授权方随时可撤销访问）`,
                    `Cross-org external document (${activeDoc.canEdit ? 'Controlled Edit' : 'Controlled Read-Only'} · Data remains in origin workspace)`
                  )}
                </span>
              </div>
            )}

            {/* Breadcrumb Path Bar (Space / Parent / Current Doc + Quick Create Sub-Doc) */}
            <div className="px-3 md:px-4 py-1.5 border-b border-slate-800/80 bg-slate-950/40 flex items-center justify-between gap-2 text-[11px] shrink-0 min-w-0 overflow-hidden">
              <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setDesktopTreeOpen((v) => !v)}
                  title={desktopTreeOpen ? l('收起知识库目录', 'Hide Docs Sidebar') : l('展开知识库目录', 'Show Docs Sidebar')}
                  className="hidden md:inline-flex items-center justify-center p-1 mr-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 shrink-0 cursor-pointer"
                >
                  {desktopTreeOpen ? (
                    <PanelLeftClose className="w-3.5 h-3.5" />
                  ) : (
                    <PanelLeftOpen className="w-3.5 h-3.5 text-indigo-400" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setMobileShowTree(true)}
                  className="md:hidden inline-flex items-center gap-1 px-2 py-0.5 mr-1 rounded bg-slate-800 text-slate-200 text-[11px] shrink-0 cursor-pointer whitespace-nowrap"
                >
                  <FolderTree className="w-3 h-3 text-indigo-400" />
                  {l('目录', 'Tree')}
                </button>
                {activeSpaceName && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSpaceId(activeDoc.spaceId);
                        void loadWorkspace(activeDoc.spaceId, searchQuery);
                      }}
                      className="text-slate-400 hover:text-indigo-300 shrink-0 whitespace-nowrap cursor-pointer"
                    >
                      {activeSpaceName}
                    </button>
                    <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />
                  </>
                )}
                {activeBreadcrumbs.map((crumb, idx) => {
                  const isLast = idx === activeBreadcrumbs.length - 1;
                  return (
                    <div key={crumb.id} className="flex items-center gap-1 min-w-0 shrink-0">
                      {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />}
                      {isLast ? (
                        <span className="text-slate-200 font-medium truncate max-w-[180px]">
                          {localizeText(crumb.title)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void loadDocDetail(crumb.id)}
                          className="text-slate-400 hover:text-indigo-300 truncate max-w-[140px] cursor-pointer"
                        >
                          {localizeText(crumb.title)}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {activeDoc.parentId && (
                  <button
                    type="button"
                    onClick={() => void handleMoveDoc(activeDoc.id, null)}
                    className="px-2 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[10px] cursor-pointer whitespace-nowrap shrink-0"
                    title={l('将该文档移回知识空间顶层', 'Move this document to root level')}
                  >
                    {l('移至顶层', 'Move to Root')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setDesktopTreeOpen(true);
                    openCreateChildMenu(activeDoc.id);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/35 text-indigo-300 text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FilePlus2 className="w-3 h-3 shrink-0" /> {l('新建子文档', 'Add Sub-doc')}
                </button>
                {activeChildren.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSubDocsBar((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FolderTree className="w-3 h-3 text-emerald-400 shrink-0" />
                    {l(`子文档 (${activeChildren.length})`, `Sub-docs (${activeChildren.length})`)}
                  </button>
                )}
              </div>
            </div>

            {/* Top Collaborative Action Bar (Collision-free responsive wrap) */}
            <div className="px-3 md:px-4 py-2 border-b border-slate-800 bg-slate-900/70 flex flex-wrap items-center justify-between gap-2 shrink-0 min-w-0">
              <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-full overflow-hidden">
                <DocTypeIcon type={activeDoc.docType} />
                <input
                  value={dirty ? editTitle : localizeText(editTitle)}
                  readOnly={activeDoc.canEdit === false}
                  onChange={(e) => {
                    if (activeDoc.canEdit === false) return;
                    setEditTitle(e.target.value);
                    setDirty(true);
                  }}
                  className="bg-transparent text-sm font-bold text-white focus:outline-none focus:bg-slate-950 focus:px-2 py-0.5 rounded w-full min-w-[80px] flex-1 truncate"
                />
                <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/40 text-indigo-300 text-[10px] font-mono shrink-0">
                  v{activeDoc.version}
                </span>
                {activeDoc.canEdit === false && (
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] shrink-0">
                    {l('只读', 'Read-only')}
                  </span>
                )}

                {/* Compact Live Online Collaborators Presence Pill */}
                {collaborators.length > 0 && (
                  <div
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-300 shrink-0"
                    title={l(
                      `${collaborators.length} 人协同：${collaborators
                        .map((c) => `${localizeText(c.displayName)} (${c.mode})`)
                        .join('、')}`,
                      `${collaborators.length} collaborating: ${collaborators
                        .map((c) => `${localizeText(c.displayName)} (${c.mode})`)
                        .join(', ')}`
                    )}
                  >
                    <Users className="w-3 h-3 shrink-0" />
                    <span>{collaborators.length}</span>
                    <span className="hidden 2xl:inline text-emerald-200 font-medium truncate max-w-[110px]">
                      · {collaborators.map((c) => localizeText(c.displayName)).join(', ')}
                    </span>
                  </div>
                )}
                {liveSyncNotice && (
                  <span className="hidden xl:inline text-[11px] text-emerald-300 animate-pulse shrink-0">
                    {liveSyncNotice}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full">
                {activeDoc.docType !== 'pdf' && activeDoc.canEdit !== false && (
                  <>
                    <input
                      value={changeSummary}
                      onChange={(e) => setChangeSummary(e.target.value)}
                      placeholder={l('版本备注...', 'Save note...')}
                      className="hidden 2xl:block w-28 rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-200"
                    />
                    <button
                      disabled={saving || !dirty}
                      onClick={() => void handleSave()}
                      className="keep-white inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Save className="w-3.5 h-3.5 shrink-0" />
                      {saving ? l('保存中', 'Saving') : dirty ? l('保存', 'Save') : l('已保存', 'Saved')}
                    </button>
                  </>
                )}

                {/* Export Dropdown (Word / Excel / PDF / Markdown) */}
                <div ref={exportMenuRef} className="relative shrink-0">
                  <button
                    onClick={() => setShowExportMenu((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-400 shrink-0" /> {l('导出', 'Export')}
                  </button>
                  {showExportMenu && (
                    <div className="absolute right-0 top-9 z-30 w-44 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl space-y-1 text-xs">
                      {activeDoc.docType === 'richtext' && (
                        <>
                          <button
                            onClick={() => void handleExport('docx')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5 text-indigo-400" />{' '}
                            {l('导出 Word (.docx)', 'Export Word (.docx)')}
                          </button>
                          <button
                            onClick={handlePrintPdf}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5 text-rose-400" />{' '}
                            {l('打印 / 另存 PDF', 'Print / Save PDF')}
                          </button>
                          <button
                            onClick={() => void handleExport('md')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-slate-400" />{' '}
                            {l('导出 Markdown (.md)', 'Export Markdown (.md)')}
                          </button>
                          <button
                            onClick={() => void handleExport('html')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <Globe className="w-3.5 h-3.5 text-sky-400" />{' '}
                            {l('导出独立网页 (.html)', 'Export Standalone HTML (.html)')}
                          </button>
                        </>
                      )}
                      {activeDoc.docType === 'sheet' && (
                        <>
                          <button
                            onClick={() => void handleExport('xlsx')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />{' '}
                            {l('导出 Excel (.xlsx)', 'Export Excel (.xlsx)')}
                          </button>
                          <button
                            onClick={() => void handleExport('csv')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-slate-400" />{' '}
                            {l('导出 CSV (.csv)', 'Export CSV (.csv)')}
                          </button>
                          <button
                            onClick={() => void handleExport('tsv')}
                            className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-cyan-400" />{' '}
                            {l('导出 TSV (.tsv)', 'Export TSV (.tsv)')}
                          </button>
                        </>
                      )}
                      {activeDoc.docType === 'pdf' && (
                        <button
                          onClick={() => void handleExport('pdf_source')}
                          className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-200 flex items-center gap-2 cursor-pointer"
                        >
                          <FileType2 className="w-3.5 h-3.5 text-rose-400" />{' '}
                          {l('下载原 PDF 文件', 'Download Original PDF')}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Interactive Share Modal Trigger (Never auto-sends!) */}
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    setShowShareModal(true);
                  }}
                  title={l('选择分享对象、复制链接与管理访问权限', 'Choose recipients, copy link & manage access')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-xs font-medium text-indigo-300 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {activeDoc.shareScope === 'restricted' ? (
                    <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  ) : activeDoc.shareScope === 'public_view' ? (
                    <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Share2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  )}
                  {l('分享', 'Share')}
                </button>

                {/* Linked Entities & Cross-Plugin Actions Toggle */}
                <button
                  onClick={() => setRightDrawer((d) => (d === 'links' ? 'none' : 'links'))}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap shrink-0 ${
                    rightDrawer === 'links'
                      ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" /> {l('关联', 'Links')} ({linkedEntities.length})
                </button>

                {/* Comments / Annotations Toggle */}
                <button
                  onClick={() => setRightDrawer((d) => (d === 'comments' ? 'none' : 'comments'))}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap shrink-0 ${
                    rightDrawer === 'comments'
                      ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300'
                      : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" /> {l('批注', 'Comments')}
                  {openCommentsCount > 0 && (
                    <span className="px-1.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold">
                      {openCommentsCount}
                    </span>
                  )}
                </button>

                {/* History Toggle */}
                <button
                  onClick={() => setRightDrawer((d) => (d === 'history' ? 'none' : 'history'))}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap shrink-0 ${
                    rightDrawer === 'history'
                      ? 'bg-indigo-600/20 border-indigo-500/40 text-indigo-300'
                      : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  <History className="w-3.5 h-3.5 shrink-0" /> {l('历史', 'History')} ({revisions.length})
                </button>

                <button
                  onClick={() => void handleDeleteDoc()}
                  title={l('删除文档', 'Delete Document')}
                  className="p-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/30 border border-rose-500/30 text-rose-300 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Optimistic Concurrency Conflict Banner (HTTP 409) */}
            {versionConflict && versionConflict.docId === activeDoc.id && (
              <div className="px-4 py-2.5 border-b border-amber-500/40 bg-amber-950/35 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    {l(
                      `版本冲突已拦截：你基于 v${versionConflict.expectedVersion} 编辑，但「${versionConflict.updatedByName}」已保存更新的 v${versionConflict.currentVersion}，未覆盖他人修改。`,
                      `Save blocked (v${versionConflict.expectedVersion} vs v${versionConflict.currentVersion} by ${versionConflict.updatedByName}) to prevent silent overwrite.`
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(editMd || editHtml || '').catch(() => {});
                      onToast(l('已复制当前草稿到剪贴板，可安全刷新后合并', 'Copied your draft to clipboard'));
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    {l('复制我的修改', 'Copy My Draft')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadDocDetail(activeDoc.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white keep-white font-semibold cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {l('加载最新版本', 'Reload Latest')}
                  </button>
                  {activeDoc.canManageShare && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave({ forceOverwrite: true })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/50 bg-rose-950/40 hover:bg-rose-900/50 text-rose-200 cursor-pointer disabled:opacity-50"
                    >
                      {l('强制覆盖保存', 'Overwrite Anyway')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Document-as-Directory Sub-Documents Shelf */}
            {activeChildren.length > 0 && showSubDocsBar && (
              <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/35 space-y-2 shrink-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-slate-300 inline-flex items-center gap-1.5">
                    <FolderTree className="w-3.5 h-3.5 text-indigo-400" />
                    {l(`当前文档下的子文档目录 (${activeChildren.length})`, `Sub-documents (${activeChildren.length})`)}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openCreateChildMenu(activeDoc.id)}
                      className="text-indigo-400 hover:underline cursor-pointer"
                    >
                      + {l('新建子文档', 'New Sub-doc')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        importParentIdRef.current = activeDoc.id;
                        importInputRef.current?.click();
                      }}
                      className="text-emerald-400 hover:underline cursor-pointer"
                    >
                      + {l('导入文件为子文档', 'Import as Sub-doc')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSubDocsBar(false)}
                      className="text-slate-500 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {activeChildren.map((child) => {
                    const grandCount = (childrenByParent.get(child.id) ?? []).length;
                    return (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => void loadDocDetail(child.id)}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/40 text-xs text-slate-200 transition cursor-pointer max-w-[240px]"
                      >
                        <DocTypeIcon type={child.docType} />
                        <span className="truncate font-medium">{localizeText(child.title)}</span>
                        {grandCount > 0 && (
                          <span className="px-1.5 py-0.2 rounded bg-slate-800 text-[10px] font-mono text-slate-400 shrink-0">
                            +{grandCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Editor / Sheet / PDF Viewer + Right Drawer */}
            <div className="flex-1 flex min-h-0 overflow-hidden relative">
              {activeDoc.docType === 'richtext' && (
                <RichDocEditor
                  docId={activeDoc.id}
                  html={editHtml}
                  markdown={editMd}
                  readOnly={activeDoc.canEdit === false}
                  remoteVersionTick={remoteVersionTick}
                  paperFooter={
                    <div className="space-y-2.5 text-xs text-slate-400">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                            v{activeDoc.version} · {l(`共 ${Math.max(totalRevisions, activeDoc.version)} 次修订`, `${Math.max(totalRevisions, activeDoc.version)} revisions`)}
                          </span>
                          <span>
                            {l('创建者：', 'Created by ')}
                            <strong className="text-slate-200 font-medium">
                              {localizeText(docCreator?.name ?? activeDoc.updatedByName)}
                            </strong>{' '}
                            <span className="text-slate-500">
                              ({formatDocTimestamp(docCreator?.createdAt ?? activeDoc.createdAt, locale)})
                            </span>
                          </span>
                          <span>
                            {l('最后更新：', 'Updated by ')}
                            <strong className="text-slate-200 font-medium">
                              {localizeText(activeDoc.updatedByName)}
                            </strong>{' '}
                            <span className="text-slate-500">
                              ({formatDocTimestamp(activeDoc.updatedAt, locale)})
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRightDrawer('history')}
                          className="text-[11px] text-indigo-400 hover:underline cursor-pointer shrink-0"
                        >
                          {l('查看历史版本 →', 'View History →')}
                        </button>
                      </div>

                      {docContributors.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-slate-500">
                            {l(`参与修改人（${docContributors.length} 人）：`, `Contributors (${docContributors.length}):`)}
                          </span>
                          {docContributors.map((c) => (
                            <span
                              key={c.authorId}
                              title={`${localizeText(c.authorName)} · ${l(`共修改 ${c.editCount} 次`, `${c.editCount} edit(s)`)} · ${formatDocTimestamp(c.lastEditedAt, locale)}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950/80 border border-slate-800 text-slate-300"
                            >
                              <span>{localizeText(c.authorName)}</span>
                              <span className="text-[10px] font-mono text-slate-500">
                                {l(`${c.editCount}次`, `${c.editCount} edits`)}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  }
                  onChange={(next) => {
                    if (activeDoc.canEdit === false) return;
                    if (next.source) editSourceRef.current = next.source;
                    if (next.html !== undefined) setEditHtml(next.html);
                    if (next.markdown !== undefined) setEditMd(next.markdown);
                    setDirty(true);
                    scheduleRichTextBroadcast(next);
                  }}
                  onSave={() => void handleSave()}
                  onUploadImage={activeDoc.canEdit === false ? undefined : handleUploadDocImage}
                />
              )}

              {activeDoc.docType === 'sheet' && (
                <SpreadsheetEditor
                  docId={activeDoc.id}
                  docTitle={dirty ? editTitle : localizeText(activeDoc.title)}
                  workbook={editWorkbook}
                  remoteVersionTick={remoteVersionTick}
                  readOnly={activeDoc.canEdit === false}
                  onChange={(nextWb) => {
                    if (activeDoc.canEdit === false) return;
                    setEditWorkbook(nextWb);
                    setDirty(true);
                  }}
                  onSnapshotPatch={(nextWb) => {
                    if (activeDoc.canEdit === false) return;
                    void invokePluginAction('official.docs', 'broadcast_live_patch', {
                      docId: activeDoc.id,
                      patchType: 'sheet_snapshot',
                      workbook: nextWb,
                    }).catch(() => {});
                  }}
                  onSelectAnchor={(anchor) => setCommentAnchor(anchor)}
                />
              )}

              {activeDoc.docType === 'pdf' && (() => {
                const resolvedPdfUrl = activeDoc.previewUrl
                  ? resolveMediaUrl(activeDoc.previewUrl)
                  : activeDoc.sourceBlobId
                    ? resolveMediaUrl(`/api/storage/files/${encodeURIComponent(activeDoc.sourceBlobId)}`)
                    : null;
                return (
                <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-slate-950">
                  <div className="px-3 md:px-4 py-2 border-b border-slate-800 bg-slate-900/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-300 truncate min-w-0 flex-1">
                      {l('📕 原生 PDF 协同阅览：', '📕 PDF Viewer: ')}
                      {activeDoc.sourceFilename ?? localizeText(activeDoc.title)}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowPdfExtractedText((v) => !v)}
                        className={`px-2.5 py-1 rounded-md border text-xs cursor-pointer ${
                          showPdfExtractedText
                            ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                            : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {showPdfExtractedText ? l('切回 PDF 视图', 'PDF View') : l('提取文本索引', 'Extracted Text')}
                      </button>
                      <button
                        onClick={() => setRightDrawer('comments')}
                        className="px-2.5 py-1 rounded-md bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 cursor-pointer"
                      >
                        {l('添加页码批注', 'Add Page Note')}
                      </button>
                      {resolvedPdfUrl && (
                        <a
                          href={resolvedPdfUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
                        >
                          <ExternalLink className="w-3 h-3" /> {l('新标签全屏', 'Open Fullscreen')}
                        </a>
                      )}
                    </div>
                  </div>
                  {showPdfExtractedText ? (
                    <div className="flex-1 overflow-y-auto p-5 bg-slate-950">
                      <div className="max-w-3xl mx-auto rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-2">
                        <div className="text-xs font-semibold text-slate-300">
                          {l('PDF 自动提取文本（用于 Cmd+K 全文检索）', 'Extracted PDF Text (indexed for Cmd+K full-text search)')}
                        </div>
                        <pre className="whitespace-pre-wrap text-xs text-slate-300 leading-6 font-sans">
                          {activeDoc.contentMd || l('（此 PDF 可能是纯扫描图像，未检测到可提取文字层）', '(No extractable text layer detected — this PDF may be scanned images)')}
                        </pre>
                      </div>
                    </div>
                  ) : resolvedPdfUrl ? (
                    <iframe
                      title={localizeText(activeDoc.title)}
                      src={resolvedPdfUrl}
                      className="flex-1 w-full bg-slate-900 border-0"
                    />
                  ) : (
                    <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                      {l(
                        'PDF 签名预览地址生成失败，请检查对象存储状态',
                        'Failed to generate signed PDF preview URL. Check object storage status.'
                      )}
                    </div>
                  )}
                </div>
                );
              })()}

              {/* Right Drawer: Comments & Page/Cell Annotations (Overlays below xl so editor stays wide) */}
              {rightDrawer === 'comments' && (
                <aside className="absolute inset-y-0 right-0 z-20 w-72 max-w-[85vw] shadow-2xl xl:static xl:shadow-none xl:w-80 border-l border-slate-800 bg-slate-900/95 xl:bg-slate-900/75 backdrop-blur flex flex-col shrink-0">
                  <div className="px-4 py-3 border-b border-slate-800 text-xs font-semibold text-white flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <MessageSquare className="w-3.5 h-3.5 text-indigo-400 shrink-0" />{' '}
                      {l(`协作评论与批注 (${comments.length})`, `Comments & Annotations (${comments.length})`)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRightDrawer('none')}
                      className="p-1 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                    {comments.length === 0 && (
                      <div className="text-center py-8 text-xs text-slate-500">
                        {l(
                          '暂无批注。支持锚定 PDF 页码、Excel 单元格或段落内容实时讨论。',
                          'No comments yet. Anchor notes to PDF pages, Excel cells, or document sections.'
                        )}
                      </div>
                    )}
                    {comments.map((c) => (
                      <div
                        key={c.id}
                        className={`rounded-xl border p-3 space-y-1.5 text-xs ${
                          c.resolved
                            ? 'border-slate-800 bg-slate-950/40 opacity-65'
                            : 'border-slate-700/80 bg-slate-950/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-white">{localizeText(c.authorName)}</span>
                          {c.anchor && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px]">
                              {c.anchor}
                            </span>
                          )}
                        </div>
                        <p className="text-slate-200 leading-relaxed whitespace-pre-wrap">{c.content}</p>
                        <div className="flex items-center justify-between pt-1 text-[10px] text-slate-500">
                          <span>{new Date(c.createdAt).toLocaleString()}</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleToggleResolve(c)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                                c.resolved
                                  ? 'bg-slate-800 text-slate-300'
                                  : 'bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/35'
                              }`}
                            >
                              {c.resolved ? (
                                <>
                                  <CheckCircle2 className="w-3 h-3" /> {l('已解决', 'Resolved')}
                                </>
                              ) : (
                                <>
                                  <Check className="w-3 h-3" /> {l('标记已解决', 'Resolve')}
                                </>
                              )}
                            </button>
                            {(c.authorId === currentUserId || activeDoc.canManageShare) && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteComment(c.id)}
                                title={l('删除批注', 'Delete comment')}
                                className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <form onSubmit={handleAddComment} className="p-3 border-t border-slate-800 space-y-2 bg-slate-950/60">
                    <input
                      value={commentAnchor}
                      onChange={(e) => setCommentAnchor(e.target.value)}
                      placeholder={
                        activeDoc.docType === 'pdf'
                          ? l('锚定位置（如：第 2 页）', 'Anchor (e.g. Page 2)')
                          : activeDoc.docType === 'sheet'
                            ? l('锚定单元格（如：Sheet1!E6）', 'Anchor cell (e.g. Sheet1!E6)')
                            : l('锚定章节（可选）', 'Anchor section (optional)')
                      }
                      className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-[11px] font-mono text-indigo-300"
                    />
                    <textarea
                      rows={2}
                      required
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      placeholder={l('输入协作批注或修订建议...', 'Add a comment or suggestion...')}
                      className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white resize-none"
                    />
                    <button
                      type="submit"
                      className="w-full py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      {l('发送协作批注', 'Post Comment')}
                    </button>
                  </form>
                </aside>
              )}

              {/* Right Drawer: Protocol v2 Linked Entities & Cross-Plugin Actions */}
              {rightDrawer === 'links' && (
                <aside className="absolute inset-y-0 right-0 z-20 w-76 max-w-[85vw] shadow-2xl xl:static xl:shadow-none border-l border-slate-800 bg-slate-900/95 xl:bg-slate-900/75 backdrop-blur p-3.5 overflow-y-auto shrink-0 space-y-3">
                  <div className="text-xs font-semibold text-white flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-emerald-400" /> {l('跨插件关联与联动', 'Linked Entities')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRightDrawer('none')}
                      className="p-1 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={quickActionBusy !== null}
                      onClick={() => void handleSpawnTaskFromDoc()}
                      className="px-2 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-[11px] font-medium text-indigo-200 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                      {l('派发待办', 'New Task')}
                    </button>
                    <button
                      type="button"
                      disabled={quickActionBusy !== null}
                      onClick={() => void handleSpawnEventFromDoc()}
                      className="px-2 py-2 rounded-xl bg-sky-600/20 hover:bg-sky-600/35 border border-sky-500/40 text-[11px] font-medium text-sky-200 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Calendar className="w-3.5 h-3.5 shrink-0" />
                      {l('预约评审', 'Schedule')}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {linkedEntities.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-[11px] text-slate-500">
                        {l(
                          '暂无关联的待办、日程、会议或邮件。点击上方按钮即可建立跨插件双向关联。',
                          'No linked tasks, events, or emails yet. Use buttons above to link.'
                        )}
                      </div>
                    ) : (
                      linkedEntities.map((lk) => (
                        <button
                          key={lk.id}
                          type="button"
                          onClick={() => {
                            if (lk.preview?.route && onNavigate) onNavigate(lk.preview.route);
                          }}
                          className={`w-full text-left rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 space-y-1 transition ${
                            lk.preview?.route && onNavigate
                              ? 'hover:border-indigo-500/50 hover:bg-slate-900 cursor-pointer'
                              : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-xs font-medium text-white truncate">
                              {lk.preview?.icon ? `${lk.preview.icon} ` : ''}
                              {lk.preview?.title ? localizeText(lk.preview.title) : lk.label || lk.toUri}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
                              {lk.relation}
                            </span>
                          </div>
                          {lk.preview?.subtitle && (
                            <div className="text-[11px] text-slate-400 line-clamp-2">
                              {localizeText(lk.preview.subtitle)}
                            </div>
                          )}
                          {lk.preview?.badge && (
                            <div className="text-[10px] text-indigo-300">{lk.preview.badge}</div>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                </aside>
              )}

              {/* Right Drawer: Revision History (Overlays below xl so editor stays wide) */}
              {rightDrawer === 'history' && (
                <aside className="absolute inset-y-0 right-0 z-20 w-72 max-w-[85vw] shadow-2xl xl:static xl:shadow-none border-l border-slate-800 bg-slate-900/95 xl:bg-slate-900/75 backdrop-blur p-3.5 overflow-y-auto shrink-0 space-y-3">
                  <div className="text-xs font-semibold text-white flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-indigo-400" /> {l('历史版本快照', 'Revision History')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRightDrawer('none')}
                      className="p-1 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {revisions.map((rev) => (
                    <div
                      key={rev.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-mono font-semibold text-indigo-300">
                          v{rev.version}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {new Date(rev.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="text-xs text-slate-200">
                        {rev.changeSummary ? localizeText(rev.changeSummary) : l('保存快照', 'Saved snapshot')}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {l('作者：', 'Author: ')}
                        {localizeText(rev.authorName)}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1">
                        <button
                          type="button"
                          onClick={() => setDiffRevision(rev)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-[11px] text-sky-300 cursor-pointer"
                        >
                          {l('预览对比', 'Diff')}
                        </button>
                        {rev.version !== activeDoc.version && (
                          <button
                            type="button"
                            onClick={() => handleRestore(rev)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-indigo-600 text-[11px] text-slate-200 hover:text-white cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" /> {l('回滚', 'Restore')}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </aside>
              )}
            </div>

            {/* Persistent Bottom Document Metadata, Version & Contributors Bar (RichText / Sheet / PDF) */}
            <DocMetadataFooter
              version={activeDoc.version}
              totalRevisions={totalRevisions}
              dirty={dirty}
              createdAt={activeDoc.createdAt}
              updatedAt={activeDoc.updatedAt}
              updatedByName={localizeText(activeDoc.updatedByName)}
              spaceName={activeSpaceName}
              sourceFilename={activeDoc.sourceFilename}
              shareScope={activeDoc.shareScope}
              creator={docCreator ? { ...docCreator, name: localizeText(docCreator.name) } : null}
              contributors={docContributors.map((c) => ({ ...c, authorName: localizeText(c.authorName) }))}
              stats={docStats}
              onOpenHistory={() => setRightDrawer((d) => (d === 'history' ? 'none' : 'history'))}
              onOpenShare={() => setShowShareModal(true)}
            />
          </>
        )}
      </div>

      {/* Interactive Document Share & Access Control Modal */}
      {activeDoc && (
        <DocShareModal
          open={showShareModal}
          docId={activeDoc.id}
          docTitle={dirty ? editTitle : localizeText(activeDoc.title)}
          docVersion={activeDoc.version}
          projectDocs={docs.filter(d=>d.spaceId===activeDoc.spaceId && d.canManageShare)}
          currentUserId={currentUserId}
          onClose={() => setShowShareModal(false)}
          onShareSettingsChanged={(nextScope, publicToken) => {
            setActiveDoc((cur) =>
              cur ? { ...cur, shareScope: nextScope, publicShareToken: publicToken } : cur
            );
            setDocs((prev) =>
              prev.map((d) =>
                d.id === activeDoc.id
                  ? { ...d, shareScope: nextScope, publicShareToken: publicToken }
                  : d
              )
            );
          }}
          onToast={onToast}
        />
      )}

      {/* Safe Pure-Text Revision Preview & Diff Modal */}
      {diffRevision && activeDoc && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setDiffRevision(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[85vh] rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold text-white">
                  {l(`版本对比：v${diffRevision.version} vs 当前草稿`, `Diff: v${diffRevision.version} vs Current`)}
                </div>
                <div className="text-[11px] text-slate-400">
                  {localizeText(diffRevision.authorName)} · {new Date(diffRevision.createdAt).toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {diffRevision.version !== activeDoc.version && (
                  <button
                    type="button"
                    onClick={() => handleRestore(diffRevision)}
                    className="keep-white inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> {l('回滚到此版本', 'Restore v' + diffRevision.version)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDiffRevision(null)}
                  className="p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed space-y-0.5 bg-slate-950/80">
              {buildLineDiff(diffRevision.contentMd || '', editMd || activeDoc.contentMd || '').map((entry, idx) => (
                <div
                  key={idx}
                  className={`px-2 py-0.5 rounded whitespace-pre-wrap break-words ${
                    entry.kind === 'add'
                      ? 'bg-emerald-500/15 text-emerald-200'
                      : entry.kind === 'del'
                        ? 'bg-rose-500/15 text-rose-200'
                        : 'text-slate-400'
                  }`}
                >
                  <span className="inline-block w-4 select-none opacity-70">
                    {entry.kind === 'add' ? '+' : entry.kind === 'del' ? '-' : ' '}
                  </span>
                  {entry.line || ' '}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmRestoreRev)}
        title={
          confirmRestoreRev
            ? l(`确认回滚至 v${confirmRestoreRev.version}？`, `Restore version v${confirmRestoreRev.version}?`)
            : ''
        }
        description={l(
          '回滚会创建一条新版本快照，不会覆盖或丢失现有历史记录。',
          'Restoring creates a new revision snapshot without losing existing history.'
        )}
        confirmLabel={l('确认回滚', 'Restore')}
        tone="warning"
        onConfirm={() => {
          if (confirmRestoreRev) void executeRestoreRevision(confirmRestoreRev);
        }}
        onCancel={() => setConfirmRestoreRev(null)}
      />

      <ConfirmDialog
        open={confirmDeleteDocOpen}
        title={l('确认永久删除该文档？', 'Permanently delete document?')}
        description={
          activeDoc
            ? l(
                `删除「${localizeText(activeDoc.title)}」后将同时移除其全部历史快照与批注，不可恢复。`,
                `Deleting "${localizeText(activeDoc.title)}" permanently removes all revision history and comments.`
              )
            : ''
        }
        confirmLabel={l('永久删除', 'Delete')}
        tone="danger"
        onConfirm={() => void executeDeleteDoc()}
        onCancel={() => setConfirmDeleteDocOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(pendingSwitchDocId)}
        title={l('当前文档有未保存的修改', 'Unsaved changes in current document')}
        description={l(
          '切换文档将放弃当前未保存的编辑内容。建议先点击「保存」再切换。',
          'Switching documents will discard your unsaved edits. Save first or continue anyway.'
        )}
        confirmLabel={l('放弃修改并切换', 'Discard & Switch')}
        tone="warning"
        onConfirm={() => {
          const targetId = pendingSwitchDocId;
          setPendingSwitchDocId(null);
          setDirty(false);
          if (targetId) void loadDocDetail(targetId);
        }}
        onCancel={() => setPendingSwitchDocId(null)}
      />
    </div>
  );
}
