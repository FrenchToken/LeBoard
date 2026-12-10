import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { crop, decodePng, diffPictures, encodePng, type Picture } from '../scripts/card-check/png';
import {
  answersDiffer, arrivalInView, diffShots, stillWithoutClick, wholeRegionFallback, buttonsWhole, cardKind, clientErrors, factLines, formatLine, heightsConstant, isSameScreen, noSidewaysScroll,
  nothingElseMoves, parseSizes, sendReachable, studyClick, studyVisible, summary, textSize, tradeoffRows, visiblePane,
} from '../scripts/card-check/decide';

// #537 part 4: the decisions of `npm run card:check` on synthetic numbers and synthetic pictures. No browser, no Board.

/** A picture of one colour, with rectangles painted on it. */
function paint(width: number, height: number, background: number[], rects: Array<{ x: number; y: number; w: number; h: number; color: number[] }> = []): Picture {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([...background, 255], i * 4);
  for (const r of rects) for (let y = r.y; y < r.y + r.h; y += 1) for (let x = r.x; x < r.x + r.w; x += 1) data.set([...r.color, 255], (y * width + x) * 4);
  return { width, height, data };
}
/** Outline of a rectangle, `t` px thick. */
const outline = (x: number, y: number, w: number, h: number, t: number, color: number[]) => [
  { x, y, w, h: t, color }, { x, y: y + h - t, w, h: t, color }, { x, y, w: t, h, color }, { x: x + w - t, y, w: t, h, color },
];

test('PNG: encode then decode keeps every pixel; the filters Chromium uses decode too', () => {
  const picture = paint(7, 5, [10, 20, 30], [{ x: 2, y: 1, w: 3, h: 2, color: [200, 100, 50] }]);
  assert.deepEqual(decodePng(encodePng(picture)), picture);
  // The same picture with filter 1 (sub), 2 (up), 3 (average) and 4 (Paeth) on successive rows, RGB with no alpha.
  const rgb = (x: number, y: number) => [(x * 37 + y * 11) & 255, (x * 5 + y * 53) & 255, (x * 91 + y * 7) & 255];
  const width = 9, height = 6, stride = width * 3, rows: number[][] = [];
  for (let y = 0; y < height; y += 1) rows.push(Array.from({ length: stride }, (_, i) => rgb(Math.floor(i / 3), y)[i % 3]));
  const raw: number[] = [];
  rows.forEach((row, y) => {
    const filter = (y % 4) + 1;
    raw.push(filter);
    row.forEach((value, i) => {
      const left = i >= 3 ? row[i - 3] : 0, up = y ? rows[y - 1][i] : 0, upLeft = y && i >= 3 ? rows[y - 1][i - 3] : 0;
      let guess = 0;
      if (filter === 1) guess = left; else if (filter === 2) guess = up; else if (filter === 3) guess = (left + up) >> 1;
      else { const p = left + up - upLeft, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - upLeft); guess = a <= b && a <= c ? left : b <= c ? up : upLeft; }
      raw.push((value - guess) & 255);
    });
  });
  const png = encodePng(paint(1, 1, [0, 0, 0]));
  // Reuse the encoder's chunks: rebuild IHDR (color type 2) and IDAT around our rows.
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const chunk = (kind: string, body: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(kind, 4, 'latin1'); const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0); return Buffer.concat([head, body, tail]); };
  const file = Buffer.concat([png.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
  const decoded = decodePng(file);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) assert.deepEqual([...decoded.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)], [...rgb(x, y), 255], `pixel ${x},${y}`);
  assert.throws(() => decodePng(Buffer.from('not a png')), /Not a PNG/);
});

test('pixel difference: an outline is a thin change, a different screen is a filled one', () => {
  const base = paint(300, 200, [240, 240, 240], [{ x: 20, y: 20, w: 100, h: 160, color: [60, 80, 100] }]);
  assert.deepEqual(diffPictures(base, base), { sameSize: true, changed: 0, filled: 0 });
  const outlined = paint(300, 200, [240, 240, 240], [{ x: 20, y: 20, w: 100, h: 160, color: [60, 80, 100] }, ...outline(10, 10, 280, 180, 3, [220, 40, 40])]);
  const thin = diffPictures(base, outlined);
  assert.ok(thin.changed > 0.03 && thin.changed < 0.1, `an outline changes a few percent: ${thin.changed}`);
  assert.equal(thin.filled, 0, 'a 3 px outline has no 5 x 5 block of change');
  assert.equal(isSameScreen(thin), true, 'an outline is not another screen');
  const other = paint(300, 200, [240, 240, 240], [{ x: 150, y: 20, w: 120, h: 160, color: [60, 80, 100] }]);
  const wide = diffPictures(base, other);
  assert.ok(wide.changed > 0.3 && wide.filled > 0.3);
  assert.equal(isSameScreen(wide), false);
  // Anti-aliasing noise stays under the channel tolerance.
  assert.equal(diffPictures(base, paint(300, 200, [250, 232, 245], [{ x: 20, y: 20, w: 100, h: 160, color: [70, 75, 110] }])).changed, 0);
  assert.deepEqual(diffPictures(base, paint(300, 201, [240, 240, 240])), { sameSize: false, changed: 1, filled: 1 });
  assert.equal(isSameScreen({ sameSize: false, changed: 1, filled: 1 }), false, 'another size is another screen');
  // A small real change: one new sidebar item, 60 x 30 px in a 300 x 200 picture, is filled and counts.
  const small = diffPictures(base, paint(300, 200, [240, 240, 240], [{ x: 20, y: 20, w: 100, h: 160, color: [60, 80, 100] }, { x: 30, y: 40, w: 60, h: 30, color: [250, 250, 250] }]));
  assert.equal(isSameScreen(small), false);
});

test('b: answers that show the same pixels fail, named', () => {
  const same = { sameSize: true, changed: 0.0162, filled: 0 }, far = { sameSize: true, changed: 0.49, filled: 0.45 };
  const bad = answersDiffer('home', [{ a: 'today', b: 'courses', diff: same }, { a: 'today', b: 'journal', diff: far }, { a: 'courses', b: 'journal', diff: same }]);
  assert.deepEqual(bad.map(f => f.level), ['fail', 'fail']);
  assert.match(bad[0].detail, /^answers today and courses show the same screen \(1\.62% of pixels differ/);
  const ok = answersDiffer('home', [{ a: 'today', b: 'courses', diff: far }]);
  assert.equal(ok.length, 1); assert.equal(ok[0].level, 'pass'); assert.match(ok[0].detail, /today and courses, differ by 49%/);
});

test('a: the top of the region is inside the visible pane', () => {
  const pane = visiblePane({ top: 226.8, bottom: 1500 }, 1133);
  assert.deepEqual(pane, { top: 226.8, bottom: 1133 });
  assert.equal(arrivalInView('mocks', 282.1, pane).level, 'pass');
  assert.equal(arrivalInView('mocks', 226.3, pane).level, 'pass', 'within 1 px');
  const cut = arrivalInView('mocks', 150, pane);
  assert.equal(cut.level, 'fail'); assert.match(cut.detail, /above the pane/);
  assert.match(arrivalInView('mocks', 1200, pane).detail, /below the pane/);
  assert.match(arrivalInView('mocks', null, pane).detail, /no element has data-mb-step="mocks"/);
});

test('c: the region keeps one height; d: nothing else moves', () => {
  assert.equal(heightsConstant('home', { today: 1139, courses: 1139.4, journal: 1139 }).level, 'pass');
  const grown = heightsConstant('home', { today: 1139, courses: 1253 });
  assert.equal(grown.level, 'fail'); assert.match(grown.detail, /spread 114 px/);
  const before = { 'question top': 317.9, 'answer 1 top': 498.9, 'pane scroll': 1223, 'region top': 282.1 };
  assert.equal(nothingElseMoves('home=today', before, { ...before, 'region top': 282.6 }).level, 'pass');
  const moved = nothingElseMoves('home=today', before, { 'question top': 290.9, 'answer 1 top': 471.9, 'pane scroll': 1223, 'region top': 282.1 });
  assert.equal(moved.level, 'fail');
  assert.equal(moved.detail, 'question top 317.9 -> 290.9; answer 1 top 498.9 -> 471.9');
  assert.equal(nothingElseMoves('x', { a: 1 }, {}).level, 'fail', 'a thing that vanished moved');
});

test('e: trade-off rows are a warning; f: sideways scroll, text size, client errors', () => {
  const rows = tradeoffRows('home', ['Keep today', 'Trade-off · risk · going back', 'Risk: your courses stay hidden', 'The risk is low, as measured.']);
  assert.equal(rows.level, 'warn'); assert.match(rows.detail, /^2 row labels, for example "Trade-off · risk · going back"/);
  assert.equal(tradeoffRows('home', ['The narrow sidebar hides 3 of 11 names.', 'Back to the list']).level, 'pass');
  assert.equal(tradeoffRows('home', ['Going back: swap the screen']).level, 'warn');
  assert.equal(noSidewaysScroll('home', { documentWidth: 640, windowWidth: 639 }).level, 'pass');
  assert.equal(noSidewaysScroll('home', { documentWidth: 700, windowWidth: 639 }).level, 'fail');
  assert.equal(textSize('home', 14).level, 'pass'); assert.equal(textSize('home', 13).level, 'fail'); assert.equal(textSize('home', null).level, 'pass');
  assert.equal(clientErrors([]).level, 'pass'); assert.equal(clientErrors(['TypeError: x is undefined']).level, 'fail');
});

test('any card: answer buttons whole, send answer reachable', () => {
  const whole = { label: 'Pinned first', bottom: 498.9, borderBottom: 1, clippedBy: [{ name: 'inbox-card-stage', bottom: 1073, scrolls: false }], contentClipped: false };
  assert.equal(buttonsWhole([whole]).level, 'pass');
  const sliced = buttonsWhole([whole, { ...whole, label: 'Keep today', bottom: 1074.5 }]);
  assert.equal(sliced.level, 'fail', 'a 1.5 px cut by an ancestor that hides is a real cut'); assert.match(sliced.detail, /"Keep today" ends at 1074.5 px under inbox-card-stage \(visible to 1073\)/);
  // An ancestor that scrolls is not a cut: the owner scrolls the column. A warning with the distance.
  const column = { name: 'inbox-document__question', bottom: 840, scrolls: true };
  const fold = buttonsWhole([{ ...whole, label: 'Keep today', bottom: 867.4, clippedBy: [column, { name: 'inbox-card-stage', bottom: 840, scrolls: false }] }]);
  assert.equal(fold.level, 'warn'); assert.equal(fold.detail, 'the last answer is 27.4 px under the fold at this size: he scrolls the column to reach it ("Keep today")');
  assert.equal(buttonsWhole([{ ...whole, bottom: 867.4, clippedBy: [{ name: 'a', bottom: 840, scrolls: false }, column] }]).level, 'fail', 'the nearest ancestor that ends before the button decides');
  assert.equal(buttonsWhole([{ ...whole, bottom: 800, clippedBy: [column] }]).level, 'pass', 'inside the column');
  assert.equal(buttonsWhole([{ ...whole, contentClipped: true }]).level, 'fail');
  assert.equal(buttonsWhole([]).level, 'fail');
  const box = { x: 1082, y: 1085, w: 125, h: 36 };
  assert.equal(sendReachable({ box, covered: false }, { width: 1291, height: 1133, documentWidth: 1291 }).level, 'pass');
  assert.equal(sendReachable({ box: { ...box, x: 1250 }, covered: false }, { width: 1291, height: 1133, documentWidth: 1291 }).level, 'fail');
  assert.equal(sendReachable({ box, covered: true }, { width: 1291, height: 1133, documentWidth: 1291 }).level, 'fail');
  assert.equal(sendReachable({ box, covered: false }, { width: 1291, height: 1133, documentWidth: 1400 }).level, 'fail', 'sideways scroll');
  assert.equal(sendReachable({ box: null, covered: false }, { width: 1291, height: 1133, documentWidth: 1291 }).level, 'fail');
});

test('a study shows every option at once; a fact is one line per button', () => {
  const options = [{ label: 'A', visible: true, inWindow: true }, { label: 'B', visible: true, inWindow: true }];
  assert.equal(studyVisible(options, false).level, 'pass');
  assert.match(studyVisible([...options, { label: 'C', visible: true, inWindow: false }], false).detail, /not in view: C/);
  assert.equal(studyVisible(options, true).level, 'fail');
  assert.equal(studyClick('x', ['B'], 'B', ['t1', 't2'], ['t1', 't2']).level, 'pass');
  assert.equal(studyClick('x', ['A', 'B'], 'B', ['t1'], ['t1']).level, 'fail', 'two marked');
  assert.match(studyClick('x', ['B'], 'B', ['t1', 'Runs at 02:00'], ['t1']).detail, /gone: "Runs at 02:00"/);
  assert.equal(factLines([{ label: 'Yes', lines: 1, visible: true }, { label: 'No', lines: 1, visible: true }]).level, 'pass');
  assert.match(factLines([{ label: 'Yes, and here is a long sentence', lines: 2, visible: true }]).detail, /2 lines/);
});

test('kinds, sizes, lines and the summary', () => {
  assert.equal(cardKind({ subject: 'ui' }), 'screen'); assert.equal(cardKind({ subject: 'system' }), 'study');
  assert.equal(cardKind({ kind: 'fact', subject: 'ui' }), 'fact'); assert.equal(cardKind({ subject: 'other' }), 'other'); assert.equal(cardKind({}), 'other');
  assert.deepEqual(parseSizes('1291x1133, 1440x900'), [{ width: 1291, height: 1133 }, { width: 1440, height: 900 }]);
  assert.throws(() => parseSizes('1291'), /WIDTHxHEIGHT/);
  const findings = [
    { check: 'a', level: 'pass' as const, detail: 'ok' }, { check: 'e', level: 'warn' as const, detail: 'rows' }, { check: 'b', level: 'fail' as const, detail: 'same' },
  ];
  assert.equal(formatLine('1291x1133 one-card', findings[2]), 'FAIL 1291x1133 one-card b: same');
  assert.equal(formatLine('t', findings[1]), 'WARN t e: rows');
  assert.deepEqual(summary(findings), { passed: 1, warned: 1, failed: 1, line: 'FAILED: 1 passed, 1 warning, 1 failed, 3 checks' });
  assert.equal(summary(findings.slice(0, 2)).line, 'PASSED: 1 passed, 1 warning, 0 failed, 2 checks');
});

test('b compares the tagged pictures, not the whole region: a changing banner does not make a changing screen', () => {
  const screen = paint(200, 120, [240, 240, 240], [{ x: 20, y: 10, w: 80, h: 100, color: [60, 80, 100] }]);
  const other = paint(200, 120, [240, 240, 240], [{ x: 90, y: 10, w: 80, h: 100, color: [60, 80, 100] }]);
  const shots = (picture: Picture, key = '3') => [{ key, picture }];
  // The same screen with the same element visible: no difference, even if a banner outside it changed (it is not in the shots).
  const same = diffShots(shots(screen), shots(screen), diffPictures);
  assert.equal(isSameScreen(same), true);
  assert.equal(answersDiffer('home', [{ a: 'x', b: 'y', diff: same }])[0].level, 'fail');
  // Another picture in the same element: different. Another element visible: different, whatever the pixels.
  assert.equal(isSameScreen(diffShots(shots(screen), shots(other), diffPictures)), false);
  assert.equal(isSameScreen(diffShots(shots(screen, '3'), shots(screen, '4'), diffPictures)), false);
  assert.equal(isSameScreen(diffShots(shots(screen), [...shots(screen), { key: '5', picture: screen }], diffPictures)), false);
  // The largest difference among the elements counts; a picture outside the pane adds none.
  assert.equal(isSameScreen(diffShots([{ key: '1', picture: screen }, { key: '2', picture: screen }], [{ key: '1', picture: screen }, { key: '2', picture: other }], diffPictures)), false);
  assert.equal(isSameScreen(diffShots([{ key: '1', picture: null }], [{ key: '1', picture: screen }], diffPictures)), true);
  const warn = wholeRegionFallback('home');
  assert.equal(warn.level, 'warn'); assert.match(warn.detail, /no visible element tagged data-mb-fidelity in the region: compared the whole region/);
});

test('b: the screen must hold still without a click', () => {
  assert.equal(stillWithoutClick('home', { sameSize: true, changed: 0, filled: 0 }).level, 'pass');
  const moving = stillWithoutClick('home', { sameSize: true, changed: 0.42, filled: 0.4 });
  assert.equal(moving.level, 'fail'); assert.match(moving.detail, /^the screen changes without a click \(42% of pixels differ/);
  assert.equal(stillWithoutClick('home', { sameSize: false, changed: 1, filled: 1 }).level, 'fail');
});

test('crop keeps the pixels inside the box', () => {
  const picture = paint(10, 8, [0, 0, 0], [{ x: 3, y: 2, w: 2, h: 2, color: [9, 8, 7] }]);
  const part = crop(picture, 3, 2, 2, 2);
  assert.deepEqual([part.width, part.height, [...part.data.subarray(0, 4)]], [2, 2, [9, 8, 7, 255]]);
  assert.deepEqual([crop(picture, 8, 6, 5, 5).width, crop(picture, 8, 6, 5, 5).height], [2, 2], 'cut at the picture edge');
});
