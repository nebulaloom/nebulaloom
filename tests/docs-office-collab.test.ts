import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Yuque-Class Docs: Word (.docx), Excel (.xlsx/.csv), PDF & Real-Time Collaboration', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('Exports genuine Microsoft Word (.docx) with headings/tables and round-trip imports .docx via mammoth', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const created = await bundle.kernel.invokeAction<{ doc: { id: string; docType: string } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        docType: 'richtext',
        title: '开放平台接入方案',
        contentHtml:
          '<h1>架构总览</h1><p>本文档支持 <strong>Word</strong> 双向转换。</p><table><thead><tr><th>模块</th><th>负责人</th></tr></thead><tbody><tr><td>微内核</td><td>架构组</td></tr></tbody></table>',
      },
      owner
    );
    expect(created.doc.docType).toBe('richtext');

    // Export to genuine .docx binary
    const exported = await bundle.kernel.invokeAction<{
      filename: string;
      mimeType: string;
      dataBase64: string;
    }>('official.docs', 'export_file', { docId: created.doc.id, format: 'docx' }, owner);

    expect(exported.filename).toBe('开放平台接入方案.docx');
    const docxBytes = Buffer.from(exported.dataBase64, 'base64');
    // OOXML .docx is a valid ZIP archive starting with "PK"
    expect(docxBytes[0]).toBe(0x50);
    expect(docxBytes[1]).toBe(0x4b);
    expect(docxBytes.length).toBeGreaterThan(1000);

    // Round-trip re-import that exact .docx file!
    const imported = await bundle.kernel.invokeAction<{
      doc: { id: string; docType: string; title: string; contentHtml: string; sourceBlobId: string };
    }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_eng',
        filename: '导入测试-开放平台.docx',
        mimeType: exported.mimeType,
        dataBase64: exported.dataBase64,
      },
      owner
    );
    expect(imported.doc.docType).toBe('richtext');
    expect(imported.doc.title).toBe('导入测试-开放平台');
    expect(imported.doc.contentHtml).toContain('架构总览');
    expect(imported.doc.contentHtml).toContain('微内核');
    expect(imported.doc.sourceBlobId).toMatch(/^blob_/);
  });

  it('Exports genuine multi-sheet Excel (.xlsx) preserving formulas and round-trip imports .xlsx & .csv', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // Starter budget sheet is auto-seeded with 2 sheets & formulas
    const exportedXlsx = await bundle.kernel.invokeAction<{
      filename: string;
      mimeType: string;
      dataBase64: string;
    }>('official.docs', 'export_file', { docId: 'doc_budget_sheet', format: 'xlsx' }, owner);

    expect(exportedXlsx.filename).toContain('.xlsx');
    const xlsxBuf = Buffer.from(exportedXlsx.dataBase64, 'base64');
    expect(xlsxBuf[0]).toBe(0x50); // ZIP PK header
    expect(xlsxBuf[1]).toBe(0x4b);

    // Round-trip re-import .xlsx -> preserves both sheets & formulas!
    const reimported = await bundle.kernel.invokeAction<{
      doc: {
        id: string;
        docType: string;
        contentJson: { sheets: Array<{ name: string; rows: string[][] }> };
      };
    }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_admin',
        filename: '预算复盘表.xlsx',
        mimeType: exportedXlsx.mimeType,
        dataBase64: exportedXlsx.dataBase64,
      },
      owner
    );
    expect(reimported.doc.docType).toBe('sheet');
    expect(reimported.doc.contentJson.sheets.length).toBe(2);
    expect(reimported.doc.contentJson.sheets[0]!.name).toBe('Q4 费用明细');
    expect(reimported.doc.contentJson.sheets[0]!.rows[1]![4]).toBe('=C2*D2');
    expect(reimported.doc.contentJson.sheets[0]!.rows[5]![4]).toBe('=SUM(E2:E5)');

    // Export CSV with UTF-8 BOM
    const exportedCsv = await bundle.kernel.invokeAction<{
      filename: string;
      dataBase64: string;
    }>('official.docs', 'export_file', { docId: reimported.doc.id, format: 'csv' }, owner);
    expect(exportedCsv.filename).toBe('预算复盘表.csv');
    const csvText = Buffer.from(exportedCsv.dataBase64, 'base64').toString('utf8');
    expect(csvText).toContain('云服务器与带宽扩容');
  });

  it('Uploads PDF with SAMEORIGIN inline preview, supports nested tree, live presence/patch events, and page-anchored annotations', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // Minimal valid PDF binary containing searchable text operator
    const fakePdf = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\nstream\n(NebulaLoomContract2026) Tj\nendstream\n%%EOF',
      'latin1'
    );

    const importedPdf = await bundle.kernel.invokeAction<{
      doc: { id: string; docType: string; previewUrl: string; sourceBlobId: string };
    }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_admin',
        parentId: 'doc_policy',
        filename: '年度合作框架协议.pdf',
        mimeType: 'application/pdf',
        dataBase64: fakePdf.toString('base64'),
      },
      owner
    );

    expect(importedPdf.doc.docType).toBe('pdf');
    expect(importedPdf.doc.previewUrl).toContain('/api/storage/files/');

    // Verify signed PDF endpoint serves inline with SAMEORIGIN (allowed in our PDF viewer iframe!)
    const pdfRes = await bundle.app.request(importedPdf.doc.previewUrl);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(pdfRes.headers.get('content-disposition')).toContain('inline;');

    // Cmd+K search finds the PDF via extracted text!
    const hits = await bundle.kernel.search.search('NebulaLoomContract2026', owner);
    expect(hits.some((h) => h.id === `doc:${importedPdf.doc.id}`)).toBe(true);

    // Real-time collaboration presence + live patch event + page-anchored comment
    const receivedTopics: string[] = [];
    const off = bundle.kernel.onRealtimeEvent((ev) => receivedTopics.push(ev.topic));
    try {
      const pres = await bundle.kernel.invokeAction<{ collaborators: Array<{ userId: string }> }>(
        'official.docs',
        'presence_heartbeat',
        { docId: importedPdf.doc.id, mode: 'editing' },
        owner
      );
      expect(pres.collaborators.some((c) => c.userId === owner.id)).toBe(true);

      await bundle.kernel.invokeAction(
        'official.docs',
        'broadcast_live_patch',
        { docId: 'doc_budget_sheet', patchType: 'sheet_cell', sheetIndex: 0, row: 1, col: 2, value: '10' },
        owner
      );

      const added = await bundle.kernel.invokeAction<{
        comment: { id: string; anchor: string; resolved: boolean };
      }>(
        'official.docs',
        'add_comment',
        { docId: importedPdf.doc.id, anchor: '第 2 页', content: '请法务复核违约金条款' },
        owner
      );
      expect(added.comment.anchor).toBe('第 2 页');
      expect(added.comment.resolved).toBe(false);

      const resolved = await bundle.kernel.invokeAction<{ comment: { resolved: boolean } }>(
        'official.docs',
        'toggle_resolve_comment',
        { commentId: added.comment.id, resolved: true },
        owner
      );
      expect(resolved.comment.resolved).toBe(true);

      expect(receivedTopics).toContain('docs.presence');
      expect(receivedTopics).toContain('docs.live_patch');
      expect(receivedTopics).toContain('docs.comment');
    } finally {
      off();
    }
  });

  it('Round-trips rich Univer workbook snapshot (styles, formulas, merges & freeze) through .xlsx export/import', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const univerDoc = await bundle.kernel.invokeAction<{ doc: { id: string } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        docType: 'sheet',
        title: 'Univer 样式与公式测试表',
        contentJson: {
          sheets: [
            {
              name: '预算表',
              rows: [
                ['项目', '数量', '单价', '小计'],
                ['GPU 服务器', '2', '12000', '=B2*C2'],
                ['合计', '=SUM(B2:B2)', '', '=SUM(D2:D2)'],
              ],
            },
          ],
          activeSheet: 0,
          univerSnapshot: {
            id: 'wb_test',
            name: '预算表',
            appVersion: '3.0.0-alpha',
            styles: {
              hdr: { bl: 1, bg: { rgb: '#e0e7ff' }, cl: { rgb: '#1e1b4b' } },
            },
            sheetOrder: ['s1'],
            sheets: {
              s1: {
                id: 's1',
                name: '预算表',
                freeze: { xSplit: 0, ySplit: 1 },
                columnData: { 0: { w: 180 } },
                mergeData: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 1 }],
                cellData: {
                  0: { 0: { v: '项目', t: 1, s: 'hdr' }, 1: { v: '数量', t: 1, s: 'hdr' }, 2: { v: '单价', t: 1, s: 'hdr' }, 3: { v: '小计', t: 1, s: 'hdr' } },
                  1: { 0: { v: 'GPU 服务器', t: 1 }, 1: { v: 2, t: 2 }, 2: { v: 12000, t: 2 }, 3: { f: '=B2*C2' } },
                  2: { 0: { v: '合计', t: 1 }, 1: { f: '=SUM(B2:B2)' }, 3: { f: '=SUM(D2:D2)' } },
                  3: { 0: { v: '备注合并区', t: 1 } },
                },
              },
            },
          },
        },
      },
      owner
    );

    const exported = await bundle.kernel.invokeAction<{ filename: string; dataBase64: string }>(
      'official.docs',
      'export_file',
      { docId: univerDoc.doc.id, format: 'xlsx' },
      owner
    );
    expect(exported.filename).toMatch(/\.xlsx$/);

    const reimported = await bundle.kernel.invokeAction<{
      doc: {
        contentJson: {
          sheets: Array<{ name: string; rows: string[][] }>;
          univerSnapshot?: {
            styles?: Record<string, { bl?: number; bg?: { rgb?: string } }>;
            sheets?: Record<string, { mergeData?: Array<{ startRow: number; endColumn: number }> }>;
          };
        };
      };
    }>(
      'official.docs',
      'import_file',
      {
        spaceId: 'spc_eng',
        filename: exported.filename,
        dataBase64: exported.dataBase64,
      },
      owner
    );

    expect(reimported.doc.contentJson.sheets[0]!.rows[1]![3]).toBe('=B2*C2');
    expect(reimported.doc.contentJson.sheets[0]!.rows[2]![3]).toBe('=SUM(D2:D2)');
    expect(reimported.doc.contentJson.univerSnapshot).toBeTruthy();
    const s1 = Object.values(reimported.doc.contentJson.univerSnapshot!.sheets ?? {})[0];
    expect(s1?.mergeData?.length).toBeGreaterThanOrEqual(1);
    const styles = Object.values(reimported.doc.contentJson.univerSnapshot!.styles ?? {});
    expect(styles.some((st) => st.bl === 1 && st.bg?.rgb === '#e0e7ff')).toBe(true);
  });

  it('Supports document-as-directory nesting, parent space inheritance, cycle-safe move_doc, and subtree-safe delete_doc', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    const root = await bundle.kernel.invokeAction<{ doc: { id: string; spaceId: string; parentId: string | null } }>(
      'official.docs',
      'create_doc',
      { spaceId: 'spc_admin', title: '一级目录文档' },
      owner
    );
    expect(root.doc.spaceId).toBe('spc_admin');
    expect(root.doc.parentId).toBeNull();

    // Child created with mismatched spaceId MUST automatically inherit parent's spaceId (spc_admin)
    const child = await bundle.kernel.invokeAction<{ doc: { id: string; spaceId: string; parentId: string | null } }>(
      'official.docs',
      'create_doc',
      { spaceId: 'spc_eng', parentId: root.doc.id, title: '二级子文档' },
      owner
    );
    expect(child.doc.parentId).toBe(root.doc.id);
    expect(child.doc.spaceId).toBe('spc_admin');

    const grand = await bundle.kernel.invokeAction<{ doc: { id: string; spaceId: string; parentId: string | null } }>(
      'official.docs',
      'create_doc',
      { spaceId: 'spc_eng', parentId: child.doc.id, docType: 'sheet', title: '三级子表格' },
      owner
    );
    expect(grand.doc.parentId).toBe(child.doc.id);
    expect(grand.doc.spaceId).toBe('spc_admin');

    // Cycle protection: moving root under its own grandchild must be rejected
    await expect(
      bundle.kernel.invokeAction(
        'official.docs',
        'move_doc',
        { docId: root.doc.id, parentId: grand.doc.id },
        owner
      )
    ).rejects.toThrow(/循环目录/);

    // Moving root into another space propagates spaceId to descendants
    await bundle.kernel.invokeAction(
      'official.docs',
      'move_doc',
      { docId: root.doc.id, parentId: null, spaceId: 'spc_eng' },
      owner
    );
    const grandAfterMove = await bundle.kernel.invokeAction<{ doc: { spaceId: string; parentId: string | null } }>(
      'official.docs',
      'get_doc',
      { docId: grand.doc.id },
      owner
    );
    expect(grandAfterMove.doc.spaceId).toBe('spc_eng');

    // Deleting middle node (child) promotes grandchild to root instead of detaching to NULL
    await bundle.kernel.invokeAction('official.docs', 'delete_doc', { docId: child.doc.id }, owner);
    const grandAfterDel = await bundle.kernel.invokeAction<{ doc: { parentId: string | null } }>(
      'official.docs',
      'get_doc',
      { docId: grand.doc.id },
      owner
    );
    expect(grandAfterDel.doc.parentId).toBe(root.doc.id);
  });
});
