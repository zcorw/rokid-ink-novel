import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNovelGridScene,
  createNovelGridController,
  formatGridFooter,
  hitTestGridScene,
} from '../agent/lib/novel-grid-pointer.js';

function fakeSensorFactory() {
  const created = [];
  const factory = (opts) => {
    const listeners = { reading: new Set(), error: new Set() };
    const sensor = {
      options: opts,
      running: false,
      timestamp: null,
      x: 0,
      y: 0,
      hasReading: true,
      start() { this.running = true; },
      stop() { this.running = false; },
      addEventListener(name, fn) { listeners[name]?.add(fn); },
      removeEventListener(name, fn) { listeners[name]?.delete(fn); },
      emitReading(ms, pitch, yaw) {
        this.timestamp = ms;
        this.x = pitch;
        this.y = yaw;
        for (const fn of listeners.reading) fn();
      },
    };
    created.push(sensor);
    return sensor;
  };
  return { factory, created };
}

test('2-column bookshelf, 4-column 100-chapter buckets, and 7-column chapters build fixed layouts cleanly', () => {
  const books = [
    { book_id: 'epic-1430', title: '诡秘之主', author: '乌贼', chapter_count: 1430 },
    { book_id: 'mortal-2446', title: '凡人修仙传', author: '忘语', chapter_count: 2446 },
    { book_id: 'three-body', title: '三体', author: '刘慈欣', chapter_count: 36 },
  ];
  const progress = {
    'epic-1430': { book_id: 'epic-1430', chapter: 328, updatedAt: 2000 },
  };

  // 1. 2-column bookshelf
  const shelf = buildNovelGridScene({ screen: 'shelf', books, progressByBook: progress, viewportWidth: 480, viewportHeight: 352 });
  assert.equal(shelf.cells.length, 3);
  assert.equal(shelf.cells[0].w, 222);
  assert.equal(shelf.cells[0].h, 58);
  assert.equal(shelf.cells[0].isCurrent, true);
  assert.match(shelf.cells[0].sub, /续读 第328\/1430章/);
  assert.equal(shelf.maxScrollY, 0);

  // 2. 1,430-chapter book -> 15 buckets (4 rows), fits in 480x352 with ZERO scroll!
  const b1430 = buildNovelGridScene({
    screen: 'buckets',
    currentBook: books[0],
    progressByBook: progress,
    viewportWidth: 480,
    viewportHeight: 352,
  });
  assert.equal(b1430.cells.length, 15);
  assert.equal(b1430.cells[0].w, 106);
  assert.equal(b1430.cells[0].h, 42);
  assert.equal(b1430.maxScrollY, 0);
  assert.equal(b1430.cells[3].label, '301–400');
  assert.equal(b1430.cells[3].isCurrent, true);
  assert.ok(b1430.headerTargets.some((t) => t.id === 'util:resume'));

  // 3. 2,446-chapter book -> 25 buckets (7 rows), overflows 480x352 and activates scrollbar!
  const b2446 = buildNovelGridScene({
    screen: 'buckets',
    currentBook: books[1],
    viewportWidth: 480,
    viewportHeight: 352,
  });
  assert.equal(b2446.cells.length, 25);
  assert(b2446.maxScrollY > 0);
  assert(b2446.thumbHeight >= 18);

  // 4. Bucket 3 chapter grid (301..400) shows real chapter titles in footer
  const bucketChapters = Array.from({ length: 100 }, (_, i) => ({
    chapter_number: 301 + i,
    title: `第${301 + i}章 占卜家与塔罗会`,
  }));
  const chGrid = buildNovelGridScene({
    screen: 'chapters',
    currentBook: books[0],
    bucketIndex: 3,
    bucketChapters,
    progressByBook: progress,
    viewportWidth: 480,
    viewportHeight: 352,
  });
  assert.equal(chGrid.cells.length, 100);
  assert.equal(chGrid.cells[0].label, '301');
  const ch328 = chGrid.cells.find((c) => c.chapter === 328);
  assert.equal(ch328.isCurrent, true);
  const footer = formatGridFooter(chGrid, ch328, false);
  assert.match(footer.left, /第328章 占卜家与塔罗会/);
});

test('controller supports 28px edge smooth scrolling and scrolled O(1) hit testing', () => {
  const { factory, created } = fakeSensorFactory();
  const patches = [];
  const book = { book_id: 'mortal-2446', title: '凡人修仙传', chapter_count: 2446 };

  const ctrl = createNovelGridController({
    sensorFactory: factory,
    onPatch: (p) => patches.push(p),
  });

  ctrl.sync({
    screen: 'buckets',
    mode: 'library-list',
    viewportEditing: false,
    hostWidth: 480,
    viewportHeight: 212,
    catalogBooks: [book],
    currentBookMeta: book,
    progressByBook: {},
    bucketIndex: 0,
    bucketSize: 100,
    chapterOrder: 'asc',
    bucketChapters: [],
  }, true);

  assert.equal(ctrl.isActive(), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].running, true);

  // Scrolled hit test check
  const scene = ctrl.getScene();
  const cell0 = scene.cells[0];
  const hit0 = hitTestGridScene(scene, cell0.x + 10, scene.clipTop + 10, 0);
  assert.equal(hit0?.id, 'bucket:0');
  const hitScrolled = hitTestGridScene(scene, cell0.x + 10, scene.clipTop + 10, 50);
  assert.equal(hitScrolled?.id, 'bucket:4');

  // Move pointer into bottom edge strip to engage smooth scrolling
  let t = 1000;
  for (let i = 0; i < 20; i++) {
    t += 20;
    created[0].emitReading(t, -2.2, 0);
  }
  assert(ctrl.getScrollY() > 0, 'edge scrolling must advance scrollY downward');

  ctrl.destroy();
  assert.equal(created[0].running, false);
});
