import { useEffect, useRef } from 'react';
import {
  CellValueType,
  createUniver,
  LocaleType,
  mergeLocales,
  type ICellData,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData,
} from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import UniverPresetSheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US';
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import type { SpreadsheetSheet, SpreadsheetWorkbook } from './SpreadsheetEditor';

function colIndexToLetter(index: number): string {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode((n % 26) + 65) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

function measureDisplayUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
  }
  return units;
}

/**
 * Convert an NebulaLoom SpreadsheetWorkbook (legacy rows[][] or saved Univer snapshot)
 * into a rich Univer IWorkbookData payload.
 */
export function toUniverWorkbookData(
  wb: SpreadsheetWorkbook,
  unitId: string,
  title: string,
  univerLocale: LocaleType
): Partial<IWorkbookData> {
  const savedSnap = wb.univerSnapshot as Partial<IWorkbookData> | undefined;
  if (
    savedSnap &&
    typeof savedSnap === 'object' &&
    savedSnap.sheets &&
    typeof savedSnap.sheets === 'object' &&
    Object.keys(savedSnap.sheets).length > 0
  ) {
    const cloned = JSON.parse(JSON.stringify(savedSnap)) as Partial<IWorkbookData>;
    return {
      ...cloned,
      id: unitId,
      name: title || cloned.name || 'Workbook',
      locale: univerLocale,
    };
  }

  const styles: Record<string, IStyleData> = {
    hdr: {
      bl: 1,
      fs: 11,
      bg: { rgb: '#e0e7ff' },
      cl: { rgb: '#1e1b4b' },
      vt: 2,
      bd: {
        b: { s: 1, cl: { rgb: '#818cf8' } },
      },
    },
    total: {
      bl: 1,
      fs: 11,
      bg: { rgb: '#ecfdf5' },
      cl: { rgb: '#065f46' },
      vt: 2,
      bd: {
        t: { s: 1, cl: { rgb: '#10b981' } },
      },
    },
    formula: {
      bl: 1,
      cl: { rgb: '#059669' },
    },
  };

  const srcSheets = wb.sheets?.length
    ? wb.sheets
    : [{ name: 'Sheet1', rows: [['']] }];

  const sheetOrder: string[] = [];
  const sheetsMap: Record<string, Partial<IWorksheetData>> = {};

  srcSheets.forEach((sh, idx) => {
    const sheetId = `sheet_${idx + 1}`;
    sheetOrder.push(sheetId);
    const rows = sh.rows ?? [];
    const maxDataCols = Math.max(8, ...rows.map((r) => r.length));
    const cellData: Record<number, Record<number, ICellData>> = {};
    const colUnits: number[] = new Array<number>(maxDataCols).fill(10);

    const hasHeader = rows[0]?.some((c) => (c ?? '').trim() !== '') ?? false;

    rows.forEach((row, rIdx) => {
      const firstCell = (row[0] ?? '').trim();
      const isTotalRow = rIdx > 0 && /^(总计|合计|汇总|total|summary)$/i.test(firstCell);
      row.forEach((rawVal, cIdx) => {
        const raw = rawVal ?? '';
        const trimmed = raw.trim();
        if (trimmed) {
          colUnits[cIdx] = Math.max(colUnits[cIdx] ?? 10, measureDisplayUnits(trimmed));
        }
        if (raw === '' && !isTotalRow && !(rIdx === 0 && hasHeader && cIdx < (rows[0]?.length ?? 0))) {
          return;
        }
        if (!cellData[rIdx]) cellData[rIdx] = {};

        const isHeaderCell = rIdx === 0 && hasHeader && trimmed !== '';
        let cell: ICellData;
        if (trimmed.startsWith('=') && trimmed.length > 1) {
          cell = {
            f: trimmed,
            s: isTotalRow ? 'total' : 'formula',
          };
        } else if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
          cell = {
            v: Number(trimmed),
            t: CellValueType.NUMBER,
            ...(isTotalRow ? { s: 'total' } : {}),
          };
        } else if (trimmed === 'TRUE' || trimmed === 'FALSE') {
          cell = {
            v: trimmed === 'TRUE' ? 1 : 0,
            t: CellValueType.BOOLEAN,
            ...(isTotalRow ? { s: 'total' } : {}),
          };
        } else {
          cell = {
            v: raw,
            t: CellValueType.STRING,
            ...(isHeaderCell ? { s: 'hdr' } : isTotalRow ? { s: 'total' } : {}),
          };
        }
        cellData[rIdx]![cIdx] = cell;
      });
    });

    const columnData: Record<number, { w: number }> = {};
    for (let c = 0; c < maxDataCols; c++) {
      const w = Math.min(260, Math.max(115, Math.round((colUnits[c] ?? 10) * 8.5 + 26)));
      columnData[c] = { w };
    }

    sheetsMap[sheetId] = {
      id: sheetId,
      name: sh.name || `Sheet${idx + 1}`,
      rowCount: Math.max(80, rows.length + 30),
      columnCount: Math.max(26, maxDataCols + 8),
      defaultColumnWidth: 110,
      defaultRowHeight: 28,
      rowData: hasHeader ? { 0: { h: 34 } } : {},
      columnData,
      cellData,
      ...(hasHeader
        ? {
            freeze: {
              xSplit: 0,
              ySplit: 1,
              startRow: 1,
              startColumn: 0,
            },
          }
        : {}),
    };
  });

  return {
    id: unitId,
    name: title || 'Workbook',
    appVersion: '3.0.0-alpha',
    locale: univerLocale,
    styles,
    sheetOrder,
    sheets: sheetsMap,
  };
}

/**
 * Project a Univer IWorkbookData snapshot back into NebulaLoom's SpreadsheetWorkbook
 * (preserving both rich univerSnapshot AND plain rows[][] for search, AI tools, and .xlsx/.csv export).
 */
export function fromUniverWorkbookData(
  snapshot: IWorkbookData,
  activeSheetIndex = 0
): SpreadsheetWorkbook {
  const order = snapshot.sheetOrder?.length
    ? snapshot.sheetOrder
    : Object.keys(snapshot.sheets ?? {});

  const sheets: SpreadsheetSheet[] = order.map((sheetId, idx) => {
    const ws = snapshot.sheets?.[sheetId];
    const cellData = (ws?.cellData ?? {}) as Record<number, Record<number, ICellData | null>>;
    let maxRow = 11;
    let maxCol = 5;

    for (const [rKey, rowObj] of Object.entries(cellData)) {
      const r = Number(rKey);
      if (!Number.isFinite(r) || !rowObj) continue;
      for (const [cKey, rawCell] of Object.entries(rowObj)) {
        const c = Number(cKey);
        const cell = rawCell as ICellData | null;
        if (!Number.isFinite(c) || !cell) continue;
        const hasVal =
          (typeof cell.f === 'string' && cell.f.trim() !== '') ||
          (cell.v !== undefined && cell.v !== null && String(cell.v) !== '') ||
          Boolean(cell.p?.body?.dataStream?.replace(/[\r\n]+$/g, ''));
        if (hasVal) {
          if (r > maxRow) maxRow = r;
          if (c > maxCol) maxCol = c;
        }
      }
    }

    const rowLimit = Math.min(maxRow + 1, 2000);
    const colLimit = Math.min(maxCol + 1, 100);
    const rows: string[][] = [];
    for (let r = 0; r < rowLimit; r++) {
      const rowArr = new Array<string>(colLimit).fill('');
      const rowObj = cellData[r];
      if (rowObj) {
        for (let c = 0; c < colLimit; c++) {
          const cell = rowObj[c];
          if (!cell) continue;
          if (typeof cell.f === 'string' && cell.f.trim()) {
            const f = cell.f.trim();
            rowArr[c] = f.startsWith('=') ? f : `=${f}`;
          } else if (cell.p?.body?.dataStream) {
            rowArr[c] = cell.p.body.dataStream.replace(/[\r\n]+$/g, '');
          } else if (cell.v !== undefined && cell.v !== null) {
            if (cell.t === CellValueType.BOOLEAN) {
              rowArr[c] = cell.v ? 'TRUE' : 'FALSE';
            } else {
              rowArr[c] = String(cell.v);
            }
          }
        }
      }
      rows.push(rowArr);
    }

    return {
      name: ws?.name || `Sheet${idx + 1}`,
      rows,
    };
  });

  return {
    sheets: sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [['']] }],
    activeSheet: Math.min(activeSheetIndex, Math.max(0, sheets.length - 1)),
    univerSnapshot: snapshot as unknown as Record<string, unknown>,
  };
}

export default function UniverSpreadsheetEditor({
  docId,
  docTitle,
  workbook,
  remoteVersionTick = 0,
  readOnly = false,
  onChange,
  onSnapshotPatch,
  onSelectAnchor,
}: {
  docId: string;
  docTitle: string;
  workbook: SpreadsheetWorkbook;
  remoteVersionTick?: number;
  readOnly?: boolean;
  onChange: (next: SpreadsheetWorkbook) => void;
  onSnapshotPatch?: (next: SpreadsheetWorkbook) => void;
  onSelectAnchor?: (anchor: string) => void;
}) {
  const { locale } = useI18n();
  const { effectiveTheme } = useTheme();
  const isDark = effectiveTheme === 'dark' || effectiveTheme === 'ocean';
  const univerLocale = locale === 'en' ? LocaleType.EN_US : LocaleType.ZH_CN;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const univerApiRef = useRef<ReturnType<typeof createUniver>['univerAPI'] | null>(null);
  const workbookIdRef = useRef<string>('');
  const applyingRemoteRef = useRef(false);
  const lastRemoteTickRef = useRef(remoteVersionTick);
  const syncTimerRef = useRef<number | null>(null);
  const listenersRef = useRef<Array<{ dispose: () => void }>>([]);

  // Keep latest callbacks/props in refs so Univer doesn't remount on every parent render
  const workbookRef = useRef(workbook);
  workbookRef.current = workbook;
  const docTitleRef = useRef(docTitle);
  docTitleRef.current = docTitle;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSnapshotPatchRef = useRef(onSnapshotPatch);
  onSnapshotPatchRef.current = onSnapshotPatch;
  const onSelectAnchorRef = useRef(onSelectAnchor);
  onSelectAnchorRef.current = onSelectAnchor;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const attachWorkbookListeners = (
    fWorkbook: ReturnType<ReturnType<typeof createUniver>['univerAPI']['createWorkbook']>
  ) => {
    for (const d of listenersRef.current) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    listenersRef.current = [];

    const selDisposable = fWorkbook.onSelectionChange((selections) => {
      const first = selections?.[0];
      if (!first) return;
      const sheetName = fWorkbook.getActiveSheet()?.getSheetName() ?? '';
      const startRef = `${colIndexToLetter(first.startColumn)}${first.startRow + 1}`;
      const endRef = `${colIndexToLetter(first.endColumn)}${first.endRow + 1}`;
      const coord = startRef === endRef ? startRef : `${startRef}:${endRef}`;
      onSelectAnchorRef.current?.(sheetName ? `${sheetName}!${coord}` : coord);
    });
    listenersRef.current.push(selDisposable);

    const cmdDisposable = fWorkbook.onCommandExecuted((command) => {
      if (applyingRemoteRef.current || readOnly) return;
      if (!command?.id) return;
      // Only sync on real document mutations (cell values, formulas, styles, merges, sheets, col/row sizes, freeze)
      if (!command.id.startsWith('sheet.mutation.')) return;

      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => {
        if (applyingRemoteRef.current) return;
        try {
          const snap = fWorkbook.save();
          const activeSheet = fWorkbook.getActiveSheet();
          const activeIdx = activeSheet
            ? Math.max(0, snap.sheetOrder.indexOf(activeSheet.getSheetId()))
            : 0;
          const projected = fromUniverWorkbookData(snap, activeIdx);
          onChangeRef.current(projected);
          onSnapshotPatchRef.current?.(projected);
        } catch {
          // ignore if disposed mid-edit
        }
      }, 280);
    });
    listenersRef.current.push(cmdDisposable);
  };

  // Mount Univer Sheets instance cleanly per docId + UI locale
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const container = document.createElement('div');
    container.style.width = '100%';
    container.style.height = '100%';
    host.append(container);

    const unitId = `nebulaloom_wb_${docId}_${Date.now()}`;
    workbookIdRef.current = unitId;

    const { univer, univerAPI } = createUniver({
      locale: univerLocale,
      locales: {
        [LocaleType.ZH_CN]: mergeLocales(UniverPresetSheetsCoreZhCN),
        [LocaleType.EN_US]: mergeLocales(UniverPresetSheetsCoreEnUS),
      },
      darkMode: isDarkRef.current,
      presets: [
        UniverSheetsCorePreset({
          container,
          header: true,
          toolbar: true,
          formulaBar: true,
          contextMenu: true,
          footer: {
            sheetBar: true,
            statisticBar: true,
            menus: true,
            zoomSlider: true,
          },
        }),
      ],
    });
    univerApiRef.current = univerAPI;

    applyingRemoteRef.current = true;
    const initialData = toUniverWorkbookData(
      workbookRef.current,
      unitId,
      docTitleRef.current,
      univerLocale
    );
    const fWorkbook = univerAPI.createWorkbook(initialData);
    attachWorkbookListeners(fWorkbook);
    lastRemoteTickRef.current = remoteVersionTick;
    queueMicrotask(() => {
      applyingRemoteRef.current = false;
    });

    return () => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      for (const d of listenersRef.current) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
      listenersRef.current = [];
      univerApiRef.current = null;
      queueMicrotask(() => {
        try {
          univer.dispose();
        } catch {
          // ignore StrictMode double-dispose
        }
        container.remove();
      });
    };
  }, [docId, univerLocale]);

  // Dynamically sync Dark / Light theme without destroying the active spreadsheet session
  useEffect(() => {
    try {
      univerApiRef.current?.toggleDarkMode(isDark);
    } catch {
      // ignore
    }
  }, [isDark]);

  // Apply remote collaborative updates or revision rollbacks cleanly
  useEffect(() => {
    if (remoteVersionTick === lastRemoteTickRef.current) return;
    lastRemoteTickRef.current = remoteVersionTick;
    const api = univerApiRef.current;
    if (!api) return;

    applyingRemoteRef.current = true;
    try {
      if (workbookIdRef.current) {
        api.disposeUnit(workbookIdRef.current);
      }
      const nextUnitId = `nebulaloom_wb_${docId}_${Date.now()}`;
      workbookIdRef.current = nextUnitId;
      const nextData = toUniverWorkbookData(
        workbookRef.current,
        nextUnitId,
        docTitleRef.current,
        univerLocale
      );
      const nextWb = api.createWorkbook(nextData);
      attachWorkbookListeners(nextWb);
    } catch {
      // ignore if unmounting
    } finally {
      queueMicrotask(() => {
        applyingRemoteRef.current = false;
      });
    }
  }, [remoteVersionTick, docId, univerLocale]);

  return (
    <div
      ref={hostRef}
      className="nebulaloom-univer-host flex-1 w-full h-full min-h-0 overflow-hidden relative"
    />
  );
}
