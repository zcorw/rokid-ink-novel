import { createHeadPointer } from './head-pointer.js';

export const GRID_DEFAULTS = Object.freeze({
  headerTop: 6,
  headerHeight: 26,
  clipTop: 38,
  footerHeight: 22,
  footerBottom: 4,
  edgeZonePx: 28,
  maxScrollSpeed: 190,
  edgeLeadInMs: 120,
  frameThrottleMs: 32,
  bucketSize: 100,
  shelf: Object.freeze({ cols: 2, cellW: 222, cellH: 58, gapX: 10, gapY: 8, titleFont: 16, subFont: 12 }),
  buckets: Object.freeze({ cols: 4, cellW: 106, cellH: 42, gapX: 8, gapY: 8, titleFont: 15, subFont: 11 }),
  chapters: Object.freeze({ cols: 7, cellW: 58, cellH: 38, gapX: 6, gapY: 6, titleFont: 17, subFont: 11 }),
});

const clipText = (text, limit = 12) => {
  const chars = Array.from(String(text || ''));
  return chars.length <= limit ? String(text || '') : chars.slice(0, limit - 1).join('') + '…';
};

export function computeClipMetrics(viewportWidth, viewportHeight, edgeZonePx = GRID_DEFAULTS.edgeZonePx) {
  const width = Math.max(320, Math.floor(Number(viewportWidth) || 480));
  const height = Math.max(148, Math.floor(Number(viewportHeight) || 352));
  const clipTop = GRID_DEFAULTS.clipTop;
  const clipHeight = Math.max(60, height - clipTop - GRID_DEFAULTS.footerHeight - GRID_DEFAULTS.footerBottom - 4);
  const edgeZoneHeight = Math.min(edgeZonePx, Math.floor(clipHeight * 0.34));
  return {
    viewportWidth: width,
    viewportHeight: height,
    clipTop,
    clipHeight,
    clipBottom: clipTop + clipHeight,
    edgeZoneHeight,
    edgeBottomTop: clipTop + clipHeight - edgeZoneHeight,
  };
}

export function buildNovelGridScene({
  screen = 'shelf',
  books = [],
  progressByBook = {},
  currentBook = null,
  bucketIndex = 0,
  bucketSize = GRID_DEFAULTS.bucketSize,
  chapterOrder = 'asc',
  bucketChapters = [],
  viewportWidth = 480,
  viewportHeight = 352,
  edgeZonePx = GRID_DEFAULTS.edgeZonePx,
} = {}) {
  const metrics = computeClipMetrics(viewportWidth, viewportHeight, edgeZonePx);
  const headerTop = GRID_DEFAULTS.headerTop;
  const headerH = GRID_DEFAULTS.headerHeight;
  const rightX = metrics.viewportWidth - 12;
  const headerTargets = [];
  const cells = [];
  let headerTitle = '';
  let headerTitleLeft = 12;
  let headerTitleRight = 96;
  let contentHeight = 0;

  if (screen === 'buckets' && currentBook) {
    const totalChapters = Math.max(1, Number(currentBook.chapter_count) || 1);
    const totalBuckets = Math.ceil(totalChapters / bucketSize);
    const prog = progressByBook[currentBook.book_id] || null;

    headerTargets.push({ id: 'nav:shelf', kind: 'util', label: '← 书架', x: 12, y: headerTop, w: 72, h: headerH });
    headerTargets.push({
      id: 'util:order',
      kind: 'util',
      label: chapterOrder === 'asc' ? '正序' : '倒序',
      x: rightX - 48,
      y: headerTop,
      w: 48,
      h: headerH,
    });
    if (prog) {
      headerTargets.push({
        id: 'util:resume',
        kind: 'util',
        label: `续第${prog.chapter}章`,
        x: rightX - 48 - 6 - 82,
        y: headerTop,
        w: 82,
        h: headerH,
      });
      headerTitleRight = 156;
    } else {
      headerTitleRight = 68;
    }
    headerTitleLeft = 90;
    headerTitle = `${clipText(currentBook.title, 10)}（${totalChapters}章）`;

    const cfg = GRID_DEFAULTS.buckets;
    const totalW = cfg.cols * cfg.cellW + (cfg.cols - 1) * cfg.gapX;
    const offsetX = Math.max(6, Math.floor((metrics.viewportWidth - 12 - totalW) / 2));
    const indices = Array.from({ length: totalBuckets }, (_, i) => i);
    if (chapterOrder === 'desc') indices.reverse();
    const progBucket = prog ? Math.floor((prog.chapter - 1) / bucketSize) : -1;

    indices.forEach((bIdx, pos) => {
      const start = bIdx * bucketSize + 1;
      const end = Math.min(totalChapters, (bIdx + 1) * bucketSize);
      const col = pos % cfg.cols;
      const row = Math.floor(pos / cfg.cols);
      const isCurrent = bIdx === progBucket;
      cells.push({
        id: `bucket:${bIdx}`,
        kind: 'bucket',
        bucketIndex: bIdx,
        start,
        end,
        label: `${start}–${end}`,
        sub: isCurrent ? `在读 · ${prog.chapter}` : `共${end - start + 1}章`,
        isCurrent,
        isCard: false,
        fontSize: cfg.titleFont,
        subFontSize: cfg.subFont,
        x: offsetX + col * (cfg.cellW + cfg.gapX),
        y: row * (cfg.cellH + cfg.gapY),
        w: cfg.cellW,
        h: cfg.cellH,
      });
    });

    const totalRows = Math.ceil(totalBuckets / cfg.cols);
    contentHeight = totalRows * cfg.cellH + Math.max(0, totalRows - 1) * cfg.gapY;
  } else if (screen === 'chapters' && currentBook) {
    const totalChapters = Math.max(1, Number(currentBook.chapter_count) || 1);
    const isBucketed = totalChapters > bucketSize;
    const startCh = isBucketed ? bucketIndex * bucketSize + 1 : 1;
    const endCh = isBucketed ? Math.min(totalChapters, (bucketIndex + 1) * bucketSize) : totalChapters;
    const prog = progressByBook[currentBook.book_id] || null;
    const titleByChapter = new Map(bucketChapters.map((c) => [c.chapter_number, c.title]));

    headerTargets.push({
      id: isBucketed ? 'nav:buckets' : 'nav:shelf',
      kind: 'util',
      label: isBucketed ? '← 分段' : '← 书架',
      x: 12,
      y: headerTop,
      w: 72,
      h: headerH,
    });
    if (isBucketed) {
      headerTargets.push({ id: 'nav:shelf', kind: 'util', label: '书架', x: rightX - 48, y: headerTop, w: 48, h: headerH });
    } else {
      headerTargets.push({
        id: 'util:order',
        kind: 'util',
        label: chapterOrder === 'asc' ? '正序' : '倒序',
        x: rightX - 48,
        y: headerTop,
        w: 48,
        h: headerH,
      });
    }
    headerTitleLeft = 90;
    headerTitleRight = 68;
    headerTitle = isBucketed
      ? `${clipText(currentBook.title, 7)} · ${startCh}–${endCh}章`
      : `${clipText(currentBook.title, 9)}（${totalChapters}章）`;

    const cfg = GRID_DEFAULTS.chapters;
    const totalW = cfg.cols * cfg.cellW + (cfg.cols - 1) * cfg.gapX;
    const offsetX = Math.max(6, Math.floor((metrics.viewportWidth - 12 - totalW) / 2));
    const nums = [];
    for (let ch = startCh; ch <= endCh; ch++) nums.push(ch);
    if (chapterOrder === 'desc') nums.reverse();

    nums.forEach((ch, idx) => {
      const col = idx % cfg.cols;
      const row = Math.floor(idx / cfg.cols);
      cells.push({
        id: `chapter:${ch}`,
        kind: 'chapter',
        bookId: currentBook.book_id,
        bookTitle: currentBook.title || '',
        chapter: ch,
        chapterTitle: titleByChapter.get(ch) || `第 ${ch} 章`,
        label: String(ch),
        sub: '',
        isCurrent: prog?.chapter === ch,
        isCard: false,
        fontSize: cfg.titleFont,
        subFontSize: cfg.subFont,
        x: offsetX + col * (cfg.cellW + cfg.gapX),
        y: row * (cfg.cellH + cfg.gapY),
        w: cfg.cellW,
        h: cfg.cellH,
      });
    });

    const totalRows = Math.ceil(nums.length / cfg.cols);
    contentHeight = totalRows * cfg.cellH + Math.max(0, totalRows - 1) * cfg.gapY;
  } else {
    headerTitle = `小说书架（${books.length}本）`;
    headerTitleLeft = 12;
    headerTitleRight = 94;
    headerTargets.push({ id: 'util:history', kind: 'util', label: '阅读历史', x: rightX - 76, y: headerTop, w: 76, h: headerH });

    const cfg = GRID_DEFAULTS.shelf;
    const totalW = cfg.cols * cfg.cellW + (cfg.cols - 1) * cfg.gapX;
    const offsetX = Math.max(6, Math.floor((metrics.viewportWidth - 12 - totalW) / 2));
    const latestBookId = Object.values(progressByBook).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]?.book_id || '';

    books.forEach((book, idx) => {
      const col = idx % cfg.cols;
      const row = Math.floor(idx / cfg.cols);
      const prog = progressByBook[book.book_id] || null;
      const pct = prog ? Math.max(1, Math.round((prog.chapter / Math.max(1, book.chapter_count)) * 100)) : 0;
      const sub = prog
        ? `续读 第${prog.chapter}/${book.chapter_count}章 · ${pct}%`
        : `未读 · 共${book.chapter_count}章${book.author ? ' · ' + clipText(book.author, 5) : ''}`;
      cells.push({
        id: `book:${book.book_id}`,
        kind: 'book',
        bookId: book.book_id,
        bookTitle: book.title || '',
        author: book.author || '',
        chapterCount: Number(book.chapter_count) || 1,
        prog,
        label: clipText(book.title, 11),
        sub: clipText(sub, 18),
        isCurrent: book.book_id === latestBookId,
        isCard: true,
        fontSize: cfg.titleFont,
        subFontSize: cfg.subFont,
        x: offsetX + col * (cfg.cellW + cfg.gapX),
        y: row * (cfg.cellH + cfg.gapY),
        w: cfg.cellW,
        h: cfg.cellH,
      });
    });

    const totalRows = Math.ceil(books.length / cfg.cols);
    contentHeight = totalRows * cfg.cellH + Math.max(0, totalRows - 1) * cfg.gapY;
  }

  const maxScrollY = Math.max(0, contentHeight - metrics.clipHeight);
  const ratio = contentHeight > 0 ? metrics.clipHeight / contentHeight : 1;
  const thumbHeight = maxScrollY > 0 ? Math.max(18, Math.round(metrics.clipHeight * ratio)) : 0;

  return {
    screen,
    headerTitle,
    headerTitleLeft,
    headerTitleRight,
    ...metrics,
    headerTargets,
    cells,
    contentHeight,
    maxScrollY,
    thumbHeight,
  };
}

export function hitTestGridScene(scene, x, y, scrollY = 0) {
  if (!scene) return null;
  if (y < 0 || y >= scene.viewportHeight || x < 0 || x >= scene.viewportWidth) return null;

  for (const target of scene.headerTargets) {
    if (x >= target.x && x < target.x + target.w && y >= target.y && y < target.y + target.h) {
      return target;
    }
  }
  if (y >= scene.clipTop && y < scene.clipBottom) {
    const contentY = (y - scene.clipTop) + scrollY;
    for (const cell of scene.cells) {
      if (x >= cell.x && x < cell.x + cell.w && contentY >= cell.y && contentY < cell.y + cell.h) {
        return cell;
      }
    }
  }
  return null;
}

export function formatGridFooter(scene, target, paused = false) {
  const right = paused
    ? '单击菜单'
    : (scene && scene.maxScrollY > 0 ? '边缘滚动 · 单击菜单' : '0.8秒选定 · 单击菜单');

  if (!target) {
    if (paused) return { left: '指针已暂停，单击菜单', right };
    if (scene && scene.maxScrollY > 0) return { left: '指针移至上/下绿带自动滚动', right };
    if (scene?.screen === 'buckets') return { left: '每 100 章一组 · 注视 0.8 秒进入', right };
    if (scene?.screen === 'chapters') return { left: '注视 0.8 秒选章 · 双击返回上级', right };
    return { left: '有进度的书直续读 · 单击打开菜单', right };
  }
  if (target.kind === 'book') {
    const authorPart = target.author ? ` · ${target.author}` : '';
    const progPart = target.prog ? `续读第${target.prog.chapter}章` : '未读';
    return { left: `▶ 《${target.bookTitle}》${authorPart}（${target.chapterCount}章 · ${progPart}）`, right };
  }
  if (target.kind === 'bucket') {
    return { left: `▶ 第 ${target.start}–${target.end} 章（${target.sub}）`, right };
  }
  if (target.kind === 'chapter') {
    return { left: `▶ ${target.chapterTitle}`, right };
  }
  if (target.id === 'util:history') return { left: '▶ 打开阅读历史（按书去重）', right };
  if (target.id === 'util:resume') return { left: '▶ 续读本书上次离开的位置', right };
  if (target.id === 'util:order') return { left: `▶ 切换正序/倒序（当前：${target.label}）`, right };
  if (target.id === 'nav:shelf') return { left: '▶ 返回小说书架', right };
  if (target.id === 'nav:buckets') return { left: '▶ 返回 100 章分段目录', right };
  return { left: `▶ ${target.label || ''}`, right };
}

export function initialGridData() {
  return {
    gridMode: false,
    gridScreen: 'shelf',
    gridHeaderTitle: '',
    gridHeaderTitleLeft: 12,
    gridHeaderTitleRight: 94,
    gridHdrButtons: [],
    gridClipTop: GRID_DEFAULTS.clipTop,
    gridClipHeight: 284,
    gridContentTop: 0,
    gridContentHeight: 264,
    gridCells: [],
    gridActiveId: '',
    gridOverlayVisible: false,
    gridOverlayIsCard: false,
    gridOverlayX: 0,
    gridOverlayY: 0,
    gridOverlayW: 60,
    gridOverlayH: 39,
    gridOverlayLabel: '',
    gridOverlaySub: '',
    gridOverlayFontSize: 16,
    gridOverlaySubFontSize: 12,
    gridEdgeTopVisible: false,
    gridEdgeBottomVisible: false,
    gridEdgeTopEngaged: false,
    gridEdgeBottomEngaged: false,
    gridShowScrollbar: false,
    gridThumbHeight: 0,
    gridThumbTop: 0,
    gridDwellWidth: 0,
    gridFooterLeft: '注视 0.8 秒选中 · 单击菜单',
    gridFooterRight: '0.8秒选定 · 单击菜单',
    pointerX: 240,
    pointerY: 176,
    pointerVisible: false,
  };
}

/**
 * Coordinates rokid-head-pointer with the 2-column bookshelf, 4-column 100-chapter bucket grid,
 * and 7-column chapter grid. Preserves custom viewport height, fixed cell dimensions,
 * 28px edge smooth scrolling, 800ms dwell click, and move-to-arm anti-misclick.
 */
export function createNovelGridController({
  onPatch,
  onSelectBook,
  onSelectBucket,
  onSelectChapter,
  onOpenHistory,
  onResumeBook,
  onToggleOrder,
  onGoShelf,
  onGoBuckets,
  sensorFactory,
  edgeZonePx = GRID_DEFAULTS.edgeZonePx,
  maxScrollSpeed = GRID_DEFAULTS.maxScrollSpeed,
  edgeLeadInMs = GRID_DEFAULTS.edgeLeadInMs,
  frameThrottleMs = GRID_DEFAULTS.frameThrottleMs,
  armMovePx = 10,
} = {}) {
  let disposed = false;
  let active = false;
  let paused = false;
  let scene = null;
  let pointer = null;
  let pointerBoundsKey = '';

  let scrollY = 0;
  let edgeDir = 0;
  let edgeEnteredAt = 0;
  let lastReadingMs = null;
  let edgeEngaging = false;
  let awaitingMoveToArm = false;
  let armOriginX = 0;
  let armOriginY = 0;
  let armOriginId = '';
  let dwellSuspended = false;

  let activeId = '';
  let lastEmitMs = -Infinity;
  let lastEmittedX = -1;
  let lastEmittedY = -1;
  let lastEmittedScroll = -1;
  let lastEmittedDwell = -1;
  let lastEmittedEdgeKey = '';
  let lastSceneKey = '';
  let savedShelfScroll = 0;

  function emit(patch) {
    if (!disposed && typeof onPatch === 'function') onPatch(patch);
  }

  function findTarget(id) {
    if (!scene || !id) return null;
    for (const t of scene.headerTargets) if (t.id === id) return t;
    for (const c of scene.cells) if (c.id === id) return c;
    return null;
  }

  function buildFramePatch(force = false, nowMs = null) {
    if (!scene) return null;
    const snap = pointer
      ? pointer.snapshot()
      : { x: Math.round(scene.viewportWidth / 2), y: Math.round(scene.viewportHeight / 2), progress: 0 };
    const px = Math.round(snap.x);
    const py = Math.round(snap.y);
    const sy = Math.round(scrollY);
    const maxBarW = Math.max(100, scene.viewportWidth - 24);
    const dwellWidth = (!dwellSuspended && active && !paused && snap.progress > 0)
      ? Math.min(maxBarW, Math.round(maxBarW * snap.progress))
      : 0;
    const canUp = scrollY > 1;
    const canDown = scrollY < scene.maxScrollY - 1;
    const topEngaged = canUp && edgeDir === -1;
    const bottomEngaged = canDown && edgeDir === 1;
    const edgeKey = `${Number(canUp)}${Number(canDown)}${Number(topEngaged)}${Number(bottomEngaged)}`;

    if (!force && nowMs !== null && nowMs - lastEmitMs < frameThrottleMs
      && Math.abs(px - lastEmittedX) < 2 && Math.abs(py - lastEmittedY) < 2
      && sy === lastEmittedScroll && Math.abs(dwellWidth - lastEmittedDwell) < 8
      && edgeKey === lastEmittedEdgeKey) {
      return null;
    }

    lastEmitMs = nowMs !== null ? nowMs : lastEmitMs;
    lastEmittedX = px;
    lastEmittedY = py;
    lastEmittedScroll = sy;
    lastEmittedDwell = dwellWidth;
    lastEmittedEdgeKey = edgeKey;

    const target = findTarget(activeId);
    const isCell = Boolean(target && (target.kind === 'book' || target.kind === 'bucket' || target.kind === 'chapter'));
    const footer = formatGridFooter(scene, target, paused);
    const trackH = Math.max(1, scene.clipHeight - scene.thumbHeight);
    const thumbTop = scene.maxScrollY > 0 ? Math.round((scrollY / scene.maxScrollY) * trackH) : 0;

    return {
      pointerX: px,
      pointerY: py,
      pointerVisible: active && !paused,
      gridActiveId: activeId,
      gridOverlayVisible: isCell,
      gridOverlayIsCard: isCell ? Boolean(target.isCard) : false,
      gridOverlayX: isCell ? target.x : 0,
      gridOverlayY: isCell ? target.y : 0,
      gridOverlayW: isCell ? target.w : 60,
      gridOverlayH: isCell ? target.h : 39,
      gridOverlayLabel: isCell ? target.label : '',
      gridOverlaySub: isCell ? (target.sub || '') : '',
      gridOverlayFontSize: isCell ? target.fontSize : 16,
      gridOverlaySubFontSize: isCell ? (target.subFontSize || 12) : 12,
      gridContentTop: -sy,
      gridEdgeTopVisible: canUp,
      gridEdgeBottomVisible: canDown,
      gridEdgeTopEngaged: topEngaged,
      gridEdgeBottomEngaged: bottomEngaged,
      gridThumbTop: thumbTop,
      gridDwellWidth: dwellWidth,
      gridFooterLeft: footer.left,
      gridFooterRight: footer.right,
    };
  }

  function buildScenePatch() {
    if (!scene) return {};
    return {
      gridMode: true,
      gridScreen: scene.screen,
      gridHeaderTitle: scene.headerTitle,
      gridHeaderTitleLeft: scene.headerTitleLeft,
      gridHeaderTitleRight: scene.headerTitleRight,
      gridHdrButtons: scene.headerTargets.map((t) => ({
        id: t.id,
        label: t.label,
        style: `left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px;`,
      })),
      gridClipTop: scene.clipTop,
      gridClipHeight: scene.clipHeight,
      gridContentHeight: scene.contentHeight,
      gridShowScrollbar: scene.maxScrollY > 0,
      gridThumbHeight: scene.thumbHeight,
      gridCells: scene.cells.map((c) => ({
        id: c.id,
        label: c.label,
        sub: c.sub || '',
        isCard: Boolean(c.isCard),
        isCurrent: Boolean(c.isCurrent),
        style: `left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px;`,
        textStyle: `font-size:${c.fontSize}px;`,
        subStyle: `font-size:${c.subFontSize || 12}px;`,
      })),
    };
  }

  function syncDwellPolicy() {
    const next = Boolean(awaitingMoveToArm || edgeEngaging);
    if (next === dwellSuspended) return;
    dwellSuspended = next;
    if (pointer) pointer.configure({ autoClick: !dwellSuspended });
  }

  function disarmUntilMove() {
    const snap = pointer
      ? pointer.snapshot()
      : { x: Math.round((scene?.viewportWidth || 480) / 2), y: Math.round((scene?.viewportHeight || 352) / 2) };
    armOriginX = snap.x;
    armOriginY = snap.y;
    const hit = hitTestGridScene(scene, snap.x, snap.y, scrollY);
    armOriginId = hit ? hit.id : '';
    awaitingMoveToArm = true;
    syncDwellPolicy();
  }

  function checkArmOnMove() {
    if (!awaitingMoveToArm || !pointer) return;
    const snap = pointer.snapshot();
    const dx = Math.abs(snap.x - armOriginX);
    const dy = Math.abs(snap.y - armOriginY);
    const hit = hitTestGridScene(scene, snap.x, snap.y, scrollY);
    const hitId = hit ? hit.id : '';
    if (dx + dy >= armMovePx || hitId !== armOriginId) {
      awaitingMoveToArm = false;
      syncDwellPolicy();
    }
  }

  function updateEdgeScroll(nowMs) {
    if (!scene || !pointer || scene.maxScrollY <= 0) {
      edgeDir = 0;
      edgeEngaging = false;
      lastReadingMs = nowMs;
      syncDwellPolicy();
      return false;
    }
    const dtSec = lastReadingMs !== null && nowMs > lastReadingMs
      ? Math.min(0.05, (nowMs - lastReadingMs) / 1000)
      : 0;
    lastReadingMs = nowMs;

    const { y } = pointer.snapshot();
    const ez = scene.edgeZoneHeight;
    let dir = 0;
    let depth = 0;

    if (y >= scene.clipTop && y < scene.clipTop + ez && scrollY > 0.5) {
      dir = -1;
      depth = 1 - (y - scene.clipTop) / Math.max(1, ez);
    } else if (y > scene.clipBottom - ez && y <= scene.viewportHeight && scrollY < scene.maxScrollY - 0.5) {
      dir = 1;
      depth = Math.min(1, (y - (scene.clipBottom - ez)) / Math.max(1, ez));
    }

    if (dir !== edgeDir) {
      edgeDir = dir;
      edgeEnteredAt = nowMs;
    }

    edgeEngaging = dir !== 0 && nowMs - edgeEnteredAt >= edgeLeadInMs;
    syncDwellPolicy();

    if (edgeEngaging && dtSec > 0) {
      const minSpeed = maxScrollSpeed * 0.28;
      const speed = minSpeed + (maxScrollSpeed - minSpeed) * (depth * depth);
      const next = Math.max(0, Math.min(scene.maxScrollY, scrollY + dir * speed * dtSec));
      if (next !== scrollY) {
        scrollY = next;
        if (scene.screen === 'shelf') savedShelfScroll = scrollY;
        return true;
      }
    }
    return false;
  }

  function handlePointerClick(id) {
    if (!active || !scene) return;
    if (id === 'util:history') { if (typeof onOpenHistory === 'function') onOpenHistory(); return; }
    if (id === 'util:resume') { if (typeof onResumeBook === 'function') onResumeBook(); return; }
    if (id === 'util:order') { if (typeof onToggleOrder === 'function') onToggleOrder(); return; }
    if (id === 'nav:shelf') { if (typeof onGoShelf === 'function') onGoShelf(); return; }
    if (id === 'nav:buckets') { if (typeof onGoBuckets === 'function') onGoBuckets(); return; }
    if (typeof id === 'string' && id.startsWith('book:')) {
      if (typeof onSelectBook === 'function') onSelectBook(id.slice(5));
      return;
    }
    if (typeof id === 'string' && id.startsWith('bucket:')) {
      const idx = Number(id.slice(7));
      if (Number.isSafeInteger(idx) && typeof onSelectBucket === 'function') onSelectBucket(idx);
      return;
    }
    if (typeof id === 'string' && id.startsWith('chapter:')) {
      const ch = Number(id.slice(8));
      if (Number.isSafeInteger(ch) && typeof onSelectChapter === 'function') onSelectChapter(ch);
    }
  }

  function ensurePointer(width, height) {
    const key = `${width}:${height}`;
    if (pointer && pointerBoundsKey === key) return false;
    if (pointer) {
      try { pointer.destroy(); } catch { /* ignore */ }
      pointer = null;
    }
    pointerBoundsKey = key;
    dwellSuspended = false;
    const pad = 5;
    pointer = createHeadPointer({
      bounds: {
        left: pad,
        top: pad,
        width: Math.max(10, width - pad * 2),
        height: Math.max(10, height - pad * 2),
      },
      autoClick: true,
      activationDelayMs: 0,
      dwellMs: 800,
      sensorFactory,
      hitTest(x, y) {
        const hit = hitTestGridScene(scene, x, y, scrollY);
        return hit ? hit.id : null;
      },
      onActivate(id) {
        activeId = String(id);
        const patch = buildFramePatch(true);
        if (patch) emit(patch);
      },
      onDeactivate() {
        activeId = '';
        const patch = buildFramePatch(true);
        if (patch) emit(patch);
      },
      onClick(id) {
        handlePointerClick(String(id));
      },
      onFrame() {},
      onReading(ms) {
        if (!active || disposed) return;
        checkArmOnMove();
        const scrolled = updateEdgeScroll(ms);
        if (scrolled && pointer) {
          const snap = pointer.snapshot();
          const hit = hitTestGridScene(scene, snap.x, snap.y, scrollY);
          const nextId = hit ? hit.id : '';
          if (nextId !== activeId) activeId = nextId;
        }
        const patch = buildFramePatch(scrolled, ms);
        if (patch) emit(patch);
      },
      onError() {
        paused = true;
        const patch = buildFramePatch(true);
        if (patch) emit(patch);
      },
    });
    return true;
  }

  function stopPointer() {
    edgeDir = 0;
    edgeEngaging = false;
    awaitingMoveToArm = false;
    lastReadingMs = null;
    activeId = '';
    syncDwellPolicy();
    if (pointer) {
      try { pointer.stop(); } catch { /* ignore */ }
    }
  }

  function sync(viewState, pageVisible = true) {
    if (disposed) return false;
    const shouldBeActive = Boolean(
      pageVisible
      && viewState
      && viewState.mode === 'library-list'
      && !viewState.viewportEditing
      && (viewState.screen === 'shelf' || viewState.screen === 'buckets' || viewState.screen === 'chapters'),
    );

    if (!shouldBeActive) {
      const wasActive = active;
      active = false;
      paused = false;
      stopPointer();
      lastSceneKey = '';
      if (wasActive) emit({ gridMode: false, pointerVisible: false, gridActiveId: '', gridOverlayVisible: false });
      return false;
    }

    const screen = viewState.screen;
    const viewportWidth = Number(viewState.hostWidth) || 480;
    const viewportHeight = Number(viewState.viewportHeight) || 352;
    const books = Array.isArray(viewState.catalogBooks) ? viewState.catalogBooks : [];
    const progressByBook = viewState.progressByBook || {};
    const currentBook = viewState.currentBookMeta || null;
    const bucketIndex = Number(viewState.bucketIndex) || 0;
    const bucketSize = Number(viewState.bucketSize) || GRID_DEFAULTS.bucketSize;
    const chapterOrder = viewState.chapterOrder === 'desc' ? 'desc' : 'asc';
    const bucketChapters = Array.isArray(viewState.bucketChapters) ? viewState.bucketChapters : [];

    const enteringGrid = !active;
    active = true;

    const progSig = Object.entries(progressByBook).map(([id, p]) => `${id}:${p.chapter}`).join(',');
    const sceneKey = [
      screen,
      currentBook?.book_id || '',
      currentBook?.chapter_count || 0,
      bucketIndex,
      chapterOrder,
      books.length,
      bucketChapters.length,
      progSig,
      viewportWidth,
      viewportHeight,
    ].join('|');

    const sceneChanged = sceneKey !== lastSceneKey;
    if (sceneChanged) {
      scene = buildNovelGridScene({
        screen,
        books,
        progressByBook,
        currentBook,
        bucketIndex,
        bucketSize,
        chapterOrder,
        bucketChapters,
        viewportWidth,
        viewportHeight,
        edgeZonePx,
      });
      lastSceneKey = sceneKey;
      if (screen === 'shelf') {
        scrollY = Math.max(0, Math.min(scene.maxScrollY, savedShelfScroll));
      } else if (screen === 'chapters' && currentBook && progressByBook[currentBook.book_id]) {
        const curCell = scene.cells.find((c) => c.isCurrent);
        scrollY = curCell ? Math.max(0, Math.min(scene.maxScrollY, curCell.y - Math.floor(scene.clipHeight / 3))) : 0;
      } else {
        scrollY = 0;
      }
      edgeDir = 0;
      lastReadingMs = null;
      activeId = '';
    }

    const recreated = ensurePointer(scene.viewportWidth, scene.viewportHeight);
    if (enteringGrid || paused || recreated) {
      paused = false;
      pointer.center();
      disarmUntilMove();
      const started = pointer.start();
      if (!started) paused = true;
    } else if (sceneChanged) {
      disarmUntilMove();
      const snap = pointer.snapshot();
      const hit = hitTestGridScene(scene, snap.x, snap.y, scrollY);
      activeId = hit ? hit.id : '';
    }

    emit({
      ...(sceneChanged ? buildScenePatch() : { gridMode: true }),
      ...buildFramePatch(true),
    });
    return true;
  }

  function scrollBy(deltaPx) {
    if (!active || !scene || scene.maxScrollY <= 0) return false;
    const next = Math.max(0, Math.min(scene.maxScrollY, scrollY + deltaPx));
    if (next === scrollY) return false;
    scrollY = next;
    if (scene.screen === 'shelf') savedShelfScroll = scrollY;
    const snap = pointer ? pointer.snapshot() : { x: 240, y: 176 };
    const hit = hitTestGridScene(scene, snap.x, snap.y, scrollY);
    activeId = hit ? hit.id : '';
    const patch = buildFramePatch(true);
    if (patch) emit(patch);
    return true;
  }

  function clickHeaderButton(id) {
    handlePointerClick(id);
  }

  function stop() {
    active = false;
    paused = false;
    stopPointer();
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    active = false;
    paused = false;
    edgeDir = 0;
    lastReadingMs = null;
    if (pointer) {
      try { pointer.destroy(); } catch { /* ignore */ }
      pointer = null;
    }
  }

  return {
    sync,
    scrollBy,
    clickHeaderButton,
    stop,
    destroy,
    isActive: () => active,
    isPaused: () => paused,
    getScrollY: () => scrollY,
    getScene: () => scene,
    getActiveId: () => activeId,
  };
}
