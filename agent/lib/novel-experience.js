import {
  buildDisplayNovelPages,
  displayPageIndexForVerse,
  displayVerseForPage,
} from './novel-reader-model.js';
import {
  getHostViewport,
  highlightLineFields,
  layoutForViewport,
  lineFields,
  menuWindow,
} from './agent-layout.js';
import { createReadingHistory } from './reading-history.js';
import { createViewportSettings, resolveViewportBox } from './viewport-settings.js';
import { createViewportEditor, pageIndexForOffset, paginateText } from './ink-pager.js';
import { createIdempotencyKey, formatVerseSelectionLabel } from './dochub-client.js';
import { extractDisplaySentences } from './sentence-split.js';

export const BUCKET_SIZE = 100;
export const MAX_TRANSLATE_SENTENCES = 12;
export const AGENT_MARKER = 'RIN-AGENT-20261229-A';

const shortTitle = (title, limit = 12) => {
  const chars = Array.from(String(title || ''));
  if (chars.length <= limit) return String(title || '');
  return chars.slice(0, limit - 1).join('') + '…';
};

/**
 * Host-independent novel reading experience state machine.
 * - Cold launch: resumes last read book/chapter/position if local history exists, else opens shelf.
 * - Shelf: clicking a book with progress resumes directly; unread books open buckets (>100 ch) or chapters (<=100 ch).
 * - Reading Backspace: returns directly to current book's chapter grid (auto-focused on current chapter's 100-chapter bucket).
 * - History: deduplicated per book_id (1 latest entry per book).
 */
export function createNovelExperience({
  readBooks,
  readChapters,
  readChapter,
  translateSentences = null,
  clearCaches,
  onChange,
  dochubClient = null,
  onExit,
  preferenceStore,
  hostViewport,
  layout,
  enableViewport = true,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  selectionTimeoutMs = 8000,
  pairingPollIntervalMs = 2500,
  now = () => Date.now(),
} = {}) {
  let host = hostViewport && Number.isFinite(hostViewport.width) && Number.isFinite(hostViewport.height)
    ? { width: Math.floor(hostViewport.width), height: Math.floor(hostViewport.height) }
    : getHostViewport();
  const hasViewport = Boolean(enableViewport);
  const hasExit = typeof onExit === 'function';
  const canTranslate = typeof translateSentences === 'function';
  const canClipNotion = Boolean(dochubClient && typeof dochubClient.isConfigured === 'function' && dochubClient.isConfigured());
  const viewportSettings = createViewportSettings({ preferenceStore });
  let effectiveBox = hasViewport
    ? viewportSettings.resolve(host.height)
    : resolveViewportBox(host.height, { height: null, top: 0 });
  let currentLayout = layout || layoutForViewport(host.width, effectiveBox.height);

  const history = createReadingHistory({ preferenceStore, now });

  // Screen & mode state
  // screen: 'shelf' | 'buckets' | 'chapters' | 'reading' | 'history'
  // mode: 'library-list' | 'reading' | 'loading' | 'error' | 'history-empty' | 'shelf-empty'
  //     | 'reading-menu' | 'shelf-menu' | 'clip-select' | 'clip-confirm' | 'clip-saving' | 'clip-error'
  //     | 'notion-pairing' | 'notion-binding'
  let screen = 'shelf';
  let mode = 'loading';
  let visible = true;
  let disposed = false;
  let generation = 0;
  let timer = null;

  let books = [];
  let initialLaunchSettled = false;
  let currentBookId = '';
  let bucketIndex = 0;
  let chapterOrder = 'asc'; // 'asc' | 'desc'
  let bucketChaptersCache = new Map(); // `${bookId}:${bucketIndex}` -> [{ chapter_number, title, ... }]
  let activeBucketChapters = [];

  let chapter = null;
  let chapterDisplay = null;
  let pages = [];
  let pageIndex = 0;
  let reflowOffset = null;

  let choiceIndex = 0;
  let historyIndex = 0;
  let notice = '';
  let retry = null;
  let errorFallback = 'shelf'; // 'shelf' | 'reading' | 'library-list'

  // Notion clip & pairing state
  let clipCursorVerse = null;
  let clipSelectedVerses = new Set();
  let clipOriginPage = 0;
  let clipIdempotencyKey = '';
  let clipConfirmIndex = 0;
  let pairingCode = '';
  let pairingPollToken = '';
  let pairingTimer = null;
  let pairingAfterAction = '';
  let pairingStatus = '';
  let pairingError = '';
  let bindingChoiceIndex = 0;

  // Multi-sentence Gemini translation state (glasses display only, no Notion export)
  let translateSentenceList = [];
  let translateCursorId = null;
  let translateSelectedIds = new Set();
  let translateOriginPage = 0;
  let translateResultText = '';
  let translateResultPages = [];
  let translateResultPage = 0;
  let translateCached = false;
  let translateWaitingAsync = false;

  const viewportEditor = createViewportEditor({
    settings: viewportSettings,
    hostViewport: host,
    onChange(snap) { emitViewport(snap); },
    onDone() {
      effectiveBox = viewportSettings.resolve(host.height);
      const nextLayout = layoutForViewport(host.width, effectiveBox.height);
      applyLayout(nextLayout, false);
      if (!visible || disposed) return;
      emit();
    },
  });

  function clearTimer() {
    if (timer !== null) { clearTimeoutFn(timer); timer = null; }
  }
  function clearPairingTimer() {
    if (pairingTimer !== null) { clearTimeoutFn(pairingTimer); pairingTimer = null; }
  }
  function active(token) {
    return !disposed && visible && token === generation;
  }
  function currentBook() {
    return books.find((b) => b.book_id === currentBookId) || null;
  }

  function resetClipState() {
    clipCursorVerse = null;
    clipSelectedVerses = new Set();
    clipIdempotencyKey = '';
    clipConfirmIndex = 0;
  }

  function resetTranslateState() {
    translateSentenceList = [];
    translateCursorId = null;
    translateSelectedIds = new Set();
    translateResultText = '';
    translateResultPages = [];
    translateResultPage = 0;
    translateCached = false;
    translateWaitingAsync = false;
  }

  function selectedSentenceObjects() {
    if (!translateSelectedIds.size || !translateSentenceList.length) return [];
    return translateSentenceList.filter((item) => translateSelectedIds.has(item.id));
  }

  function translateHighlightRanges() {
    const ranges = [];
    for (const item of translateSentenceList) {
      const isSelected = translateSelectedIds.has(item.id);
      const isCursor = mode === 'translate-select' && item.id === translateCursorId;
      if (!isSelected && !isCursor) continue;
      ranges.push({ start: item.start_utf16, end: item.end_utf16 });
    }
    return ranges;
  }

  function ensureSentenceVisible(sentenceId) {
    if (!pages.length || !translateSentenceList.length) return;
    const target = translateSentenceList.find((item) => item.id === sentenceId);
    if (!target) return;
    const page = pages[pageIndex];
    if (!page || target.end_utf16 <= page.start_utf16 || target.start_utf16 >= page.end_utf16) {
      const found = pages.findIndex((p) => target.end_utf16 > p.start_utf16 && target.start_utf16 < p.end_utf16);
      if (found >= 0) pageIndex = found;
    }
  }

  function selectableVerses() {
    const all = (chapterDisplay?.verses || []).filter((item) => typeof item.text === 'string' && item.text.length > 0);
    const numbered = all.filter((item) => item.verse >= 1);
    return numbered.length ? numbered : all;
  }

  function selectedVerseObjects() {
    if (!clipSelectedVerses.size) return [];
    return selectableVerses().filter((item) => clipSelectedVerses.has(item.verse));
  }

  function clipHighlightRanges() {
    const list = selectableVerses();
    const ranges = [];
    for (const item of list) {
      const isSelected = clipSelectedVerses.has(item.verse);
      const isCursor = mode === 'clip-select' && item.verse === clipCursorVerse;
      if (!isSelected && !isCursor) continue;
      if (!isCursor) {
        ranges.push({ start: item.start_utf16, end: item.end_utf16 });
        continue;
      }
      const displaySlice = chapterDisplay?.text ? chapterDisplay.text.slice(item.start_utf16, item.end_utf16) : '';
      const badgeMatch = displaySlice.match(/^\[\d+\]\s*/);
      const badgeLen = badgeMatch ? badgeMatch[0].length : Math.min(3, item.end_utf16 - item.start_utf16);
      if (isSelected) {
        if (item.start_utf16 + badgeLen < item.end_utf16) {
          ranges.push({ start: item.start_utf16 + badgeLen, end: item.end_utf16 });
        } else {
          ranges.push({ start: item.start_utf16, end: item.end_utf16 });
        }
      } else {
        ranges.push({ start: item.start_utf16, end: Math.min(item.end_utf16, item.start_utf16 + Math.max(1, badgeLen)) });
      }
    }
    return ranges;
  }

  function ensureVerseVisible(verseNum) {
    if (!chapterDisplay || !pages.length) return;
    const page = pages[pageIndex];
    const target = chapterDisplay.verses.find((item) => item.verse === verseNum);
    if (!target) return;
    if (!page || target.end_utf16 <= page.start_utf16 || target.start_utf16 >= page.end_utf16) {
      pageIndex = displayPageIndexForVerse(chapterDisplay, verseNum);
    }
  }

  function getReadingMenuItems() {
    const items = [
      { id: 'chapters', label: '章节目录', right: chapter ? `第${chapter.chapter}章` : '' },
      { id: 'shelf', label: '回到书架', right: books.length ? `${books.length}本` : '' },
    ];
    if (canTranslate && chapter) {
      items.push({ id: 'translate', label: '翻译句子', right: '长按直达' });
    }
    if (canClipNotion && chapter) {
      const binding = dochubClient.getBinding();
      items.push({ id: 'clip', label: '摘录到 Notion', right: binding ? shortTitle(binding.targetTitle || '已绑定', 8) : '去绑定' });
    }
    if (hasViewport) {
      items.push({ id: 'viewport', label: '视窗设置', right: `${effectiveBox.height}px` });
    }
    if (canClipNotion) {
      items.push({ id: 'binding', label: 'Notion 绑定', right: dochubClient.isBound() ? '已绑定' : '未绑定' });
    }
    if (hasExit) {
      items.push({ id: 'exit', label: '退出 Agent', right: '' });
    }
    return items;
  }

  function getShelfMenuItems() {
    const items = [];
    if (screen === 'buckets' || screen === 'chapters') {
      items.push({ id: 'order', label: '章节排序', right: chapterOrder === 'asc' ? '正序 → 倒序' : '倒序 → 正序' });
    }
    items.push({ id: 'refresh', label: '刷新书架', right: '' });
    if (hasViewport) {
      items.push({ id: 'viewport', label: '视窗设置', right: `${effectiveBox.height}px` });
    }
    if (canClipNotion) {
      items.push({ id: 'binding', label: 'Notion 绑定', right: dochubClient.isBound() ? '已绑定' : '未绑定' });
    }
    if (hasExit) {
      items.push({ id: 'exit', label: '退出 Agent', right: '' });
    }
    return items;
  }

  function recordCurrentChapter() {
    if (!chapter || !chapterDisplay || !pages.length) return;
    const currentPage = pages[pageIndex];
    const verseObj = displayVerseForPage(chapterDisplay, pageIndex);
    const bookMeta = currentBook();
    history.record({
      book_id: chapter.book_id,
      bookTitle: bookMeta?.title || chapter.book_title || chapter.book_id,
      chapter: chapter.chapter,
      chapterTitle: chapter.title || `第${chapter.chapter}章`,
      chapterCount: bookMeta?.chapter_count || chapter.chapter_count || null,
      pageIndex,
      offsetUtf16: currentPage?.start_utf16 || 0,
      verse: verseObj ? verseObj.verse : null,
      columns: currentLayout.columns,
      lines: currentLayout.lines,
    });
  }

  function applyLayout(next, shouldEmit = true) {
    if (disposed) return;
    const changed = next.columns !== currentLayout.columns || next.lines !== currentLayout.lines;
    if (changed) {
      const offset = reflowOffset === null ? (pages[pageIndex]?.start_utf16 || 0) : reflowOffset;
      if (chapter) {
        reflowOffset = offset;
        const nextDisplay = buildDisplayNovelPages(chapter, next);
        const nextPages = nextDisplay.pages;
        pageIndex = pageIndexForOffset(nextPages, offset);
        chapterDisplay = nextDisplay;
        pages = nextPages;
        if (translateSentenceList.length) {
          translateSentenceList = extractDisplaySentences(nextDisplay);
        }
      }
      if (translateResultText) {
        translateResultPages = paginateText(translateResultText, next);
        translateResultPage = Math.max(0, Math.min(translateResultPages.length - 1, translateResultPage));
      }
      currentLayout = next;
      if (screen === 'reading' && chapter) recordCurrentChapter();
    }
    if (shouldEmit && !viewportEditor.isActive()) emit();
  }

  function emitViewport(snap = viewportEditor.getSnapshot()) {
    if (!visible || disposed || !snap.active) return;
    onChange({
      mode: snap.mode === 'height' ? 'viewport-height' : 'viewport-position',
      screen,
      titleLabel: snap.title,
      sectionLabel: snap.sectionLabel,
      ...lineFields(snap.guideLines),
      ...highlightLineFields(),
      rowCount: snap.layout.lines,
      listRow: -1,
      choiceIndex: 0,
      notice: '',
      statusLabel: '',
      menuItems: [],
      menuStart: 0,
      menuEnd: 8,
      hostWidth: host.width,
      viewportHeight: snap.viewportHeight,
      viewportTop: snap.viewportTop,
      viewportEditing: true,
      canClipNotion,
      canAdjustViewport: hasViewport,
      canExit: hasExit,
      marker: AGENT_MARKER,
    });
  }

  function emit() {
    if (!visible || disposed || viewportEditor.isActive()) return;
    const book = currentBook();
    const historyEntries = history.list();
    let title = '小说书架';
    let section = '';
    let lines = [];
    let selectedRow = -1;
    let hlFields = highlightLineFields();

    if (screen === 'history') {
      title = '阅读历史';
      if (historyEntries.length) {
        historyIndex = Math.max(0, Math.min(historyEntries.length - 1, historyIndex));
        section = `${historyIndex + 1}/${historyEntries.length}`;
        const start = Math.floor(historyIndex / currentLayout.lines) * currentLayout.lines;
        lines = historyEntries.slice(start, start + currentLayout.lines).map((entry) => {
          const found = books.find((b) => b.book_id === entry.book_id);
          const bTitle = shortTitle(found?.title || entry.bookTitle || entry.book_id, 8);
          const totalCh = found?.chapter_count || entry.chapterCount;
          const pct = totalCh ? ` ${Math.max(1, Math.round((entry.chapter / totalCh) * 100))}%` : '';
          return `${bTitle} 第${entry.chapter}章${pct}`;
        });
        selectedRow = historyIndex - start;
      } else {
        section = '按书去重';
      }
    } else if (screen === 'reading' && chapter) {
      title = shortTitle(book?.title || chapter.book_title || '小说阅读', 12);
      section = `第${chapter.chapter}章 ${pageIndex + 1}/${pages.length || '—'}`;
      if (mode === 'translate-result') {
        const resPage = translateResultPages[translateResultPage];
        lines = (resPage?.lines || []).map((line) => line.replace(/(?:\r\n|\r|\n)$/, ''));
      } else {
        const currentPage = pages[pageIndex];
        lines = (currentPage?.lines || []).map((line) => line.replace(/(?:\r\n|\r|\n)$/, ''));
        if (['clip-select', 'clip-confirm', 'clip-saving', 'clip-error'].includes(mode) && chapterDisplay && currentPage) {
          hlFields = highlightLineFields(currentPage.lines, currentPage.start_utf16, clipHighlightRanges());
        } else if (mode === 'translate-select' && chapterDisplay && currentPage) {
          hlFields = highlightLineFields(currentPage.lines, currentPage.start_utf16, translateHighlightRanges());
        }
      }
      if (mode === 'reading' && notice) title = notice;
    } else if (screen === 'buckets' && book) {
      title = `${shortTitle(book.title, 10)}（${book.chapter_count}章）`;
      section = chapterOrder === 'asc' ? '正序' : '倒序';
    } else if (screen === 'chapters' && book) {
      title = shortTitle(book.title, 12);
      section = `共${book.chapter_count}章`;
    }

    const selVerses = selectedVerseObjects();
    const selNums = selVerses.map((item) => item.verse);
    const clipRange = formatVerseSelectionLabel(selNums);
    const clipSummary = (clipRange && chapter)
      ? `${shortTitle(book?.title || chapter.book_title || '', 8)} 第${chapter.chapter}章:${shortTitle(clipRange, 12)}（共${selVerses.length}节）`
      : '';

    let menuItems = [];
    if (mode === 'reading-menu') {
      title = '阅读选项';
      section = '';
      menuItems = getReadingMenuItems();
    } else if (mode === 'shelf-menu') {
      title = '书架与目录选项';
      section = '';
      menuItems = getShelfMenuItems();
    } else if (mode === 'clip-select') {
      const cursorSelected = clipCursorVerse !== null && clipSelectedVerses.has(clipCursorVerse);
      if (selVerses.length > 0) {
        title = `已选 ${shortTitle(clipRange, 12)}（${selVerses.length}节）`;
        section = `第${clipCursorVerse ?? ''}节${cursorSelected ? '✓' : ''} · 双击提交`;
      } else {
        title = `摘录选节 · 第${clipCursorVerse ?? ''}节`;
        section = '单击勾选 · 双击退出';
      }
    } else if (mode === 'clip-confirm') {
      title = `确认摘录 · 第${chapter?.chapter || ''}章:${shortTitle(clipRange, 10)}`;
      section = `共${selVerses.length}节`;
    } else if (mode === 'clip-saving') {
      title = '正在摘录到 Notion';
      section = '';
    } else if (mode === 'clip-error') {
      title = '摘录未完成';
      section = '';
    } else if (mode === 'translate-select') {
      const selCount = translateSelectedIds.size;
      const curNum = translateCursorId !== null ? translateCursorId + 1 : 1;
      const curSelected = translateCursorId !== null && translateSelectedIds.has(translateCursorId);
      if (notice) {
        title = notice;
        section = `已选${selCount}句 · 双击翻译`;
      } else if (selCount > 0) {
        title = `已选 ${selCount} 句（第${curNum}句${curSelected ? '✓' : ''}）`;
        section = '单击增减 · 双击翻译';
      } else {
        title = `翻译选句 · 第${curNum}句`;
        section = '单击勾选 · 双击退出';
      }
    } else if (mode === 'translate-loading') {
      title = translateWaitingAsync ? '云端继续生成中…' : `正在翻译（${translateSelectedIds.size}句）…`;
      section = translateWaitingAsync ? '请稍候 · 双击取消' : 'Gemini Flash';
    } else if (mode === 'translate-result') {
      title = `译文（${translateSelectedIds.size}句）${translateCached ? '·缓存' : ''}`;
      section = `${translateResultPage + 1}/${translateResultPages.length || 1} · 双击回正文`;
    } else if (mode === 'translate-error') {
      title = '翻译未完成';
      section = '单击重试 · 双击重选';
    } else if (mode === 'notion-pairing') {
      title = '绑定 Notion（DocHub）';
      section = pairingCode ? '10分钟内有效' : '';
    } else if (mode === 'notion-binding') {
      title = 'Notion 绑定设置';
      section = dochubClient?.isBound() ? '已绑定' : '未绑定';
      const bound = Boolean(dochubClient?.isBound());
      menuItems = bound
        ? [
          { id: 'rebind', label: '重新短码绑定', right: '' },
          { id: 'unbind', label: '清除本机绑定', right: '' },
          { id: 'back', label: '返回', right: '' },
        ]
        : [
          { id: 'rebind', label: '开始短码绑定', right: '' },
          { id: 'back', label: '返回', right: '' },
        ];
    } else if (mode === 'loading') {
      title = '正在读取…';
      section = '';
    } else if (mode === 'error') {
      title = '读取未完成';
      section = '';
    } else if (mode === 'shelf-empty') {
      title = '小说书架';
      section = '0 本';
    }

    const activeChoice = mode === 'notion-binding' ? bindingChoiceIndex : choiceIndex;
    const bounds = menuWindow(menuItems.length || 1, activeChoice, effectiveBox.height);
    const notionBinding = canClipNotion ? dochubClient.getBinding() : null;
    const progressMap = Object.fromEntries(historyEntries.map((entry) => [entry.book_id, entry]));

    onChange({
      mode,
      screen,
      titleLabel: title,
      sectionLabel: section,
      ...lineFields(lines),
      ...hlFields,
      rowCount: currentLayout.lines,
      listRow: selectedRow,
      choiceIndex: activeChoice,
      notice,
      statusLabel: '',
      menuItems,
      ...bounds,
      canTranslate,
      canClipNotion,
      canAdjustViewport: hasViewport,
      canExit: hasExit,
      translateCursorId,
      translateSelectedCount: translateSelectedIds.size,
      translateResultPage,
      translateResultPageCount: translateResultPages.length,
      notionBound: Boolean(notionBinding),
      notionTargetTitle: shortTitle(notionBinding?.targetTitle || '', 12),
      notionPersistence: canClipNotion ? dochubClient.getPersistence() : 'session',
      pairingCode,
      pairingStatus,
      pairingError,
      clipCursorVerse,
      clipSelectedVerses: selNums,
      clipSummary,
      clipConfirmIndex,
      hostWidth: host.width,
      viewportHeight: effectiveBox.height,
      viewportTop: effectiveBox.top,
      viewportEditing: false,
      catalogBooks: books.map((b) => ({ ...b })),
      progressByBook: progressMap,
      currentBookMeta: book ? { ...book } : null,
      currentBookProgress: book ? (progressMap[book.book_id] || null) : null,
      bucketIndex,
      bucketSize: BUCKET_SIZE,
      chapterOrder,
      bucketChapters: activeBucketChapters.slice(),
      bookId: book?.book_id || chapter?.book_id || '',
      chapterNumber: chapter?.chapter || null,
      pageIndex,
      pageCount: pages.length,
      historyIndex,
      historyCount: historyEntries.length,
      historyPersistence: history.persistence(),
      marker: AGENT_MARKER,
    });
  }

  function armMenuTimer() {
    clearTimer();
    timer = setTimeoutFn(() => {
      timer = null;
      if (mode === 'reading-menu') {
        mode = 'reading';
        emit();
      } else if (mode === 'shelf-menu') {
        mode = books.length ? 'library-list' : 'shelf-empty';
        emit();
      }
    }, selectionTimeoutMs);
  }

  function fail(error, again, fallback = 'shelf') {
    mode = 'error';
    notice = error?.message || '小说数据读取失败，请重试';
    retry = again;
    errorFallback = fallback;
    emit();
  }

  async function ensureBooksLoaded({ bypassCache = false } = {}) {
    if (!bypassCache && books.length) return books;
    const list = await readBooks({ bypassCache });
    books = list;
    return list;
  }

  async function showShelf({ bypassCache = false, initialNotice = '' } = {}) {
    if (disposed || !visible) return;
    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    screen = 'shelf';
    notice = initialNotice;
    retry = null;
    if (!bypassCache && books.length) {
      generation++;
      initialLaunchSettled = true;
      mode = 'library-list';
      emit();
      return;
    }
    const token = ++generation;
    mode = 'loading';
    emit();
    try {
      if (bypassCache && typeof clearCaches === 'function') {
        clearCaches();
        bucketChaptersCache.clear();
      }
      const list = await ensureBooksLoaded({ bypassCache });
      if (!active(token)) return;
      initialLaunchSettled = true;
      notice = initialNotice;
      mode = list.length ? 'library-list' : 'shelf-empty';
      emit();
    } catch (error) {
      if (active(token)) fail(error, () => showShelf({ bypassCache }), 'shelf');
    }
  }

  async function openBucketChapters(targetBookId, targetBucketIndex) {
    if (disposed || !visible) return false;
    const book = books.find((b) => b.book_id === targetBookId);
    if (!book) return showShelf({ initialNotice: '未找到该书籍' });

    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    currentBookId = book.book_id;
    const maxBucket = Math.max(0, Math.ceil(book.chapter_count / BUCKET_SIZE) - 1);
    bucketIndex = Math.max(0, Math.min(maxBucket, targetBucketIndex));
    screen = 'chapters';
    notice = '';
    retry = null;

    const cacheKey = `${book.book_id}:${bucketIndex}`;
    if (bucketChaptersCache.has(cacheKey)) {
      activeBucketChapters = bucketChaptersCache.get(cacheKey);
      mode = 'library-list';
      emit();
      return true;
    }

    const token = ++generation;
    activeBucketChapters = [];
    mode = 'loading';
    emit();
    try {
      const offset = bucketIndex * BUCKET_SIZE;
      const result = await readChapters(book.book_id, { offset, limit: BUCKET_SIZE, order: 'asc' });
      if (!active(token)) return false;
      activeBucketChapters = result.chapters || [];
      bucketChaptersCache.set(cacheKey, activeBucketChapters);
      mode = 'library-list';
      emit();
      return true;
    } catch (error) {
      if (active(token)) fail(error, () => openBucketChapters(targetBookId, bucketIndex), 'shelf');
      return false;
    }
  }

  function openBuckets(targetBookId = currentBookId) {
    if (disposed || !visible) return false;
    const book = books.find((b) => b.book_id === targetBookId);
    if (!book) return showShelf();
    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    currentBookId = book.book_id;
    if (book.chapter_count <= BUCKET_SIZE) {
      return openBucketChapters(book.book_id, 0);
    }
    screen = 'buckets';
    mode = 'library-list';
    notice = '';
    retry = null;
    emit();
    return true;
  }

  function openChaptersForCurrentReading() {
    if (!chapter) return showShelf();
    const book = books.find((b) => b.book_id === chapter.book_id);
    if (!book) return showShelf();
    const targetBucket = book.chapter_count > BUCKET_SIZE
      ? Math.floor((chapter.chapter - 1) / BUCKET_SIZE)
      : 0;
    return openBucketChapters(book.book_id, targetBucket);
  }

  async function openChapter(bookId, chapterNumber, { fromEnd = false, resumeHistory = null } = {}) {
    if (disposed || !visible) return false;
    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    const token = ++generation;
    const returnFallback = screen === 'reading' && chapter ? 'reading' : 'shelf';
    mode = 'loading';
    notice = '';
    retry = null;
    emit();
    const again = () => openChapter(bookId, chapterNumber, { fromEnd, resumeHistory });
    try {
      // Load bookshelf metadata and target chapter in parallel so cold-launch resume is fast
      const booksPromise = !books.length
        ? ensureBooksLoaded().catch(() => null)
        : Promise.resolve(books);
      const nextChapter = await readChapter(bookId, chapterNumber);
      await booksPromise;
      if (!active(token)) return false;

      // Ensure currentBookId points to this book even if catalog hasn't been loaded yet
      currentBookId = nextChapter.book_id;
      if (!books.some((b) => b.book_id === nextChapter.book_id)) {
        books.push({
          book_id: nextChapter.book_id,
          title: nextChapter.book_title,
          author: '',
          summary: '',
          category: '',
          source_format: nextChapter.source?.format || 'txt',
          chapter_count: nextChapter.chapter_count,
          verse_count: nextChapter.verses.length,
          total_chars: nextChapter.text.length,
        });
      }

      const nextDisplay = buildDisplayNovelPages(nextChapter, currentLayout);
      const nextPages = nextDisplay.pages;
      let nextPageIndex = fromEnd ? nextPages.length - 1 : 0;

      if (resumeHistory) {
        if (resumeHistory.columns === currentLayout.columns
          && resumeHistory.lines === currentLayout.lines
          && resumeHistory.pageIndex < nextPages.length) {
          nextPageIndex = resumeHistory.pageIndex;
        } else if (resumeHistory.offsetUtf16 > 0) {
          nextPageIndex = pageIndexForOffset(nextPages, resumeHistory.offsetUtf16);
        } else if (resumeHistory.verse !== null && resumeHistory.verse !== undefined
          && nextChapter.verses.some((v) => v.verse === resumeHistory.verse)) {
          nextPageIndex = displayPageIndexForVerse(nextDisplay, resumeHistory.verse);
        } else {
          nextPageIndex = Math.max(0, Math.min(nextPages.length - 1, resumeHistory.pageIndex || 0));
        }
      }

      chapter = nextChapter;
      chapterDisplay = nextDisplay;
      pages = nextPages;
      pageIndex = Math.max(0, nextPageIndex);
      reflowOffset = null;
      bucketIndex = Math.floor((nextChapter.chapter - 1) / BUCKET_SIZE);
      screen = 'reading';
      mode = 'reading';
      initialLaunchSettled = true;
      recordCurrentChapter();
      emit();
      return true;
    } catch (error) {
      if (!active(token)) return false;
      if (resumeHistory && (error?.code === 'NO_BOOK' || error?.code === 'NO_CHAPTER')) {
        history.removeBook(bookId);
        return showShelf({ initialNotice: '上次阅读的书籍或章节已下架，已回到书架' });
      }
      fail(error, again, returnFallback);
      return false;
    }
  }

  function selectBookById(bookId) {
    if (disposed || !visible || screen !== 'shelf' || mode !== 'library-list') return false;
    const book = books.find((b) => b.book_id === bookId);
    if (!book) return false;
    currentBookId = book.book_id;
    const saved = history.getBook(book.book_id);
    // Confirmed UX: books with saved progress (or 1-chapter books) resume directly!
    if (saved) {
      const safeChapter = Math.min(saved.chapter, book.chapter_count);
      return openChapter(book.book_id, safeChapter, { resumeHistory: saved });
    }
    if (book.chapter_count === 1) {
      return openChapter(book.book_id, 1);
    }
    return openBuckets(book.book_id);
  }

  function selectBucket(targetBucketIndex) {
    if (disposed || !visible || screen !== 'buckets' || mode !== 'library-list') return false;
    return openBucketChapters(currentBookId, targetBucketIndex);
  }

  function selectChapter(chapterNumber) {
    if (disposed || !visible || screen !== 'chapters' || mode !== 'library-list') return false;
    const book = currentBook();
    if (!book) return false;
    const num = Math.floor(Number(chapterNumber));
    if (!Number.isSafeInteger(num) || num < 1 || num > book.chapter_count) return false;
    return openChapter(book.book_id, num);
  }

  function resumeCurrentBook() {
    const book = currentBook();
    if (!book) return false;
    const saved = history.getBook(book.book_id);
    if (!saved) return openChapter(book.book_id, 1);
    return openChapter(book.book_id, Math.min(saved.chapter, book.chapter_count), { resumeHistory: saved });
  }

  function toggleChapterOrder() {
    chapterOrder = chapterOrder === 'asc' ? 'desc' : 'asc';
    emit();
    return chapterOrder;
  }

  function openHistory() {
    if (disposed || !visible) return false;
    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    screen = 'history';
    historyIndex = 0;
    notice = '';
    retry = null;
    mode = history.list().length ? 'library-list' : 'history-empty';
    emit();
    return true;
  }

  function openViewportSettings() {
    if (disposed || !visible || !hasViewport) return false;
    clearTimer();
    clearPairingTimer();
    if (mode === 'reading-menu') mode = 'reading';
    else if (mode === 'shelf-menu') mode = books.length ? 'library-list' : 'shelf-empty';
    effectiveBox = viewportSettings.resolve(host.height);
    viewportEditor.open(host);
    return true;
  }

  function requestExit() {
    if (disposed || !visible || !hasExit) return false;
    generation++;
    clearTimer();
    clearPairingTimer();
    resetClipState();
    resetTranslateState();
    if (mode === 'reading-menu') { mode = 'reading'; emit(); }
    else if (mode === 'shelf-menu') { mode = books.length ? 'library-list' : 'shelf-empty'; emit(); }
    return onExit();
  }

  function openMenu() {
    if (disposed || !visible || viewportEditor.isActive()) return false;
    if (screen === 'reading' && mode === 'reading') {
      mode = 'reading-menu';
      choiceIndex = 0;
      notice = '';
      emit();
      armMenuTimer();
      return true;
    }
    if ((screen === 'shelf' || screen === 'buckets' || screen === 'chapters') && (mode === 'library-list' || mode === 'shelf-empty')) {
      mode = 'shelf-menu';
      choiceIndex = 0;
      notice = '';
      emit();
      armMenuTimer();
      return true;
    }
    return false;
  }

  // ---------- Notion Pairing & Per-Verse Clipping ----------
  async function startNotionPairing(afterAction = 'bind-only', initialNotice = '') {
    if (disposed || !visible || !canClipNotion) return false;
    clearTimer();
    clearPairingTimer();
    const token = ++generation;
    pairingAfterAction = afterAction;
    pairingCode = '';
    pairingPollToken = '';
    pairingStatus = '正在获取绑定短码…';
    pairingError = '';
    notice = initialNotice;
    mode = 'notion-pairing';
    emit();
    try {
      const started = await dochubClient.startPairing('Rokid Glasses');
      if (!active(token) || mode !== 'notion-pairing') return false;
      pairingCode = started.shortCode;
      pairingPollToken = started.pollToken;
      pairingStatus = '等待 PC 端确认绑定…';
      pairingError = '';
      emit();

      const schedulePoll = () => {
        clearPairingTimer();
        pairingTimer = setTimeoutFn(async () => {
          pairingTimer = null;
          if (!active(token) || mode !== 'notion-pairing' || !pairingPollToken) return;
          try {
            const polled = await dochubClient.pollPairing(pairingPollToken);
            if (!active(token) || mode !== 'notion-pairing') return;
            if (polled?.status === 'confirmed') {
              const title = shortTitle(polled.targetTitle || dochubClient.getBinding()?.targetTitle || 'Notion', 10);
              pairingCode = '';
              pairingPollToken = '';
              pairingStatus = '';
              pairingError = '';
              if (pairingAfterAction === 'retry-save' && clipSelectedVerses.size > 0) {
                notice = `已绑定：${title}`;
                await saveNotionClip();
              } else if (pairingAfterAction === 'clip' && screen === 'reading' && chapter) {
                startNotionClip(`已绑定：${title}`);
              } else {
                mode = screen === 'reading' ? 'reading' : 'library-list';
                notice = `已绑定：${title}`;
                emit();
              }
              return;
            }
            if (polled?.status === 'expired') {
              pairingCode = '';
              pairingPollToken = '';
              pairingStatus = '';
              pairingError = '短码已过期，单击重新获取';
              emit();
              return;
            }
            schedulePoll();
          } catch (error) {
            if (!active(token) || mode !== 'notion-pairing') return;
            pairingCode = '';
            pairingPollToken = '';
            pairingStatus = '';
            pairingError = error?.message || '检查绑定状态失败，单击重试';
            emit();
          }
        }, pairingPollIntervalMs);
      };
      schedulePoll();
      return true;
    } catch (error) {
      if (!active(token)) return false;
      pairingCode = '';
      pairingPollToken = '';
      pairingStatus = '';
      pairingError = error?.message || '获取配对短码失败，单击重试';
      emit();
      return false;
    }
  }

  function startNotionClip(initialNotice = '') {
    if (disposed || !visible || !canClipNotion || screen !== 'reading' || !chapter) return false;
    clearTimer();
    clearPairingTimer();
    if (!dochubClient.isBound()) return startNotionPairing('clip', initialNotice);
    const list = selectableVerses();
    if (!list.length) {
      mode = 'reading';
      notice = '本章没有可摘录的内容';
      emit();
      return false;
    }
    clipOriginPage = pageIndex;
    const currentPage = pages[pageIndex];
    const onPage = currentPage
      ? list.find((item) => item.end_utf16 > currentPage.start_utf16 && item.start_utf16 < currentPage.end_utf16)
      : null;
    clipCursorVerse = (onPage || list[0]).verse;
    clipSelectedVerses = new Set();
    clipIdempotencyKey = '';
    clipConfirmIndex = 0;
    notice = initialNotice;
    mode = 'clip-select';
    ensureVerseVisible(clipCursorVerse);
    emit();
    return true;
  }

  async function saveNotionClip() {
    if (disposed || !visible || !canClipNotion || screen !== 'reading' || !chapter) return false;
    const verses = selectedVerseObjects();
    if (!verses.length) {
      mode = 'clip-select';
      emit();
      return false;
    }
    clearTimer();
    clearPairingTimer();
    const token = ++generation;
    const verseNums = verses.map((item) => item.verse);
    const rangeLabel = formatVerseSelectionLabel(verseNums);
    if (!clipIdempotencyKey) {
      clipIdempotencyKey = createIdempotencyKey(`n${chapter.book_id}c${chapter.chapter}v${verses.length}`);
    }
    mode = 'clip-saving';
    notice = '';
    emit();
    try {
      const result = await dochubClient.appendNovelClip({
        bookTitle: currentBook()?.title || chapter.book_title,
        chapter: chapter.chapter,
        chapterTitle: chapter.title,
        verses,
        idempotencyKey: clipIdempotencyKey,
      });
      if (!active(token)) return false;
      resetClipState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, clipOriginPage));
      mode = 'reading';
      const target = result?.targetTitle ? `（${shortTitle(result.targetTitle, 8)}）` : '';
      notice = `已摘录 第${chapter.chapter}章:${rangeLabel}${target}`;
      emit();
      return true;
    } catch (error) {
      if (!active(token)) return false;
      if (error?.isDeviceRevoked || error?.code === 'NOT_BOUND') {
        return startNotionPairing('retry-save', '绑定已失效，请重新配对');
      }
      mode = 'clip-error';
      notice = error?.message || '摘录到 Notion 失败，请重试';
      emit();
      return false;
    }
  }

  function openNotionBinding() {
    if (disposed || !visible || !canClipNotion) return false;
    clearTimer();
    clearPairingTimer();
    bindingChoiceIndex = 0;
    notice = '';
    mode = 'notion-binding';
    emit();
    return true;
  }

  // ---------- Multi-Sentence Translation (Gemini Flash, Glasses Display Only) ----------
  function startTranslateSelect() {
    if (disposed || !visible || !canTranslate || screen !== 'reading' || !chapter || !chapterDisplay) return false;
    clearTimer();
    clearPairingTimer();
    const list = extractDisplaySentences(chapterDisplay);
    if (!list.length) {
      mode = 'reading';
      notice = '本章没有可翻译的句子';
      emit();
      return false;
    }
    translateOriginPage = pageIndex;
    translateSentenceList = list;
    const currentPage = pages[pageIndex];
    const onPage = currentPage
      ? list.find((item) => item.end_utf16 > currentPage.start_utf16 && item.start_utf16 < currentPage.end_utf16)
      : null;
    translateCursorId = (onPage || list[0]).id;
    translateSelectedIds = new Set();
    translateResultText = '';
    translateResultPages = [];
    translateResultPage = 0;
    translateCached = false;
    notice = '';
    mode = 'translate-select';
    ensureSentenceVisible(translateCursorId);
    emit();
    return true;
  }

  async function runTranslation() {
    if (disposed || !visible || !canTranslate || screen !== 'reading' || !chapter) return false;
    const selected = selectedSentenceObjects();
    if (!selected.length) {
      mode = 'translate-select';
      emit();
      return false;
    }
    clearTimer();
    clearPairingTimer();
    const token = ++generation;
    const firstId = selected[0].id;
    const contextBefore = firstId > 0 ? (translateSentenceList[firstId - 1]?.text || '') : '';
    mode = 'translate-loading';
    translateWaitingAsync = false;
    notice = '';
    emit();
    try {
      const result = await translateSentences({
        sentences: selected.map((s) => s.text),
        contextBefore,
        targetLang: 'zh-CN',
        isCancelled: () => !active(token),
        onProgress: () => {
          if (!active(token) || translateWaitingAsync) return;
          translateWaitingAsync = true;
          emit();
        },
      });
      if (!active(token)) return false;
      translateWaitingAsync = false;
      translateResultText = result.translation;
      translateResultPages = paginateText(translateResultText, currentLayout);
      translateResultPage = 0;
      translateCached = Boolean(result.cached);
      mode = 'translate-result';
      notice = '';
      emit();
      return true;
    } catch (error) {
      if (!active(token)) return false;
      mode = 'translate-error';
      notice = error?.message || '翻译失败，请重试';
      emit();
      return false;
    }
  }

  function executeMenuItem(id) {
    clearTimer();
    if (id === 'chapters') return openChaptersForCurrentReading();
    if (id === 'shelf') return showShelf();
    if (id === 'translate') return startTranslateSelect();
    if (id === 'clip') return startNotionClip();
    if (id === 'viewport') return openViewportSettings();
    if (id === 'binding') return openNotionBinding();
    if (id === 'order') {
      mode = 'library-list';
      return toggleChapterOrder();
    }
    if (id === 'refresh') return showShelf({ bypassCache: true });
    if (id === 'exit') return requestExit();
    return false;
  }

  function activate() {
    if (disposed || !visible) return;
    if (viewportEditor.isActive()) { viewportEditor.confirm(); return; }
    if (mode === 'loading' || mode === 'clip-saving' || mode === 'translate-loading') return;
    if (mode === 'error') return retry?.();
    if (mode === 'translate-select') {
      if (translateCursorId === null) return;
      if (translateSelectedIds.has(translateCursorId)) {
        translateSelectedIds.delete(translateCursorId);
        notice = '';
      } else if (translateSelectedIds.size >= MAX_TRANSLATE_SENTENCES) {
        notice = `最多一次选择 ${MAX_TRANSLATE_SENTENCES} 句`;
      } else {
        translateSelectedIds.add(translateCursorId);
        notice = '';
      }
      emit();
      return;
    }
    if (mode === 'translate-result') {
      mode = 'translate-select';
      notice = '';
      if (translateCursorId !== null) ensureSentenceVisible(translateCursorId);
      emit();
      return;
    }
    if (mode === 'translate-error') return runTranslation();
    if (mode === 'clip-select') {
      if (clipCursorVerse === null) return;
      if (clipSelectedVerses.has(clipCursorVerse)) clipSelectedVerses.delete(clipCursorVerse);
      else clipSelectedVerses.add(clipCursorVerse);
      clipIdempotencyKey = '';
      notice = '';
      emit();
      return;
    }
    if (mode === 'clip-confirm') {
      if (clipConfirmIndex === 0) return saveNotionClip();
      if (clipConfirmIndex === 1) { mode = 'clip-select'; notice = ''; emit(); return; }
      resetClipState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, clipOriginPage));
      mode = 'reading';
      notice = '';
      emit();
      return;
    }
    if (mode === 'clip-error') return saveNotionClip();
    if (mode === 'notion-pairing') {
      if (pairingError || !pairingCode) return startNotionPairing(pairingAfterAction || 'bind-only');
      return;
    }
    if (mode === 'notion-binding') {
      const bound = Boolean(dochubClient?.isBound());
      if (bindingChoiceIndex === 0) return startNotionPairing('bind-only');
      if (bound && bindingChoiceIndex === 1) {
        dochubClient.clearBinding();
        bindingChoiceIndex = 0;
        notice = '已清除本机 Notion 绑定';
        emit();
        return;
      }
      mode = screen === 'reading' ? 'reading' : (books.length ? 'library-list' : 'shelf-empty');
      notice = '';
      emit();
      return;
    }
    if (mode === 'reading-menu') {
      const items = getReadingMenuItems();
      const item = items[choiceIndex];
      if (item) return executeMenuItem(item.id);
      return;
    }
    if (mode === 'shelf-menu') {
      const items = getShelfMenuItems();
      const item = items[choiceIndex];
      if (item) return executeMenuItem(item.id);
      return;
    }
    if (screen === 'history') {
      const entry = history.list()[historyIndex];
      if (!entry) return;
      return openChapter(entry.book_id, entry.chapter, { resumeHistory: entry });
    }
    if (screen === 'reading') {
      openMenu();
      return;
    }
    if (screen === 'shelf' || screen === 'buckets' || screen === 'chapters') {
      openMenu();
    }
  }

  function navigate(delta) {
    if (viewportEditor.isActive()) { viewportEditor.step(delta); return; }
    if (mode === 'loading' || mode === 'clip-saving' || mode === 'translate-loading' || mode === 'notion-pairing' || mode === 'clip-error' || mode === 'translate-error') return;
    if (mode === 'translate-select') {
      if (!translateSentenceList.length) return;
      const idx = Math.max(0, translateSentenceList.findIndex((item) => item.id === translateCursorId));
      const next = translateSentenceList[Math.max(0, Math.min(translateSentenceList.length - 1, idx + delta))];
      translateCursorId = next.id;
      notice = '';
      ensureSentenceVisible(translateCursorId);
      emit();
      return;
    }
    if (mode === 'translate-result') {
      if (!translateResultPages.length) return;
      const next = Math.max(0, Math.min(translateResultPages.length - 1, translateResultPage + delta));
      if (next !== translateResultPage) {
        translateResultPage = next;
        emit();
      }
      return;
    }
    if (mode === 'clip-select') {
      const list = selectableVerses();
      if (!list.length) return;
      const idx = Math.max(0, list.findIndex((item) => item.verse === clipCursorVerse));
      const next = list[Math.max(0, Math.min(list.length - 1, idx + delta))];
      clipCursorVerse = next.verse;
      ensureVerseVisible(clipCursorVerse);
      emit();
      return;
    }
    if (mode === 'clip-confirm') {
      clipConfirmIndex = (clipConfirmIndex + delta + 3) % 3;
      emit();
      return;
    }
    if (mode === 'notion-binding') {
      const total = dochubClient?.isBound() ? 3 : 2;
      bindingChoiceIndex = (bindingChoiceIndex + delta + total) % total;
      emit();
      return;
    }
    if (mode === 'reading-menu') {
      const total = getReadingMenuItems().length;
      choiceIndex = (choiceIndex + delta + total) % total;
      emit();
      armMenuTimer();
      return;
    }
    if (mode === 'shelf-menu') {
      const total = getShelfMenuItems().length;
      choiceIndex = (choiceIndex + delta + total) % total;
      emit();
      armMenuTimer();
      return;
    }
    if (mode === 'error') {
      if (errorFallback === 'reading' && chapter) {
        mode = 'reading';
        notice = '';
        retry = null;
        emit();
      } else {
        showShelf();
      }
      return;
    }
    if (screen === 'history') {
      const count = history.list().length;
      if (count) {
        historyIndex = Math.max(0, Math.min(count - 1, historyIndex + delta));
        emit();
      }
      return;
    }
    if (screen === 'reading' && chapter) {
      notice = '';
      reflowOffset = null;
      const next = pageIndex + delta;
      if (next >= 0 && next < pages.length) {
        pageIndex = next;
        recordCurrentChapter();
        emit();
      } else {
        const nextCh = chapter.chapter + delta;
        const maxCh = currentBook()?.chapter_count || chapter.chapter_count;
        if (nextCh >= 1 && nextCh <= maxCh) {
          return openChapter(chapter.book_id, nextCh, { fromEnd: delta < 0 });
        }
        notice = delta < 0 ? '已到本书第一章' : '已到本书最后一章';
        emit();
      }
    }
  }

  function canHandleBack() {
    if (disposed || !visible) return false;
    if (viewportEditor.isActive()) return true;
    if ([
      'reading-menu', 'shelf-menu',
      'translate-select', 'translate-loading', 'translate-result', 'translate-error',
      'clip-select', 'clip-confirm', 'clip-saving', 'clip-error',
      'notion-pairing', 'notion-binding', 'error', 'loading',
    ].includes(mode)) return true;
    // Root shelf returns control to Rokid host so user can exit cleanly
    return screen !== 'shelf';
  }

  function handleBack() {
    if (disposed || !visible) return false;
    if (viewportEditor.isActive()) { viewportEditor.back(); return true; }
    if (mode === 'translate-select') {
      if (translateSelectedIds.size > 0) {
        runTranslation();
        return true;
      }
      resetTranslateState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, translateOriginPage));
      mode = 'reading';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'translate-loading') {
      generation++;
      mode = 'translate-select';
      notice = '';
      if (translateCursorId !== null) ensureSentenceVisible(translateCursorId);
      emit();
      return true;
    }
    if (mode === 'translate-result') {
      resetTranslateState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, translateOriginPage));
      mode = 'reading';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'translate-error') {
      mode = 'translate-select';
      notice = '';
      if (translateCursorId !== null) ensureSentenceVisible(translateCursorId);
      emit();
      return true;
    }
    if (mode === 'clip-error' || mode === 'clip-confirm') {
      mode = 'clip-select';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'clip-select') {
      if (clipSelectedVerses.size > 0) {
        clipConfirmIndex = 0;
        mode = 'clip-confirm';
        notice = '';
        emit();
        return true;
      }
      resetClipState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, clipOriginPage));
      mode = 'reading';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'clip-saving') {
      generation++;
      resetClipState();
      pageIndex = Math.max(0, Math.min(pages.length - 1, clipOriginPage));
      mode = 'reading';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'notion-pairing' || mode === 'notion-binding') {
      generation++;
      clearPairingTimer();
      pairingCode = '';
      pairingPollToken = '';
      pairingStatus = '';
      pairingError = '';
      if (pairingAfterAction === 'retry-save' && clipSelectedVerses.size > 0) {
        mode = 'clip-select';
        notice = '';
        emit();
        return true;
      }
      resetClipState();
      mode = screen === 'reading' ? 'reading' : (books.length ? 'library-list' : 'shelf-empty');
      notice = '';
      emit();
      return true;
    }
    if (mode === 'reading-menu') {
      clearTimer();
      mode = 'reading';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'shelf-menu') {
      clearTimer();
      mode = books.length ? 'library-list' : 'shelf-empty';
      notice = '';
      emit();
      return true;
    }
    if (mode === 'error' || mode === 'loading') {
      generation++;
      if (errorFallback === 'reading' && chapter) {
        screen = 'reading';
        mode = 'reading';
        notice = '';
        retry = null;
        emit();
        return true;
      }
      if (screen === 'shelf') return false;
      showShelf();
      return true;
    }
    // Confirmed back hierarchy:
    // reading -> chapters (current chapter's 100-chapter bucket)
    // chapters -> buckets (if >100 ch) or shelf
    // buckets / history -> shelf
    // shelf -> false (host exit)
    if (screen === 'reading') {
      openChaptersForCurrentReading();
      return true;
    }
    if (screen === 'chapters') {
      const book = currentBook();
      if (book && book.chapter_count > BUCKET_SIZE) openBuckets(book.book_id);
      else showShelf();
      return true;
    }
    if (screen === 'buckets' || screen === 'history') {
      showShelf();
      return true;
    }
    return false;
  }

  return {
    async start() {
      if (disposed) return;
      generation++;
      clearTimer();
      clearPairingTimer();
      resetClipState();
      resetTranslateState();
      if (viewportEditor.isActive()) viewportEditor.cancel();
      effectiveBox = hasViewport
        ? viewportSettings.resolve(host.height)
        : resolveViewportBox(host.height, { height: null, top: 0 });
      visible = true;
      const lastRead = history.latest();
      if (lastRead) {
        return openChapter(lastRead.book_id, lastRead.chapter, { resumeHistory: lastRead });
      }
      return showShelf();
    },
    activate,
    openMenu,
    showShelf,
    openBuckets,
    openBucketChapters,
    openChaptersForCurrentReading,
    openHistory,
    selectBookById,
    selectBucket,
    selectChapter,
    resumeCurrentBook,
    toggleChapterOrder,
    chooseMenuIndex(idx) {
      if (mode === 'reading-menu') {
        const item = getReadingMenuItems()[idx];
        if (item) return executeMenuItem(item.id);
      } else if (mode === 'shelf-menu') {
        const item = getShelfMenuItems()[idx];
        if (item) return executeMenuItem(item.id);
      } else if (mode === 'notion-binding') {
        bindingChoiceIndex = idx;
        return activate();
      }
    },
    confirmClipSave() { if (mode === 'clip-confirm') return saveNotionClip(); },
    continueClipSelect() { if (mode === 'clip-confirm') { mode = 'clip-select'; notice = ''; emit(); return true; } },
    cancelClipSelect() {
      if (mode === 'clip-confirm') {
        resetClipState();
        pageIndex = Math.max(0, Math.min(pages.length - 1, clipOriginPage));
        mode = 'reading';
        notice = '';
        emit();
        return true;
      }
    },
    setLayout(next) { applyLayout(next, true); },
    setHostViewport(nextHost) {
      if (disposed || !nextHost || !Number.isFinite(nextHost.width) || !Number.isFinite(nextHost.height)) return;
      const w = Math.floor(nextHost.width);
      const h = Math.floor(nextHost.height);
      if (w === host.width && h === host.height) return;
      host = { width: w, height: h };
      effectiveBox = hasViewport
        ? viewportSettings.resolve(h)
        : resolveViewportBox(h, { height: null, top: 0 });
      if (viewportEditor.isActive()) { viewportEditor.setHostViewport(host); return; }
      applyLayout(layoutForViewport(w, effectiveBox.height), true);
    },
    handleVoiceWakeup(event) {
      if (disposed || !visible || viewportEditor.isActive() || !canTranslate) return false;
      const keyword = typeof event?.keyword === 'string'
        ? event.keyword.trim().toLowerCase()
        : (typeof event?.detail?.keyword === 'string' ? event.detail.keyword.trim().toLowerCase() : '');
      if (keyword && keyword !== 'assistant') return false;
      if (screen === 'reading' && mode === 'reading' && chapter) {
        return startTranslateSelect();
      }
      return false;
    },
    startTranslateSelect,
    canHandleBack,
    handleBack,
    handleKey(code) {
      if (disposed || !visible) return false;
      if (code === 'Backspace') return handleBack();
      if (viewportEditor.isActive()) return viewportEditor.handleKey(code);
      if (code === 'Enter') { activate(); return true; }
      if (code === 'ArrowUp' || code === 'ArrowDown') { navigate(code === 'ArrowUp' ? -1 : 1); return true; }
      if (mode === 'clip-confirm' && (code === 'ArrowLeft' || code === 'ArrowRight')) {
        navigate(code === 'ArrowLeft' ? -1 : 1);
        return true;
      }
      return false;
    },
    hide() {
      if (disposed) return;
      visible = false;
      generation++;
      clearTimer();
      clearPairingTimer();
      if (viewportEditor.isActive()) {
        viewportEditor.cancel();
        effectiveBox = viewportSettings.resolve(host.height);
      }
      if (['reading-menu', 'shelf-menu', 'translate-select', 'translate-loading', 'translate-result', 'translate-error', 'clip-select', 'clip-confirm', 'clip-saving', 'clip-error', 'notion-pairing', 'notion-binding'].includes(mode)) {
        resetClipState();
        resetTranslateState();
        pairingCode = '';
        pairingPollToken = '';
        pairingStatus = '';
        pairingError = '';
        mode = screen === 'reading' ? 'reading' : (books.length ? 'library-list' : 'shelf-empty');
      }
      if (mode === 'loading') {
        mode = screen === 'reading' && chapter ? 'reading' : (books.length ? 'library-list' : 'shelf-empty');
      }
    },
    show() {
      if (disposed) return;
      visible = true;
      // Do not cancel an in-flight cold-launch resume/shelf load triggered by onLoad() -> start().
      if (mode === 'loading') return;
      if (!initialLaunchSettled && !chapter) {
        const lastRead = history.latest();
        if (lastRead) return openChapter(lastRead.book_id, lastRead.chapter, { resumeHistory: lastRead });
        return showShelf();
      }
      if (screen === 'shelf' && !books.length) return showShelf();
      emit();
    },
    getStartupSummary() {
      const lastRead = history.latest();
      return {
        persistence: history.persistence(),
        latest: lastRead ? `${lastRead.book_id}:${lastRead.chapter}:p${lastRead.pageIndex}` : 'none',
      };
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      visible = false;
      generation++;
      clearTimer();
      clearPairingTimer();
      resetClipState();
      resetTranslateState();
      books = [];
      pages = [];
      bucketChaptersCache.clear();
    },
  };
}
