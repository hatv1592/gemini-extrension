// tests/run-unit-tests.mjs — Lớp A (Mục 13.2 FULL-SPEC v1.2). Thuần Node (node:assert/strict), không npm.
// Chạy tại gốc repo: node tests/run-unit-tests.mjs
// 4 nhóm test: parsePrompts, sanitizeFilename, transitionPromptState, detectResponseErrorType.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const utils = require('../extension/utils.js');

// ---------------------------------------------------------------------------
// Harness tối giản
// ---------------------------------------------------------------------------
const results = { passed: 0, failed: 0 };
const failures = [];
let currentGroup = '';

function group(name, fn) {
  currentGroup = name;
  console.log(`\n=== Nhóm: ${name} ===`);
  fn();
}

function test(name, fn) {
  try {
    fn();
    results.passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.failed++;
    failures.push({ group: currentGroup, name, message: err && err.stack ? err.stack : String(err) });
    console.log(`  [FAIL] ${name}`);
    console.log(`         ${String(err && err.message ? err.message : err).split('\n').join('\n         ')}`);
  }
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const key of Object.keys(obj)) deepFreeze(obj[key]);
  }
  return obj;
}

function makeItem(overrides = {}) {
  return {
    id: 'p_1735000000000_1',
    index: 1,
    prompt: 'A cozy cabin in the snow',
    status: 'pending',
    retryCount: 0,
    attemptKey: null,
    phase: 'IDLE',
    submittedAt: null,
    downloadedFilenames: [],
    downloadedForAttempt: null,
    errorCode: null,
    errorMessage: null,
    filename: null,
    createdAt: 1735000000000,
    ...overrides
  };
}

// ---------------------------------------------------------------------------
// Preflight: hợp đồng globalThis.GeminiUtils (Mục 2.2 / 11.1)
// ---------------------------------------------------------------------------
group('contract (GeminiUtils)', () => {
  test('globalThis.GeminiUtils được gán khi nạp utils.js', () => {
    assert.ok(globalThis.GeminiUtils, 'globalThis.GeminiUtils phải tồn tại');
    assert.equal(globalThis.GeminiUtils, utils);
  });

  test('có đủ 6 thành phần bắt buộc', () => {
    for (const key of ['QUOTA_PATTERNS', 'RATE_LIMIT_PATTERNS', 'parsePrompts', 'sanitizeFilename', 'transitionPromptState', 'detectResponseErrorType']) {
      assert.ok(key in utils, `thiếu ${key}`);
    }
    assert.ok(Array.isArray(utils.QUOTA_PATTERNS) && utils.QUOTA_PATTERNS.length === 6);
    assert.ok(Array.isArray(utils.RATE_LIMIT_PATTERNS) && utils.RATE_LIMIT_PATTERNS.length === 4);
    for (const re of [...utils.QUOTA_PATTERNS, ...utils.RATE_LIMIT_PATTERNS]) {
      assert.ok(re instanceof RegExp, 'mọi pattern phải là RegExp');
    }
  });
});

// ---------------------------------------------------------------------------
// 1. parsePrompts
// ---------------------------------------------------------------------------
group('parsePrompts', () => {
  test('tách theo blank line LF', () => {
    assert.deepEqual(utils.parsePrompts('a cat\n\na dog\n\na bird'), ['a cat', 'a dog', 'a bird']);
  });

  test('tách theo blank line CRLF', () => {
    assert.deepEqual(utils.parsePrompts('a cat\r\n\r\na dog\r\n\r\na bird'), ['a cat', 'a dog', 'a bird']);
  });

  test('bỏ BOM UTF-8 ở đầu file', () => {
    assert.deepEqual(utils.parsePrompts('\uFEFFfirst prompt\n\nsecond prompt'), ['first prompt', 'second prompt']);
  });

  test('dòng trống chứa spaces/tabs vẫn là dấu phân tách', () => {
    assert.deepEqual(utils.parsePrompts('a\n  \t \nb'), ['a', 'b']);
    assert.deepEqual(utils.parsePrompts('a\r\n \t\r\nb'), ['a', 'b']);
    assert.deepEqual(utils.parsePrompts('a\n\t\nb'), ['a', 'b']);
  });

  test('nhiều dòng trống liên tiếp không tạo prompt rỗng', () => {
    assert.deepEqual(utils.parsePrompts('a\n\n\n\nb'), ['a', 'b']);
    assert.deepEqual(utils.parsePrompts('a\n \n\t\n \nb'), ['a', 'b']);
    assert.deepEqual(utils.parsePrompts('a\r\n\r\n\r\nb'), ['a', 'b']);
  });

  test('prompt nhiều dòng giữ nguyên xuống dòng nội bộ là 1 prompt', () => {
    assert.deepEqual(utils.parsePrompts('line 1\nline 2\nline 3\n\nnext prompt'), ['line 1\nline 2\nline 3', 'next prompt']);
  });

  test('trim từng block, bỏ block rỗng đầu/cuối', () => {
    assert.deepEqual(utils.parsePrompts('\n\n  hello  \n\n\tworld\t\n\n\n'), ['hello', 'world']);
  });

  test('trộn CRLF và LF giữa các dòng trống', () => {
    assert.deepEqual(utils.parsePrompts('a\r\n\nb\n\r\nc'), ['a', 'b', 'c']);
  });

  test('đầu vào rỗng / toàn khoảng trắng / không phải string → []', () => {
    assert.deepEqual(utils.parsePrompts(''), []);
    assert.deepEqual(utils.parsePrompts('   \n\t\n  '), []);
    assert.deepEqual(utils.parsePrompts('\uFEFF'), []);
    assert.deepEqual(utils.parsePrompts(null), []);
    assert.deepEqual(utils.parsePrompts(undefined), []);
    assert.deepEqual(utils.parsePrompts(123), []);
  });

  test('1 prompt không có dòng trống', () => {
    assert.deepEqual(utils.parsePrompts('just one prompt'), ['just one prompt']);
  });

  test('prompt chứa BOM giữa chuỗi cũng bị loại', () => {
    assert.deepEqual(utils.parsePrompts('a\uFEFFb'), ['ab']);
  });
});

// ---------------------------------------------------------------------------
// 2. sanitizeFilename
// ---------------------------------------------------------------------------
group('sanitizeFilename', () => {
  test('ví dụ BR-09: A cozy cabin in the snow', () => {
    assert.equal(utils.sanitizeFilename('A cozy cabin in the snow', 1), '001-A-cozy-cabin-in-the-snow.png');
  });

  test('tiếng Việt đầy đủ dấu + đ/Đ', () => {
    assert.equal(
      utils.sanitizeFilename('Cô gái đang đọc sách ở Đà Lạt', 1),
      '001-Co-gai-dang-doc-sach-o-Da-Lat.png'
    );
    assert.equal(utils.sanitizeFilename('Đẹp quá', 2), '002-Dep-qua.png');
  });

  test('Unicode NFC và NFD cho kết quả giống hệt', () => {
    const nfc = 'Cà phê sữa đá'.normalize('NFC');
    const nfd = 'Cà phê sữa đá'.normalize('NFD');
    assert.notEqual(nfc, nfd);
    assert.equal(utils.sanitizeFilename(nfc, 3), '003-Ca-phe-sua-da.png');
    assert.equal(utils.sanitizeFilename(nfd, 3), '003-Ca-phe-sua-da.png');
  });

  test('ký tự cấm OS /\\:*?"<>| đều thành dấu gạch', () => {
    assert.equal(utils.sanitizeFilename('a/b\\c:d*e?f"g<h>i|j', 1), '001-a-b-c-d-e-f-g-h-i-j.png');
  });

  test('cắt đúng 40 ký tự', () => {
    assert.equal(utils.sanitizeFilename('b'.repeat(45), 1), '001-' + 'b'.repeat(40) + '.png');
    assert.equal(utils.sanitizeFilename('short ' + 'x'.repeat(60), 1), '001-short-' + 'x'.repeat(34) + '.png');
  });

  test('cắt 40 ký tự không để dư dấu - ở cuối', () => {
    // 39 chữ 'a' + '-b' = 41 ký tự → slice 40 dư '-' → bỏ
    assert.equal(utils.sanitizeFilename('a'.repeat(39) + ' b', 1), '001-' + 'a'.repeat(39) + '.png');
    // 'word ' * 10: 8 từ đầu = 39 ký tự, ký tự thứ 40 là '-' → bỏ
    assert.equal(utils.sanitizeFilename('word '.repeat(10), 1), '001-' + 'word-'.repeat(7) + 'word.png');
  });

  test('prompt toàn emoji → fallback prompt', () => {
    assert.equal(utils.sanitizeFilename('🎉🎨✨', 1), '001-prompt.png');
    assert.equal(utils.sanitizeFilename('🎉🎨✨', 7), '007-prompt.png');
  });

  test('chuỗi rỗng / chỉ ký hiệu → fallback prompt', () => {
    assert.equal(utils.sanitizeFilename('', 1), '001-prompt.png');
    assert.equal(utils.sanitizeFilename('   !!! ???   ', 1), '001-prompt.png');
    assert.equal(utils.sanitizeFilename(null, 1), '001-prompt.png');
  });

  test('bỏ dấu - dư ở đầu và cuối', () => {
    assert.equal(utils.sanitizeFilename('  !!! hello ???  ', 1), '001-hello.png');
  });

  test('tiền tố số thứ tự pad 3 chữ số', () => {
    assert.equal(utils.sanitizeFilename('cat', 1), '001-cat.png');
    assert.equal(utils.sanitizeFilename('cat', 12), '012-cat.png');
    assert.equal(utils.sanitizeFilename('cat', 7), '007-cat.png');
  });

  test('giữ nguyên chữ hoa', () => {
    assert.equal(utils.sanitizeFilename('Hello World', 1), '001-Hello-World.png');
  });
});

// ---------------------------------------------------------------------------
// 3. transitionPromptState
// ---------------------------------------------------------------------------
group('transitionPromptState', () => {
  const settings = { maxRetries: 3 };

  test('pending → running (START), cấp attemptKey và reset phase/submittedAt', () => {
    const input = deepFreeze(makeItem({ phase: 'SUBMITTED', submittedAt: 999 }));
    const out = utils.transitionPromptState(input, 'START', {}, settings);
    assert.equal(out.item.status, 'running');
    assert.equal(out.item.attemptKey, 'p_1735000000000_1:r0');
    assert.equal(out.item.phase, 'IDLE');
    assert.equal(out.item.submittedAt, null);
    assert.equal(out.item.retryCount, 0);
    assert.equal(out.backoffMs, 0);
    assert.equal(out.isFinal, false);
  });

  test('START không mutate input (hàm thuần)', () => {
    const input = deepFreeze(makeItem({ phase: 'SUBMITTED', submittedAt: 999 }));
    const out = utils.transitionPromptState(input, 'START', {}, settings);
    assert.notEqual(out.item, input);
    assert.equal(input.status, 'pending');
    assert.equal(input.phase, 'SUBMITTED');
    assert.equal(input.submittedAt, 999);
    assert.equal(input.attemptKey, null);
  });

  test('running → done (SUCCESS): ghi downloadedFilenames/filename/downloadedForAttempt', () => {
    const running = utils.transitionPromptState(makeItem(), 'START', {}, settings).item;
    const out = utils.transitionPromptState(running, 'SUCCESS', { finalFilename: '001-A-cozy-cabin-in-the-snow.png' }, settings);
    assert.equal(out.item.status, 'done');
    assert.equal(out.item.phase, 'DOWNLOADED');
    assert.equal(out.item.finalFilename, undefined);
    assert.equal(out.item.filename, '001-A-cozy-cabin-in-the-snow.png');
    assert.deepEqual(out.item.downloadedFilenames, ['001-A-cozy-cabin-in-the-snow.png']);
    assert.equal(out.item.downloadedForAttempt, 'p_1735000000000_1:r0');
    assert.equal(out.item.retryCount, 0);
    assert.equal(out.backoffMs, 0);
    assert.equal(out.isFinal, true);
  });

  test('SUCCESS không thêm trùng tên vào downloadedFilenames', () => {
    const running = deepFreeze(makeItem({
      status: 'running',
      attemptKey: 'p_1735000000000_1:r0',
      phase: 'DOWNLOADING',
      submittedAt: 1000,
      downloadedFilenames: ['001-a.png']
    }));
    const out = utils.transitionPromptState(running, 'SUCCESS', { finalFilename: '001-a.png' }, settings);
    assert.deepEqual(out.item.downloadedFilenames, ['001-a.png']);
    assert.equal(out.item.filename, '001-a.png');
  });

  test('running → error: backoff 3000 → 6000 → 12000ms (maxRetries = 3 = 1 lần đầu + 3 retry)', () => {
    let item = utils.transitionPromptState(makeItem(), 'START', {}, settings).item;
    assert.equal(item.attemptKey, 'p_1735000000000_1:r0');

    const e1 = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT', errorMessage: 'timeout 1' }, settings);
    assert.equal(e1.item.status, 'error');
    assert.equal(e1.item.retryCount, 1);
    assert.equal(e1.backoffMs, 3000);
    assert.equal(e1.item.errorCode, 'E_IMAGE_TIMEOUT');
    assert.equal(e1.item.errorMessage, 'timeout 1');
    assert.equal(e1.item.attemptKey, null);
    assert.equal(e1.item.phase, 'IDLE');
    assert.equal(e1.item.submittedAt, null);
    assert.equal(e1.isFinal, false);

    // Chạy lại: START cấp attemptKey mới r1
    const s1 = utils.transitionPromptState(e1.item, 'START', {}, settings);
    assert.equal(s1.item.status, 'running');
    assert.equal(s1.item.attemptKey, 'p_1735000000000_1:r1');
    assert.equal(s1.item.retryCount, 1);
    assert.equal(s1.item.phase, 'IDLE');
    assert.equal(s1.item.submittedAt, null);
    assert.equal(s1.item.errorCode, null);

    const e2 = utils.transitionPromptState(deepFreeze({ ...s1.item, phase: 'SUBMITTED', submittedAt: 2000 }), 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, settings);
    assert.equal(e2.item.status, 'error');
    assert.equal(e2.item.retryCount, 2);
    assert.equal(e2.backoffMs, 6000);
    assert.equal(e2.item.phase, 'IDLE');
    assert.equal(e2.item.submittedAt, null);
    assert.equal(e2.item.attemptKey, null);

    const s2 = utils.transitionPromptState(e2.item, 'START', {}, settings);
    assert.equal(s2.item.attemptKey, 'p_1735000000000_1:r2');
    const e3 = utils.transitionPromptState(s2.item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, settings);
    assert.equal(e3.item.status, 'error');
    assert.equal(e3.item.retryCount, 3);
    assert.equal(e3.backoffMs, 12000);
    assert.equal(e3.isFinal, false);

    // Lỗi thứ 4 → error_final
    const s3 = utils.transitionPromptState(e3.item, 'START', {}, settings);
    assert.equal(s3.item.attemptKey, 'p_1735000000000_1:r3');
    const e4 = utils.transitionPromptState(s3.item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, settings);
    assert.equal(e4.item.status, 'error_final');
    assert.equal(e4.item.retryCount, 4);
    assert.equal(e4.backoffMs, 0);
    assert.equal(e4.isFinal, true);
    assert.equal(e4.item.attemptKey, null);
  });

  test('E_QUOTA_EXCEEDED: về pending, retryCount giữ nguyên, không backoff', () => {
    const input = deepFreeze(makeItem({
      status: 'running',
      retryCount: 2,
      attemptKey: 'p_1735000000000_1:r2',
      phase: 'SUBMITTED',
      submittedAt: 12345,
      downloadedFilenames: ['001-old.png']
    }));
    const out = utils.transitionPromptState(input, 'QUOTA_EXCEEDED', { errorMessage: 'hết quota' }, settings);
    assert.equal(out.item.status, 'pending');
    assert.equal(out.item.retryCount, 2);
    assert.equal(out.item.errorCode, 'E_QUOTA_EXCEEDED');
    assert.equal(out.item.errorMessage, 'hết quota');
    assert.equal(out.backoffMs, 0);
    assert.equal(out.isFinal, false);
    assert.equal(out.item.attemptKey, null);
    assert.equal(out.item.phase, 'IDLE');
    assert.equal(out.item.submittedAt, null);
    assert.deepEqual(out.item.downloadedFilenames, ['001-old.png']);
    assert.equal(input.status, 'running');
    // Chạy lại sau quota: attemptKey dùng lại đúng retryCount cũ (không tăng)
    const restarted = utils.transitionPromptState(out.item, 'START', {}, settings);
    assert.equal(restarted.item.attemptKey, 'p_1735000000000_1:r2');
    assert.equal(restarted.item.status, 'running');
    assert.equal(restarted.item.errorCode, null);
  });

  test('ERROR với errorCode E_QUOTA_EXCEEDED cũng không tăng retryCount', () => {
    const input = deepFreeze(makeItem({ status: 'running', retryCount: 1, attemptKey: 'p_1735000000000_1:r1', phase: 'SUBMITTED', submittedAt: 5 }));
    const out = utils.transitionPromptState(input, 'ERROR', { errorCode: 'E_QUOTA_EXCEEDED' }, settings);
    assert.equal(out.item.status, 'pending');
    assert.equal(out.item.retryCount, 1);
    assert.equal(out.item.errorCode, 'E_QUOTA_EXCEEDED');
    assert.equal(out.backoffMs, 0);
  });

  test('USER_STOP: về pending, retryCount giữ nguyên, reset attempt', () => {
    const input = deepFreeze(makeItem({ status: 'running', retryCount: 3, attemptKey: 'p_1735000000000_1:r3', phase: 'SUBMITTED', submittedAt: 777 }));
    const out = utils.transitionPromptState(input, 'USER_STOP', {}, settings);
    assert.equal(out.item.status, 'pending');
    assert.equal(out.item.retryCount, 3);
    assert.equal(out.item.errorCode, 'E_USER_STOPPED');
    assert.equal(out.item.attemptKey, null);
    assert.equal(out.item.phase, 'IDLE');
    assert.equal(out.item.submittedAt, null);
    assert.equal(out.backoffMs, 0);
  });

  test('maxRetries = 1: lỗi 1 → error (3000ms), lỗi 2 → error_final', () => {
    const s = { maxRetries: 1 };
    let item = utils.transitionPromptState(makeItem(), 'START', {}, s).item;
    const e1 = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_RATE_LIMITED' }, s);
    assert.equal(e1.item.status, 'error');
    assert.equal(e1.item.retryCount, 1);
    assert.equal(e1.backoffMs, 3000);
    item = utils.transitionPromptState(e1.item, 'START', {}, s).item;
    const e2 = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_RATE_LIMITED' }, s);
    assert.equal(e2.item.status, 'error_final');
    assert.equal(e2.item.retryCount, 2);
    assert.equal(e2.backoffMs, 0);
    assert.equal(e2.isFinal, true);
  });

  test('maxRetries tùy chỉnh (5): backoff nhân đôi tới lỗi thứ 5, error_final ở lỗi thứ 6', () => {
    const s = { maxRetries: 5 };
    const expected = [3000, 6000, 12000, 24000, 48000];
    let item = utils.transitionPromptState(makeItem(), 'START', {}, s).item;
    for (let i = 0; i < 5; i++) {
      const err = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, s);
      assert.equal(err.item.status, 'error', `lần lỗi ${i + 1}`);
      assert.equal(err.item.retryCount, i + 1);
      assert.equal(err.backoffMs, expected[i]);
      item = utils.transitionPromptState(err.item, 'START', {}, s).item;
    }
    const final = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, s);
    assert.equal(final.item.status, 'error_final');
    assert.equal(final.item.retryCount, 6);
    assert.equal(final.backoffMs, 0);
  });

  test('settings thiếu maxRetries → mặc định 3', () => {
    let item = utils.transitionPromptState(makeItem(), 'START', {}, {}).item;
    for (let i = 1; i <= 3; i++) {
      const err = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, {});
      assert.equal(err.item.status, 'error');
      assert.equal(err.item.retryCount, i);
      item = utils.transitionPromptState(err.item, 'START', {}, {}).item;
    }
    const final = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_IMAGE_TIMEOUT' }, {});
    assert.equal(final.item.status, 'error_final');
  });

  test('E_NO_IMAGE_RETURNED (Mục 0.7): retry tối đa 1 lần rồi error_final, dù maxRetries = 3', () => {
    const item = utils.transitionPromptState(makeItem(), 'START', {}, settings).item;
    const e1 = utils.transitionPromptState(item, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED', errorMessage: 'chỉ trả text' }, settings);
    assert.equal(e1.item.status, 'error');
    assert.equal(e1.item.retryCount, 1);
    assert.equal(e1.backoffMs, 3000);
    assert.equal(e1.item.errorCode, 'E_NO_IMAGE_RETURNED');
    assert.equal(e1.item.attemptKey, null);
    assert.equal(e1.item.phase, 'IDLE');
    assert.equal(e1.item.submittedAt, null);
    assert.equal(e1.isFinal, false);

    const s1 = utils.transitionPromptState(e1.item, 'START', {}, settings).item;
    const e2 = utils.transitionPromptState(s1, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED', errorMessage: 'chỉ trả text' }, settings);
    assert.equal(e2.item.status, 'error_final');
    assert.equal(e2.item.retryCount, 2);
    assert.equal(e2.backoffMs, 0);
    assert.equal(e2.item.errorCode, 'E_NO_IMAGE_RETURNED');
    assert.equal(e2.item.attemptKey, null);
    assert.equal(e2.item.phase, 'IDLE');
    assert.equal(e2.isFinal, true);
  });

  test('E_NO_IMAGE_RETURNED không vượt maxRetries: maxRetries = 0 → error_final ngay; maxRetries = 1 → vẫn chỉ 1 retry', () => {
    const s0 = { maxRetries: 0 };
    const i0 = utils.transitionPromptState(makeItem(), 'START', {}, s0).item;
    const z = utils.transitionPromptState(i0, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED' }, s0);
    assert.equal(z.item.status, 'error_final');
    assert.equal(z.item.retryCount, 1);
    assert.equal(z.backoffMs, 0);
    assert.equal(z.isFinal, true);

    const s1 = { maxRetries: 1 };
    const i1 = utils.transitionPromptState(makeItem(), 'START', {}, s1).item;
    const a = utils.transitionPromptState(i1, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED' }, s1);
    assert.equal(a.item.status, 'error');
    assert.equal(a.item.retryCount, 1);
    assert.equal(a.backoffMs, 3000);
    const b = utils.transitionPromptState(utils.transitionPromptState(a.item, 'START', {}, s1).item, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED' }, s1);
    assert.equal(b.item.status, 'error_final');
    assert.equal(b.item.retryCount, 2);
    assert.equal(b.backoffMs, 0);

    const s5 = { maxRetries: 5 };
    const i5 = utils.transitionPromptState(makeItem(), 'START', {}, s5).item;
    const c = utils.transitionPromptState(i5, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED' }, s5);
    assert.equal(c.item.status, 'error');
    assert.equal(c.backoffMs, 3000);
    const d = utils.transitionPromptState(utils.transitionPromptState(c.item, 'START', {}, s5).item, 'ERROR', { errorCode: 'E_NO_IMAGE_RETURNED' }, s5);
    assert.equal(d.item.status, 'error_final');
    assert.equal(d.backoffMs, 0);
  });

  test('E_DOWNLOAD_FAIL (Mục 0.7): sang error_final ngay, không backoff, không gửi lại prompt', () => {
    const item = utils.transitionPromptState(makeItem(), 'START', {}, settings).item;
    const out = utils.transitionPromptState(deepFreeze({ ...item, phase: 'DOWNLOADING', submittedAt: 1000 }), 'ERROR', { errorCode: 'E_DOWNLOAD_FAIL', errorMessage: 'tải lỗi' }, settings);
    assert.equal(out.item.status, 'error_final');
    assert.equal(out.item.retryCount, 1);
    assert.equal(out.item.errorCode, 'E_DOWNLOAD_FAIL');
    assert.equal(out.item.errorMessage, 'tải lỗi');
    assert.equal(out.backoffMs, 0);
    assert.equal(out.isFinal, true);
    assert.equal(out.item.attemptKey, null);
    assert.equal(out.item.phase, 'IDLE');
    assert.equal(out.item.submittedAt, null);
  });
});

// ---------------------------------------------------------------------------
// 4. detectResponseErrorType (positive EN/VI + negative)
// ---------------------------------------------------------------------------
group('detectResponseErrorType', () => {
  const detect = utils.detectResponseErrorType;

  test('positive EN: câu quota thật đầy đủ', () => {
    const real = 'I can create more images as soon as your limit resets. Check your usage in Settings.';
    assert.equal(detect(real), 'E_QUOTA_EXCEEDED');
  });

  test('positive EN: từng pattern quota', () => {
    assert.equal(detect('I can create more images as soon as your limit resets.'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Please Check your usage in Settings for details'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Your limit resets tomorrow, then you can make another image'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('I CAN CREATE MORE IMAGES AS SOON AS YOUR LIMIT RESETS'), 'E_QUOTA_EXCEEDED');
  });

  test('positive VI: từng pattern quota', () => {
    assert.equal(detect('Tôi có thể tạo thêm ảnh ngay khi giới hạn được đặt lại nhé.'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Tôi có thể tạo thêm ảnh ngay khi giới hạn hàng ngày đặt lại.'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Kiểm tra mức sử dụng trong Cài đặt.'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Bạn đã đạt giới hạn tạo ảnh hôm nay.'), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('Bạn đã đạt giới hạn tạo hình ảnh miễn phí.'), 'E_QUOTA_EXCEEDED');
  });

  test('positive rate limit EN/VI', () => {
    assert.equal(detect('Too many requests. Please try again later.'), 'E_RATE_LIMITED');
    assert.equal(detect("You've hit a rate limit for this model"), 'E_RATE_LIMITED');
    assert.equal(detect('Please try again later'), 'E_RATE_LIMITED');
    assert.equal(detect('Quá nhiều yêu cầu, vui lòng thử lại sau.'), 'E_RATE_LIMITED');
  });

  test('quota được ưu tiên hơn rate limit khi cùng xuất hiện', () => {
    const text = 'Too many requests. I can create more images as soon as your limit resets.';
    assert.equal(detect(text), 'E_QUOTA_EXCEEDED');
  });

  test('negative: văn bản thường không báo nhầm quota (Mục 13.2)', () => {
    assert.equal(detect('Here is an image of a cozy cabin in the settings of winter'), null);
    assert.equal(detect('An image of a cat sitting in a cozy room'), null);
    assert.equal(detect('Your limit resets at midnight'), null);
    assert.equal(detect('Mở Cài đặt để xem ảnh của bạn'), null);
    assert.equal(detect('Tôi đã đạt được mục tiêu hôm nay'), null);
    assert.equal(detect('Đây là ảnh một ngôi nhà gỗ trong rừng tuyết'), null);
  });

  test('negative: rỗng / không phải string → null', () => {
    assert.equal(detect(''), null);
    assert.equal(detect('   '), null);
    assert.equal(detect(null), null);
    assert.equal(detect(undefined), null);
    assert.equal(detect(123), null);
  });

  test('nhận pattern tùy chỉnh qua tham số', () => {
    assert.equal(detect('hello world', [/world/i], [/hello/i]), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('hello world', [/nope/i], [/hello/i]), 'E_RATE_LIMITED');
    assert.equal(detect('hello world', [/nope/i], [/nada/i]), null);
  });

  test('pattern có cờ /g không bị lệch kết quả giữa các lần gọi', () => {
    const quota = [/foo/g];
    assert.equal(detect('foo', quota, []), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('foo', quota, []), 'E_QUOTA_EXCEEDED');
    assert.equal(detect('foo bar foo', quota, []), 'E_QUOTA_EXCEEDED');
  });
});

// ---------------------------------------------------------------------------
// Tổng kết
// ---------------------------------------------------------------------------
console.log('\n============================================');
console.log(`Tổng: ${results.passed} passed, ${results.failed} failed`);
if (results.failed > 0) {
  console.log('\nChi tiết lỗi:');
  for (const f of failures) {
    console.log(`- [${f.group}] ${f.name}\n${f.message}\n`);
  }
  console.log('KẾT QUẢ: FAIL');
  process.exitCode = 1;
} else {
  console.log('KẾT QUẢ: PASS');
  process.exitCode = 0;
}
