export interface DocVersionConflictPayload {
  docId: string;
  expectedVersion: number;
  currentVersion: number;
  updatedByName: string;
  updatedAt: string;
  title: string;
  contentMd: string;
  contentHtml: string;
}

export class DocVersionConflictError extends Error {
  readonly conflict: DocVersionConflictPayload;

  constructor(conflict: DocVersionConflictPayload) {
    super(
      `文档版本冲突：你基于 v${conflict.expectedVersion} 编辑，但「${conflict.updatedByName}」已保存更新的 v${conflict.currentVersion}。请先刷新查看最新版或选择覆盖保存。`
    );
    this.name = 'ConflictError';
    this.conflict = conflict;
  }
}

export function createDocVersionConflictError(
  latest: {
    id: string;
    version: number | string;
    updated_by_name?: string | null;
    updated_at?: string | Date | null;
    title: string;
    content_md?: string | null;
    content_html?: string | null;
  },
  expectedVersion: number
): DocVersionConflictError {
  const updatedAt =
    latest.updated_at instanceof Date
      ? latest.updated_at.toISOString()
      : String(latest.updated_at ?? new Date().toISOString());
  return new DocVersionConflictError({
    docId: latest.id,
    expectedVersion,
    currentVersion: Number(latest.version) || 1,
    updatedByName: latest.updated_by_name || '其他协作者',
    updatedAt,
    title: latest.title,
    contentMd: latest.content_md ?? '',
    contentHtml: latest.content_html ?? '',
  });
}
