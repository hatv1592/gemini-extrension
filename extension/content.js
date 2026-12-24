// extension/content.js — Classic Script (content script) — P4a: vòng lặp chính.
// Phạm vi: PING_GEMINI_TAB / HEALTH_CHECK / START_QUEUE / STOP_QUEUE, health check trước khi chạy,
// vòng lặp tuần tự (New Chat, điền prompt, gửi, theo dõi DOM, tải ảnh 4 bậc, delay, retry/backoff),
// Stop < 1s, single-writer qua một chuỗi ghi tuần tự duy nhất, logs tối đa 500.
// P4c: khôi phục sau reload, stale lock, heartbeat, seenImageSignatures. Chưa làm: popup (P5).
(function () {
  'use strict';

  const IMAGE_TIMEOUT_MS = 90000;
  const POLL_MS = 100;
  const SEND_READY_POLL_MS = 80;
  const NO_IMAGE_GRACE_MS = 800;
  const SOFT_ERROR_MS = 2000; // câu báo lỗi trong model-response phải đứng yên chừng này nếu chưa có footer
  const STALE_OWNER_MS = 180000;
  const HEARTBEAT_MS = 30000;
  const RESTORE_WAIT_MS = 10000; // chờ trang vừa nạp có đủ selector / vẽ lại hội thoại
  const NEW_CHAT_SETTLE_MS = 250;
  const NEW_CHAT_TIMEOUT_MS = 5000;
  const SEND_READY_TIMEOUT_MS = 5000;
  const BACKOFF_BASE_MS = 3000;
  const MAX_DATA_URL_BYTES = Math.floor(1.4 * 1024 * 1024);
  const MAX_HARD_BYTES = 15 * 1024 * 1024;
  const MAX_LOGS = 500;
  const DOWNLOAD_RETRIES = 2; // tải lại chính ảnh đó tối đa 2 lần (Mục 0.7)
  const DOWNLOAD_TIMEOUT_MS = 120000; // trần cho mọi lần chờ tải; quá hạn thì không tải lại
  const TICKET_WAIT_MS = 20500; // TTL ticket 20s của background + biên an toàn
  const RESULT_GRACE_MS = 500;
  const MENU_WAIT_MS = 800;
  const MENU_SEL = '.cdk-overlay-container [role="menu"]';

  const U = globalThis.GeminiUtils || null;
  const S = globalThis.GeminiSelectors || null;
  const noop = function () {};

  // ---------- Trạng thái RAM ----------
  let myTabId = null;
  let writeChain = Promise.resolve(); // chuỗi tuần tự duy nhất cho mọi lần ghi queue/runtime/logs
  let runSeq = 0;        // sinh token cho từng lượt chạy / lần dừng
  let activeToken = 0;   // token hợp lệ duy nhất; ghi của lượt cũ bị bỏ qua
  let loopActive = false;
  let loopGen = 0;       // thế hệ vòng lặp (vòng cũ không được xoá cờ của vòng mới)
  let isAborted = false;
  let stopReason = null;
  let waiters = [];
  let fetchAbort = null;
  let tokenSeq = 0;
  const resultWaiters = new Map(); // token ticket -> resolve(DOWNLOAD_RESULT)
  const seenImageSignatures = new Set(); // ảnh đã lưu trong cuộc hội thoại hiện tại
  let booting = null; // { start, stop } trong lúc đang kiểm tra khôi phục sau khi nạp trang

  // ---------- Tiện ích chung ----------
  function errText(err) {
    if (err == null) return '';
    if (typeof err === 'string') return err;
    if (err && typeof err.message === 'string' && err.message) return err.message;
    try { return String(err); } catch (e) { return 'Unknown error'; }
  }
  function makeErr(code, message) {
    const e = new Error(message || code);
    e.code = code;
    return e;
  }
  function abortError() {
    const e = new Error('aborted');
    e.__abort = true;
    return e;
  }
  function isAbortErr(e) { return !!(e && e.__abort); }
  function alive(token) { return !isAborted && token === activeToken; }
  function ensureAlive(token) { if (!alive(token)) throw abortError(); }

  function sleep(ms, token) {
    return new Promise(function (resolve) {
      if (!alive(token)) { resolve(); return; }
      let done = false;
      const finish = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const i = waiters.indexOf(finish);
        if (i !== -1) waiters.splice(i, 1);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(0, ms));
      waiters.push(finish);
    });
  }
  function wakeWaiters() {
    const list = waiters.slice();
    waiters = [];
    for (const f of list) { try { f(); } catch (e) { /* bỏ qua */ } }
  }
  async function waitFor(token, fn, timeoutMs, intervalMs) {
    const t0 = Date.now();
    for (;;) {
      ensureAlive(token);
      let r = null;
      try { r = fn(); } catch (e) { r = null; }
      if (r) return r;
      if (Date.now() - t0 >= timeoutMs) return null;
      await sleep(intervalMs || POLL_MS, token);
    }
  }

  // ---------- Storage: single-writer qua một chuỗi ghi tuần tự ----------
  function defaultRuntime() {
    return {
      isRunning: false, ownerTabId: null, currentPromptId: null, startedAt: null, lastActionAt: null,
      stats: { total: 0, done: 0, error: 0, pending: 0 }, lastStopReason: null
    };
  }
  function normSettings(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const num = function (v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; };
    const chatMode = s.chatMode === 'current_chat' ? 'current_chat' : 'new_chat';
    const minSec = Math.max(0, num(s.delayMinSec, 5));
    const maxSec = Math.max(minSec, num(s.delayMaxSec, 10));
    const mr = Math.min(10, Math.max(0, Math.trunc(num(s.maxRetries, 3))));
    return {
      delayMinSec: minSec,
      delayMaxSec: maxSec,
      maxRetries: mr,
      chatMode: chatMode,
      renameFile: s.renameFile !== false,
      saveFolder: typeof s.saveFolder === 'string' && s.saveFolder.trim() ? s.saveFolder.trim() : 'gemini-auto',
      aspectRatio: typeof s.aspectRatio === 'string' && s.aspectRatio ? s.aspectRatio : 'auto',
      imageQuality: typeof s.imageQuality === 'string' && s.imageQuality ? s.imageQuality : 'auto',
      language: typeof s.language === 'string' ? s.language : 'vi'
    };
  }
  function computeStats(queue) {
    const st = { total: queue.length, done: 0, error: 0, pending: 0 };
    for (const it of queue) {
      if (!it) continue;
      if (it.status === 'done') st.done++;
      else if (it.status === 'error' || it.status === 'error_final') st.error++;
      else st.pending++;
    }
    return st;
  }
  function pushLog(logs, level, message) {
    const arr = logs.slice();
    arr.push({ ts: Date.now(), level: level || 'info', message: String(message) });
    if (arr.length > MAX_LOGS) arr.splice(0, arr.length - MAX_LOGS);
    return arr;
  }
  function enqueueWrite(task) {
    const p = writeChain.then(task, task);
    writeChain = p.then(noop, noop);
    return p;
  }
  // commit(token, mutate): token = null → luôn ghi (dùng cho dừng); ngược lại bỏ qua nếu lượt đã cũ.
  function commit(token, mutate) {
    return enqueueWrite(async function () {
      if (token !== null && token !== activeToken) return null;
      const data = await chrome.storage.local.get(['queue', 'runtime', 'logs', 'settings']);
      if (token !== null && token !== activeToken) return null;
      const state = {
        queue: Array.isArray(data.queue) ? data.queue.slice() : [],
        runtime: Object.assign(defaultRuntime(), data.runtime && typeof data.runtime === 'object' ? data.runtime : {}),
        logs: Array.isArray(data.logs) ? data.logs.slice() : [],
        settings: normSettings(data.settings)
      };
      const out = mutate(state) || {};
      if (out.skip) return null; // không ghi gì
      const nextQueue = Array.isArray(out.queue) ? out.queue : state.queue;
      const nextRuntime = out.runtime && typeof out.runtime === 'object' ? out.runtime : state.runtime;
      nextRuntime.stats = computeStats(nextQueue);
      let nextLogs = Array.isArray(out.logs) ? out.logs : state.logs;
      if (out.log) nextLogs = pushLog(nextLogs, out.log.level, out.log.message);
      if (Array.isArray(out.logsPush)) for (const l of out.logsPush) nextLogs = pushLog(nextLogs, l.level, l.message);
      const payload = { queue: nextQueue, runtime: nextRuntime, logs: nextLogs };
      if (out.stopSignal && typeof out.stopSignal === 'object') payload.stopSignal = out.stopSignal;
      await chrome.storage.local.set(payload);
      return { queue: nextQueue, runtime: nextRuntime, logs: nextLogs };
    });
  }
  function readSnapshot() {
    return enqueueWrite(function () {
      return chrome.storage.local.get(['queue', 'settings']);
    });
  }
  function patchItem(queue, id, fn) {
    for (let i = 0; i < queue.length; i++) {
      if (queue[i] && queue[i].id === id) {
        const next = fn(queue[i], i);
        if (next) queue[i] = next;
        return next;
      }
    }
    return null;
  }

  // ---------- DOM helpers ----------
  function textOf(el) {
    if (!el) return '';
    if (typeof el.innerText === 'string') return el.innerText;
    if (typeof el.textContent === 'string') return el.textContent;
    return '';
  }
  function isVisibleEl(el) {
    if (!el) return false;
    if (typeof el.getBoundingClientRect !== 'function') return true;
    let r = null;
    try { r = el.getBoundingClientRect(); } catch (e) { return true; }
    return r ? (r.width > 0 && r.height > 0) : true;
  }
  function insideUserQuery(el) {
    try { return !!(el && typeof el.closest === 'function' && el.closest('user-query')); } catch (e) { return false; }
  }
  function isGoogleUserContentUrl(url) {
    try {
      const p = new URL(url);
      const h = String(p.hostname || '').toLowerCase();
      return p.protocol === 'https:' && (h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com'));
    } catch (e) { return false; }
  }
  function isAvatarSrc(src) {
    const s = String(src || '');
    return /\/a(-|\/)/.test(s) || /googleusercontent\.com\/a\//i.test(s);
  }
  function runHealthCheckSafe() {
    if (S && typeof S.runHealthCheck === 'function') {
      try {
        const hc = S.runHealthCheck();
        if (hc && typeof hc === 'object') return hc;
      } catch (e) { /* rơi xuống dưới */ }
    }
    return { ok: false, missingKeys: ['selectors'], details: {} };
  }

  // ---------- Dừng (< 1s) ----------
  function requestStop(reason) {
    if (booting) { booting.stop = true; booting.start = false; return; } // boot() xử lý sau khi biết tab có sở hữu không
    if (!loopActive || isAborted) return;
    isAborted = true;
    stopReason = reason || 'E_USER_STOPPED';
    const token = ++runSeq;
    activeToken = token;
    loopActive = false;
    loopGen++; // vòng cũ không còn quyền đụng cờ loopActive
    if (fetchAbort) { try { fetchAbort.abort(); } catch (e) { /* bỏ qua */ } }
    wakeWaiters();
    const why = stopReason;
    // token = null: vẫn ghi kể cả khi có START mới chen ngay sau (chuỗi tuần tự đảm bảo thứ tự).
    commit(null, function (state) {
      const curId = state.runtime.currentPromptId;
      state.queue = state.queue.map(function (it) {
        if (!it || it.status !== 'running') return it;
        if (curId !== null && curId !== undefined && it.id !== curId) return it;
        return U.transitionPromptState(it, 'USER_STOP', { errorMessage: 'Người dùng đã dừng hàng đợi' }, state.settings).item;
      });
      state.runtime.isRunning = false;
      state.runtime.ownerTabId = null;
      state.runtime.currentPromptId = null;
      state.runtime.lastStopReason = why;
      state.runtime.lastActionAt = Date.now();
      return { log: { level: 'warn', message: '[' + why + '] Đã dừng hàng đợi' } };
    }).catch(noop);
  }

  async function settleError(token, itemId, code, message, settings) {
    const res = await commit(token, function (state) {
      let next = null;
      patchItem(state.queue, itemId, function (cur) {
        next = U.transitionPromptState(cur, 'ERROR', { errorCode: code, errorMessage: message }, state.settings).item;
        return next;
      });
      state.runtime.currentPromptId = null;
      state.runtime.lastActionAt = Date.now();
      const lvl = next && next.status === 'error_final' ? 'error' : 'warn';
      return {
        log: {
          level: lvl,
          message: '[' + code + '] prompt #' + (next ? next.index : '') + ': ' + message +
            ' → ' + (next ? next.status : '?') + ' (retryCount=' + (next ? next.retryCount : '?') + ')'
        }
      };
    });
    if (!res) return 'stopped';
    const it = res.queue.find(function (x) { return x && x.id === itemId; });
    return it && it.status === 'error' ? 'retry' : 'final';
  }

  // Hết quota: prompt về pending, retryCount giữ nguyên, dừng cả hàng đợi (BR-06/BR-07).
  async function settleQuota(token, itemId, message) {
    const res = await commit(token, function (state) {
      let next = null;
      patchItem(state.queue, itemId, function (cur) {
        next = U.transitionPromptState(cur, 'QUOTA_EXCEEDED', { errorMessage: message }, state.settings).item;
        return next;
      });
      state.runtime.currentPromptId = null;
      state.runtime.lastActionAt = Date.now();
      return {
        log: {
          level: 'warn',
          message: '[E_QUOTA_EXCEEDED] prompt #' + (next ? next.index : '') + ': ' + message +
            ' → pending (retryCount=' + (next ? next.retryCount : '?') + '), dừng hàng đợi'
        }
      };
    });
    return res ? 'quota' : 'stopped';
  }

  // ---------- Chèn prompt ----------
  function buildPromptText(prompt, settings) {
    let text = String(prompt == null ? '' : prompt).replace(/\r\n?/g, '\n');
    if (settings && settings.aspectRatio && settings.aspectRatio !== 'auto') {
      text += '\n(Aspect ratio: ' + settings.aspectRatio + ')';
    }
    return text;
  }
  // Xoá sạch rồi chèn từng dòng thành block <p> (không ghi HTML thô; không dùng insertText để tránh Quill gửi sớm).
  function fillInputBox(el, text) {
    try { if (typeof el.focus === 'function') el.focus(); } catch (e) { /* bỏ qua */ }
    try { el.replaceChildren(); } catch (e) { while (el.firstChild) el.removeChild(el.firstChild); }
    const lines = String(text).split('\n');
    const frag = document.createDocumentFragment();
    for (const line of lines) {
      const p = document.createElement('p');
      if (line.length) p.textContent = line;
      else p.appendChild(document.createElement('br'));
      frag.appendChild(p);
    }
    el.replaceChildren(frag);
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: text }));
    } catch (e) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }
  async function doNewChat(token) {
    const found = S ? S.findLogicalElement('newChatButton') : null;
    const btn = found && found.el ? found.el : null;
    if (!btn) return { ok: false, message: 'Không tìm thấy nút New Chat' };
    try { btn.click(); } catch (e) { return { ok: false, message: 'Không bấm được nút New Chat: ' + errText(e) }; }
    // Chờ New Chat xử lý xong (tránh điền prompt ngay trước khi SPA kịp xoá ô nhập).
    await sleep(NEW_CHAT_SETTLE_MS, token);
    ensureAlive(token);
    const cleared = await waitFor(token, function () {
      const turns = S.queryAllDeep('model-response', document).length;
      const inpRes = S.findLogicalElement('inputBox');
      const inp = inpRes && inpRes.el ? inpRes.el : null;
      return (turns === 0 && inp && !textOf(inp).trim()) ? true : null;
    }, NEW_CHAT_TIMEOUT_MS, 100);
    if (cleared === null) {
      await commit(token, function () {
        return { log: { level: 'warn', message: 'New Chat chưa xoá sạch giao diện sau ' + NEW_CHAT_TIMEOUT_MS + 'ms, tiếp tục' } };
      });
    }
    return { ok: true };
  }

  // ---------- Nhận diện kết quả / lỗi ----------
  function imgIsValid(img) {
    if (!img || insideUserQuery(img)) return false;
    if (typeof img.getAttribute === 'function' && img.getAttribute('data-test-id') === 'uploaded-img') return false;
    const cls = typeof img.className === 'string' ? img.className : '';
    if (/(^|\s)avatar(\s|$)/.test(cls)) return false;
    const src = typeof img.currentSrc === 'string' && img.currentSrc ? img.currentSrc
      : (typeof img.getAttribute === 'function' ? (img.getAttribute('src') || '') : '');
    if (!src) return false;
    if (isAvatarSrc(src)) return false;
    return img.complete === true && Number(img.naturalWidth) >= 256 && Number(img.naturalHeight) >= 256;
  }
  function canvasState(cv) {
    if (!cv || insideUserQuery(cv)) return { ok: false };
    const w = Number(cv.width) || 0;
    const h = Number(cv.height) || 0;
    if (w < 256 || h < 256) return { ok: false };
    let ctx = null;
    try { ctx = cv.getContext('2d'); } catch (e) { return { ok: false, tainted: true }; }
    if (!ctx) return { ok: false, tainted: true };
    let data = null;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return { ok: false, tainted: true }; }
    for (let i = 3; i < data.length; i += 4 * 8) if (data[i] !== 0) return { ok: true };
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return { ok: true };
    return { ok: false };
  }
  // ---------- Chữ ký ảnh đã lưu ----------
  function srcSignature(src) { return String(src || '').split('#')[0]; }
  function sizeSignature(visual, blob) {
    return blob && blob.size && visual.width && visual.height ? visual.width + 'x' + visual.height + ':' + blob.size : null;
  }
  function detectCssBackground(last, isSeen) {
    let els = [];
    try { els = Array.from(last.querySelectorAll('*')); } catch (e) { els = []; }
    for (const el of els) {
      if (insideUserQuery(el)) continue;
      const tag = String(el.tagName || '').toLowerCase();
      if (tag !== 'div' && tag.indexOf('-') === -1) continue;
      let r = null;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (!r || r.width < 256 || r.height < 256) continue;
      let bg = '';
      try { bg = window.getComputedStyle(el).backgroundImage || ''; } catch (e) { bg = ''; }
      if (!bg || bg === 'none') continue;
      const m = bg.match(/url\(["']?([^"')]+)["']?\)/i);
      if (!m) continue;
      const u = m[1];
      if (isSeen(u, el)) continue;
      if (/^blob:/i.test(u) || isGoogleUserContentUrl(u)) return { type: 'css-bg', el: el, src: u };
    }
    return null;
  }
  function hasNativeDownloadControls(last) {
    const G = (S && S.GEMINI_SELECTORS) || {};
    const sels = [].concat(G.downloadButton || [], G.imageOverflowMenuButton || []);
    for (const sel of sels) {
      for (const el of S.queryAllDeep(sel, last)) {
        if (el && !insideUserQuery(el) && isVisibleEl(el)) return true;
      }
    }
    return false;
  }
  function isResponseComplete(last) {
    if (!last || !S) return false;
    for (const b of S.queryAllDeep('[aria-busy="true"]', last)) { if (b) return false; }
    const sels = (S.GEMINI_SELECTORS && S.GEMINI_SELECTORS.responseComplete) || [];
    for (const sel of sels) {
      for (const el of S.queryAllDeep(sel, last)) {
        if (insideUserQuery(el)) continue;
        if (isVisibleEl(el)) return true;
      }
    }
    return false;
  }
  // detectVisualAsset: ưu tiên img > canvas > css-bg > native-download-only; chỉ trong model-response mới.
  function detectVisualAsset(last, ignored) {
    if (!last || !S) return null;
    let skipped = false; // có ảnh cũ trong lượt này: không được tải "mù" qua nút Download gốc
    const isSeen = function (src, el) {
      const hit = (!!src && (seenImageSignatures.has(srcSignature(src)) || ignored.has(srcSignature(src)))) || ignored.has(el);
      if (hit) skipped = true;
      return hit;
    };
    const imgSeen = new Set();
    const imgList = [];
    const preferred = ['generated-image single-image img.image.loaded', 'generated-image single-image img.image'];
    for (const sel of preferred) {
      for (const im of S.queryAllDeep(sel, last)) if (!imgSeen.has(im)) { imgSeen.add(im); imgList.push(im); }
    }
    for (const im of S.queryAllDeep('img', last)) if (!imgSeen.has(im)) { imgSeen.add(im); imgList.push(im); }
    for (const im of imgList) {
      if (!imgIsValid(im)) continue;
      const src = typeof im.currentSrc === 'string' && im.currentSrc ? im.currentSrc
        : (typeof im.getAttribute === 'function' ? (im.getAttribute('src') || '') : '');
      if (isSeen(src, im)) continue;
      if (/^blob:/i.test(src) || /^data:image\//i.test(src) || isGoogleUserContentUrl(src)) {
        return { type: 'img', el: im, src: src, width: im.naturalWidth, height: im.naturalHeight };
      }
    }
    let taintedCanvas = null;
    for (const cv of S.queryAllDeep('canvas', last)) {
      if (isSeen('', cv)) continue;
      const st = canvasState(cv);
      if (st.ok) return { type: 'canvas', el: cv, width: cv.width, height: cv.height };
      if (st.tainted && !taintedCanvas) taintedCanvas = cv;
    }
    const bg = detectCssBackground(last, isSeen);
    if (bg) return bg;
    if (taintedCanvas) return { type: 'canvas-tainted', el: taintedCanvas };
    if (!skipped && isResponseComplete(last) && hasNativeDownloadControls(last)) return { type: 'native-download-only', el: last };
    return null;
  }
  // Quét quota/rate limit: chỉ model-response MỚI (index >= baseline) + disclaimers cùng lượt + alert MỚI.
  function scanResponseError(preAlerts, baseline) {
    const parts = S.collectQuotaElements(document);
    const texts = [];
    const last = parts.lastResponseEl;
    const allTurns = S.queryAllDeep('model-response', document);
    const idx = last ? allTurns.indexOf(last) : -1;
    if (last && idx >= baseline) {
      texts.push({ text: textOf(last), soft: true });
      for (const d of parts.disclaimers || []) texts.push({ text: textOf(d), soft: true });
    }
    for (const a of parts.alerts || []) {
      const t = textOf(a);
      if (preAlerts && preAlerts.has(a) && preAlerts.get(a) === t) continue; // alert có sẵn từ trước khi gửi
      texts.push({ text: t, soft: false });
    }
    let rateHit = null;
    // soft = nằm trong câu trả lời: có thể chỉ là Gemini nhắc lại prompt, monitorResponse sẽ xét thêm.
    for (const entry of texts) {
      const t = entry.text;
      if (!t) continue;
      const type = U.detectResponseErrorType(t);
      if (type === 'E_QUOTA_EXCEEDED') return { code: 'E_QUOTA_EXCEEDED', soft: entry.soft, message: t.replace(/\s+/g, ' ').trim().slice(0, 200) };
      if (type === 'E_RATE_LIMITED' && !rateHit) rateHit = { code: 'E_RATE_LIMITED', soft: entry.soft, message: t.replace(/\s+/g, ' ').trim().slice(0, 200) };
    }
    return rateHit;
  }
  function monitorResponse(token, ctx) {
    const t0 = ctx.startedAt;
    let completeSince = null;
    let softSince = null;
    return (async function () {
      for (;;) {
        if (!alive(token)) return { kind: 'stopped' };
        const now = Date.now();
        const allTurns = S.queryAllDeep('model-response', document);
        const newTurns = allTurns.slice(ctx.baselineTurnCount);
        const lastNew = newTurns.length ? newTurns[newTurns.length - 1] : null;

        // Có ảnh thì luôn lấy ảnh, kể cả khi câu trả lời nhắc tới chữ giống thông báo quota.
        const visual = lastNew ? detectVisualAsset(lastNew, ctx.ignored) : null;
        if (visual) return { kind: 'visual', visual: visual };
        // Khung ảnh đã xuất hiện nhưng ảnh chưa xong: chờ tiếp tới timeout, không kết luận sớm.
        const rendering = !!lastNew && S.queryAllDeep('generated-image, .loader', lastNew).length > 0;
        const complete = !!lastNew && isResponseComplete(lastNew);

        const err = scanResponseError(ctx.preAlerts, ctx.baselineTurnCount);
        if (err && err.soft && !rendering) { if (softSince === null) softSince = now; } else softSince = null;
        if (err && (!err.soft || (!rendering && (complete || now - softSince >= SOFT_ERROR_MS)))) {
          return { kind: 'error', code: err.code, message: err.message };
        }

        if (lastNew) {
          if (complete && !rendering) {
            if (completeSince === null) completeSince = now;
            else if (now - completeSince >= NO_IMAGE_GRACE_MS) {
              return { kind: 'error', code: 'E_NO_IMAGE_RETURNED', message: 'Gemini đã trả lời xong nhưng không có ảnh' };
            }
          } else {
            completeSince = null;
          }
        }
        if (now - t0 >= IMAGE_TIMEOUT_MS) {
          return { kind: 'error', code: 'E_IMAGE_TIMEOUT', message: 'Quá ' + IMAGE_TIMEOUT_MS + 'ms không có ảnh hợp lệ' };
        }
        await sleep(POLL_MS, token);
      }
    })();
  }

  // ---------- Tải ảnh 4 bậc, điều phối trong saveVisual ----------
  function sendRuntimeMessage(msg) {
    return new Promise(function (resolve, reject) {
      try {
        const p = chrome.runtime.sendMessage(msg);
        if (p && typeof p.then === 'function') p.then(resolve, reject);
        else resolve(p);
      } catch (e) { reject(e); }
    });
  }
  function fetchBlobNow(url, token) {
    let lastErr = '';
    return (async function () {
      for (let i = 0; i <= DOWNLOAD_RETRIES; i++) {
        if (!alive(token)) return { aborted: true };
        try {
          const opts = fetchAbort && fetchAbort.signal ? { signal: fetchAbort.signal } : undefined;
          const res = await fetch(url, opts);
          if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '?'));
          const blob = await res.blob();
          if (!alive(token)) return { aborted: true };
          if (!blob || !blob.size) throw new Error('Blob rỗng');
          return { blob: blob };
        } catch (e) {
          if (!alive(token)) return { aborted: true };
          lastErr = errText(e);
        }
      }
      return { error: lastErr || 'fetch blob thất bại' };
    })();
  }
  function blobToDataUrl(blob) {
    return new Promise(function (resolve) {
      try {
        const fr = new FileReader();
        fr.onload = function () { resolve(typeof fr.result === 'string' ? fr.result : null); };
        fr.onerror = function () { resolve(null); };
        fr.onabort = function () { resolve(null); };
        fr.readAsDataURL(blob);
      } catch (e) { resolve(null); }
    });
  }
  function canvasToBlob(cv) {
    return new Promise(function (resolve) {
      if (!cv || typeof cv.toBlob !== 'function') { resolve({ error: 'canvas.toBlob không khả dụng' }); return; }
      try {
        cv.toBlob(function (blob) {
          if (blob) resolve({ blob: blob });
          else resolve({ tainted: true, error: 'canvas.toBlob trả về null (tainted)' });
        }, 'image/png');
      } catch (e) {
        resolve({ tainted: true, error: errText(e) });
      }
    });
  }
  // Chờ promise có giới hạn thời gian, Stop đánh thức ngay. -> {value} | {error} | {timedOut} | {aborted}
  function waitBounded(token, promise, ms) {
    return new Promise(function (resolve) {
      let done = false;
      let timer = null;
      const onStop = function () { finish({ aborted: true }); };
      function finish(out) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const i = waiters.indexOf(onStop);
        if (i !== -1) waiters.splice(i, 1);
        resolve(out);
      }
      promise.then(function (v) { finish({ value: v }); }, function (e) { finish({ error: e }); });
      if (!alive(token)) { finish({ aborted: true }); return; }
      timer = setTimeout(function () { finish({ timedOut: true }); }, Math.max(0, ms));
      waiters.push(onStop);
    });
  }
  function timeoutResult() {
    return { timedOut: true, error: 'Quá ' + DOWNLOAD_TIMEOUT_MS + 'ms chưa có kết quả tải' };
  }
  function toDownloadResult(res) {
    if (res && res.ok === true) {
      return { ok: true, finalFilename: res.finalFilename || null, deduplicated: res.deduplicated === true };
    }
    return { ok: false, error: res && (res.error || res.errorCode) ? String(res.error || res.errorCode) : 'Tải ảnh thất bại' };
  }
  // Tải lại chính URL/dataURL đó tối đa 2 lần nếu background báo lỗi; không gửi lại prompt.
  async function downloadWithRetry(url, common, token) {
    let lastErr = '';
    for (let attempt = 0; attempt <= DOWNLOAD_RETRIES; attempt++) {
      if (!alive(token)) return { aborted: true };
      const w = await waitBounded(token, sendRuntimeMessage(Object.assign({ type: 'DOWNLOAD_IMAGE', url: url }, common)), DOWNLOAD_TIMEOUT_MS);
      if (w.aborted || !alive(token)) return { aborted: true };
      if (w.timedOut) return { ok: false, errorCode: 'E_DOWNLOAD_FAIL', errorMessage: timeoutResult().error };
      const res = toDownloadResult(w.error ? { ok: false, error: errText(w.error) } : w.value);
      if (res.ok) return res;
      lastErr = res.error;
      await commit(token, function () {
        return { log: { level: 'warn', message: 'Tải ảnh lỗi lần ' + (attempt + 1) + '/' + (DOWNLOAD_RETRIES + 1) + ': ' + lastErr } };
      });
      if (!alive(token)) return { aborted: true };
      if (attempt < DOWNLOAD_RETRIES) await sleep(300, token);
    }
    return { ok: false, errorCode: 'E_DOWNLOAD_FAIL', errorMessage: lastErr };
  }
  // ---------- Bậc 3 / Bậc 4 ----------
  async function downloadNote(token, message) {
    await commit(token, function (state) {
      state.runtime.lastActionAt = Date.now();
      return { log: { level: 'warn', message: message } };
    });
  }
  function newDownloadToken(common) {
    return ('gai_' + common.attemptKey + '_' + Date.now() + '_' + (++tokenSeq)).replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  // Xin ticket; phải có phản hồi ok rồi mới được click. -> {ready} | kết quả cuối (dedup/lỗi/...)
  async function requestTicket(type, dlToken, common, token) {
    const w = await waitBounded(token, sendRuntimeMessage(Object.assign({ type: type, token: dlToken }, common)), DOWNLOAD_TIMEOUT_MS);
    if (w.aborted || !alive(token)) return { aborted: true };
    if (w.timedOut) return timeoutResult();
    const res = w.error ? { ok: false, error: errText(w.error) } : w.value;
    if (res && res.ok === true && res.deduplicated !== true) return { ready: true };
    return toDownloadResult(res);
  }
  async function ticketConsumed(dlToken) {
    try {
      const d = await chrome.storage.local.get('pendingTickets');
      const list = d && Array.isArray(d.pendingTickets) ? d.pendingTickets : [];
      return list.some(function (t) { return t && t.token === dlToken && t.consumed === true; });
    } catch (e) {
      return true; // không đọc được: coi như đang tải để không tải lần hai
    }
  }
  // Đăng ký chờ DOWNLOAD_RESULT TRƯỚC khi click. Hết TTL mà ticket chưa consumed thì ticket đã vô hiệu.
  async function clickAndWait(dlToken, click, token) {
    ensureAlive(token);
    const arrived = new Promise(function (resolve) { resultWaiters.set(dlToken, resolve); });
    const t0 = Date.now();
    try {
      try { click(); } catch (e) { /* ticket vẫn còn hiệu lực: chờ hết hạn như khi không có phản hồi */ }
      let w = await waitBounded(token, arrived, TICKET_WAIT_MS);
      if (w.timedOut) {
        const consumed = await ticketConsumed(dlToken);
        w = await waitBounded(token, arrived, consumed ? DOWNLOAD_TIMEOUT_MS - (Date.now() - t0) : RESULT_GRACE_MS);
        if (w.timedOut) {
          return consumed ? timeoutResult() : { ok: false, error: 'Lượt tải không bắt đầu trong thời hạn ticket' };
        }
      }
      if (w.aborted) return { aborted: true };
      return toDownloadResult(w.value);
    } finally {
      resultWaiters.delete(dlToken);
    }
  }
  function closeOverflowMenu() {
    if (!S.queryAllDeep(MENU_SEL, document).length) return false;
    const init = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', init));
    if (S.queryAllDeep(MENU_SEL, document).length) {
      const backdrops = S.queryAllDeep('.cdk-overlay-backdrop', document);
      if (backdrops.length) backdrops[backdrops.length - 1].click();
    }
    return true;
  }
  // Menu mở trễ (Stop ngay sau khi bấm nút 3 chấm): canh thêm một lúc để đóng.
  function closeLateMenu() {
    const t0 = Date.now();
    const timer = setInterval(function () {
      if (closeOverflowMenu() || Date.now() - t0 >= MENU_WAIT_MS * 2) clearInterval(timer);
    }, 50);
  }
  async function clickNative(el, common, token) {
    const dlToken = newDownloadToken(common);
    const req = await requestTicket('EXPECT_NATIVE_DOWNLOAD', dlToken, common, token);
    if (!req.ready) return req;
    return await clickAndWait(dlToken, function () {
      if (el.isConnected) el.click();
      closeOverflowMenu();
    }, token);
  }
  // Bậc 3: nút Download gốc, hoặc mục tải trong menu 3 chấm. unavailable = không có gì để bấm.
  async function nativeDownload(common, token) {
    ensureAlive(token);
    const direct = S.findLogicalElement('downloadButton').el;
    if (direct) return await clickNative(direct, common, token);
    const more = S.findLogicalElement('imageOverflowMenuButton').el;
    const none = { ok: false, unavailable: true, error: 'Không có nút/mục Download gốc' };
    if (!more) return none;
    let item = null;
    try {
      more.click();
      item = await waitFor(token, function () { return S.findLogicalElement('cdkMenuDownloadItem').el; }, MENU_WAIT_MS, 50);
      if (!item) return none;
      return await clickNative(item, common, token);
    } finally {
      if (!closeOverflowMenu() && !item) closeLateMenu();
    }
  }
  // Bậc 4: <a download={token}> trên blob URL do content.js quản lý.
  async function anchorDownload(blob, common, token) {
    const dlToken = newDownloadToken(common);
    const req = await requestTicket('PREPARE_BLOB_DOWNLOAD', dlToken, common, token);
    if (!req.ready) return req;
    ensureAlive(token);
    const url = URL.createObjectURL(blob);
    let res = null;
    try {
      res = await clickAndWait(dlToken, function () {
        const a = document.createElement('a');
        a.href = url;
        a.download = dlToken;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, token);
      return res;
    } finally {
      // Stop hoặc quá 120s: lượt tải có thể còn đang đọc blob, thu hồi trễ.
      if (res && !res.aborted && !res.timedOut) URL.revokeObjectURL(url);
      else setTimeout(function () { URL.revokeObjectURL(url); }, DOWNLOAD_TIMEOUT_MS);
    }
  }
  // Bậc 3 rồi Bậc 4 (khi có Blob). Tổng số lượt đã thử không quá 1 + DOWNLOAD_RETRIES.
  async function saveLarge(blob, common, token) {
    let res = await nativeDownload(common, token);
    if (res.ok || res.aborted) return res;
    let tries = res.unavailable ? 0 : 1;
    await downloadNote(token, 'Bậc 3 không tải được: ' + res.error + (blob && !res.timedOut ? ' → Bậc 4' : ''));
    while (blob && !res.timedOut && tries <= DOWNLOAD_RETRIES) {
      res = await anchorDownload(blob, common, token);
      tries++;
      if (res.ok || res.aborted) return res;
      await downloadNote(token, 'Bậc 4 lỗi (lượt ' + tries + '/' + (DOWNLOAD_RETRIES + 1) + '): ' + res.error);
      if (!res.timedOut && tries <= DOWNLOAD_RETRIES) await sleep(300, token);
    }
    return { ok: false, errorCode: 'E_DOWNLOAD_FAIL', errorMessage: res.error };
  }
  // Giữ Blob vào RAM ngay khi ảnh sẵn sàng (SPA sẽ revoke blob: khi New Chat).
  async function acquireAsset(visual, token) {
    if ((visual.type === 'img' || visual.type === 'css-bg') && /^blob:/i.test(String(visual.src || ''))) {
      const w = await waitBounded(token, fetchBlobNow(String(visual.src), token), DOWNLOAD_TIMEOUT_MS);
      if (w.aborted) return { aborted: true };
      if (w.timedOut) return { error: 'Quá ' + DOWNLOAD_TIMEOUT_MS + 'ms chưa đọc xong Blob' };
      return w.error ? { error: errText(w.error) } : w.value;
    }
    if (visual.type === 'canvas') return await canvasToBlob(visual.el);
    return {};
  }
  async function saveVisual(visual, ctx) {
    const token = ctx.token;
    const item = ctx.item;
    const settings = ctx.settings;
    const common = {
      promptId: item.id,
      attemptKey: ctx.attemptKey,
      baseFilename: U.sanitizeFilename(item.prompt, item.index),
      index: item.index,
      saveFolder: settings.saveFolder || 'gemini-auto',
      renameFile: settings.renameFile !== false
    };
    const asset = ctx.asset || {};
    const fail = async function (message) {
      const full = '[E_DOWNLOAD_FAIL] ' + message + ' (prompt #' + item.index + ')';
      await commit(token, function () { return { log: { level: 'error', message: full } }; });
      return { ok: false, errorCode: 'E_DOWNLOAD_FAIL', errorMessage: message };
    };
    try {
      if (visual.type === 'img' || visual.type === 'css-bg') {
        const src = String(visual.src || '');
        if (/^data:image\//i.test(src)) {
          // Bậc 2: đã là data URL
          return await downloadWithRetry(src, common, token);
        }
        if (isGoogleUserContentUrl(src)) {
          // Bậc 1: URL https://*.googleusercontent.com
          return await downloadWithRetry(src, common, token);
        }
        if (!/^blob:/i.test(src)) return await fail('Nguồn ảnh không hỗ trợ: ' + src.slice(0, 80));
      }
      if (asset.error && !asset.blob) await downloadNote(token, 'Không đọc được dữ liệu ảnh (' + asset.error + ') → Bậc 3');
      const blob = asset.blob || null;
      if (blob && blob.size > MAX_HARD_BYTES) return await fail('Image size exceeds 15MB safety limit (' + blob.size + ' bytes)');
      if (blob && blob.size <= MAX_DATA_URL_BYTES) {
        // Bậc 2
        const dataUrl = await blobToDataUrl(blob);
        if (!alive(token)) return { aborted: true };
        if (!dataUrl) return await fail('Không chuyển được Blob sang dataURL');
        return await downloadWithRetry(dataUrl, common, token);
      }
      // Blob lớn, Blob/canvas không đọc được, native-download-only → Bậc 3/4
      const res = await saveLarge(blob, common, token);
      if (res.ok || res.aborted) return res;
      return await fail(res.errorMessage);
    } catch (e) {
      if (isAbortErr(e) || !alive(token)) return { aborted: true };
      return await fail(errText(e));
    }
  }

  // Theo dõi + tải + kết thúc một lượt đã gửi (dùng chung cho lượt mới và lượt khôi phục).
  async function followAndFinish(token, item, attemptKey, settings, baselineTurnCount, preAlerts) {
    const itemId = item.id;
    // 5) Theo dõi DOM; 6) Giữ Blob trước mọi thao tác khác, rồi DOWNLOADING → saveVisual
    const ctx = { baselineTurnCount: baselineTurnCount, preAlerts: preAlerts, startedAt: Date.now(), ignored: new Set() };
    let mon = null;
    let asset = null;
    for (;;) {
      mon = await monitorResponse(token, ctx);
      if (mon.kind === 'stopped') return 'stopped';
      if (mon.kind === 'error') {
        if (mon.code === 'E_QUOTA_EXCEEDED') return await settleQuota(token, itemId, mon.message);
        return await settleError(token, itemId, mon.code, mon.message, settings);
      }
      asset = await acquireAsset(mon.visual, token);
      if (asset.aborted || !alive(token)) return 'stopped';
      const sig = sizeSignature(mon.visual, asset.blob);
      if (!sig || !seenImageSignatures.has(sig)) break;
      // ảnh cũ hiện lại dưới URL mới: bỏ qua, chờ tiếp ảnh mới
      ctx.ignored.add(mon.visual.src ? srcSignature(mon.visual.src) : mon.visual.el);
    }
    await commit(token, function (state) {
      patchItem(state.queue, itemId, function (cur) { return Object.assign({}, cur, { phase: 'DOWNLOADING' }); });
      state.runtime.lastActionAt = Date.now();
      return { log: { level: 'info', message: 'Đã thấy ảnh (' + mon.visual.type + '), bắt đầu tải cho prompt #' + item.index } };
    });
    ensureAlive(token);
    const saved = await saveVisual(mon.visual, { token: token, item: item, attemptKey: attemptKey, settings: settings, asset: asset });
    if (saved.aborted || !alive(token)) return 'stopped';
    if (saved.ok) {
      if (mon.visual.src) seenImageSignatures.add(srcSignature(mon.visual.src));
      const savedSig = sizeSignature(mon.visual, asset.blob);
      if (savedSig) seenImageSignatures.add(savedSig);
      const doneRes = await commit(token, function (state) {
        patchItem(state.queue, itemId, function (cur) {
          return U.transitionPromptState(cur, 'SUCCESS', { finalFilename: saved.finalFilename, attemptKey: attemptKey }, state.settings).item;
        });
        state.runtime.currentPromptId = null;
        state.runtime.lastActionAt = Date.now();
        return {
          log: {
            level: 'info',
            message: 'Đã tải xong ' + (saved.finalFilename || '(không rõ tên)') + (saved.deduplicated ? ' (dedup)' : '') + ' cho prompt #' + item.index
          }
        };
      });
      return doneRes ? 'done' : 'stopped';
    }
    // E_DOWNLOAD_FAIL → error_final ngay (Mục 0.7), không gửi lại prompt
    return await settleError(token, itemId, 'E_DOWNLOAD_FAIL', saved.errorMessage || 'Tải ảnh thất bại', settings);
  }

  // ---------- Một lượt chạy cho một prompt ----------
  function snapshotAlerts() {
    const map = new Map();
    for (const a of S.queryAllDeep('[role="alert"], mat-snack-bar-container', document)) map.set(a, textOf(a));
    return map;
  }
  function normText(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }
  function onRootChatPath() { return /\/app\/?$/.test(location.pathname); }
  function isBlankChat() {
    return onRootChatPath() && !S.queryAllDeep('model-response', document).length && !S.queryAllDeep('user-query', document).length;
  }
  // Chỉ nhận model-response CUỐI khi user-query cùng lượt chứa prompt đã gửi. -> index | -1 (hết giờ)
  async function findSentTurn(token, sentText) {
    const want = normText(sentText);
    const hit = await waitFor(token, function () {
      const all = S.queryAllDeep('model-response', document);
      if (!want || !all.length) return null;
      const box = all[all.length - 1].closest('.conversation-container');
      if (!box) return null;
      const ok = S.queryAllDeep('user-query', box).some(function (u) { return normText(textOf(u)).indexOf(want) !== -1; });
      return ok ? { index: all.length - 1 } : null;
    }, RESTORE_WAIT_MS, POLL_MS);
    return hit ? hit.index : -1;
  }

  // resume: null = lượt mới; 'unsent' = khôi phục khi chưa gửi; 'sent' = khôi phục sau khi đã gửi.
  async function runAttempt(token, itemId, settings, resume) {
    const started = await commit(token, function (state) {
      let it = null;
      patchItem(state.queue, itemId, function (cur) {
        if (resume) { it = cur; return cur; } // giữ attemptKey, retryCount, submittedAt
        const next = U.transitionPromptState(cur, 'START', {}, state.settings).item;
        next.phase = 'NAVIGATING_NEW_CHAT';
        it = next;
        return next;
      });
      if (!it) return { log: { level: 'warn', message: 'Không tìm thấy prompt trong hàng đợi: ' + itemId } };
      state.runtime.currentPromptId = it.id;
      state.runtime.lastActionAt = Date.now();
      return { log: { level: 'info', message: (resume ? 'Khôi phục prompt #' : 'Bắt đầu prompt #') + it.index + ' (lần thử ' + it.retryCount + ', ' + it.attemptKey + ')' } };
    });
    if (!started) return 'stopped';
    const item = started.queue.find(function (x) { return x && x.id === itemId; });
    if (!item) return 'final';
    const attemptKey = item.attemptKey || (item.id + ':r' + (item.retryCount || 0));
    const promptText = typeof item.prompt === 'string' ? item.prompt : '';

    try {
      ensureAlive(token);
      if (resume === 'sent') {
        const turn = await findSentTurn(token, buildPromptText(promptText, settings));
        ensureAlive(token);
        if (turn < 0) {
          return await settleError(token, itemId, 'E_PAGE_RELOADED_AFTER_SUBMIT', 'Trang tải lại sau khi gửi, không còn câu trả lời của prompt này', settings);
        }
        return await followAndFinish(token, item, attemptKey, settings, turn, snapshotAlerts());
      }
      // Hội thoại cũ có thể được vẽ lại trễ: chờ trước khi lấy baseline.
      if (resume && settings.chatMode === 'current_chat' && !onRootChatPath()) {
        await waitFor(token, function () { return S.queryAllDeep('model-response', document).length || null; }, RESTORE_WAIT_MS, POLL_MS);
      }
      // 1) New Chat (khi khôi phục mà trang đã trắng thì không bấm lại, tránh lặp tải trang)
      if (settings.chatMode !== 'current_chat' && !(resume && isBlankChat())) {
        const nc = await doNewChat(token);
        ensureAlive(token);
        if (!nc.ok) throw makeErr('E_SELECTOR_MISSING', nc.message || 'Không tìm thấy nút New Chat');
        seenImageSignatures.clear();
      }
      // 2) INPUT_READY + điền prompt
      await commit(token, function (state) {
        patchItem(state.queue, itemId, function (cur) { return Object.assign({}, cur, { phase: 'INPUT_READY' }); });
        state.runtime.lastActionAt = Date.now();
        return { log: { level: 'info', message: 'Điền prompt #' + item.index } };
      });
      ensureAlive(token);
      const textToSend = buildPromptText(promptText, settings);
      const inputRes = S.findLogicalElement('inputBox');
      const inputBox = inputRes && inputRes.el ? inputRes.el : null;
      if (!inputBox) throw makeErr('E_INPUT_FAIL', 'Không tìm thấy ô nhập prompt (inputBox)');
      fillInputBox(inputBox, textToSend);
      ensureAlive(token);
      const sendBtn = await waitFor(token, function () {
        const b = S.findLogicalElement('sendButton').el;
        return b && S.isSendReady(b) ? b : null;
      }, SEND_READY_TIMEOUT_MS, SEND_READY_POLL_MS);
      ensureAlive(token);
      if (!sendBtn) throw makeErr('E_SEND_FAIL', 'Nút Send không sẵn sàng sau khi điền prompt');

      // 3) baseline + alert có sẵn trước khi gửi
      const baselineTurnCount = S.queryAllDeep('model-response', document).length;
      const preAlerts = snapshotAlerts();

      // 4) Ghi submittedAt + phase SUBMITTED + lastActionAt XONG vào storage TRƯỚC khi click Send
      const submittedAt = Date.now();
      const sub = await commit(token, function (state) {
        patchItem(state.queue, itemId, function (cur) { return Object.assign({}, cur, { phase: 'SUBMITTED', submittedAt: submittedAt }); });
        state.runtime.lastActionAt = submittedAt;
        return null;
      });
      if (!sub) return 'stopped';
      ensureAlive(token);
      const btnToClick = S.findLogicalElement('sendButton').el;
      if (!btnToClick || !S.isSendReady(btnToClick)) throw makeErr('E_SEND_FAIL', 'Nút Send không sẵn sàng ngay trước khi bấm');
      btnToClick.click();

      return await followAndFinish(token, item, attemptKey, settings, baselineTurnCount, preAlerts);
    } catch (err) {
      if (isAbortErr(err) || !alive(token)) return 'stopped';
      const code = (err && err.code) || 'E_INPUT_FAIL';
      const message = err && err.message ? err.message : errText(err);
      if (code === 'E_SELECTOR_MISSING') { // giao diện đã đổi: dừng cả hàng đợi thay vì đốt hết prompt
        const res = await commit(token, function (state) {
          patchItem(state.queue, itemId, function (cur) {
            const next = U.transitionPromptState(cur, 'USER_STOP', { errorMessage: message }, state.settings).item;
            next.errorCode = code;
            return next;
          });
          return { log: { level: 'error', message: '[' + code + '] ' + message } };
        });
        return res ? 'selector' : 'stopped';
      }
      return await settleError(token, itemId, code, message, settings);
    }
  }

  async function finishQueue(token, reasonCode) {
    return commit(token, function (state) {
      state.runtime.isRunning = false;
      state.runtime.ownerTabId = null;
      state.runtime.currentPromptId = null;
      state.runtime.lastStopReason = reasonCode || null;
      state.runtime.lastActionAt = Date.now();
      return {
        log: {
          level: reasonCode ? 'warn' : 'info',
          message: reasonCode ? '[' + reasonCode + '] Dừng hàng đợi' : 'Hoàn tất hàng đợi'
        }
      };
    });
  }

  function randomDelayMs(settings) {
    const min = Math.round((Number(settings.delayMinSec) || 0) * 1000);
    const max = Math.round((Number(settings.delayMaxSec) || 0) * 1000);
    if (!(max > min)) return Math.max(0, min);
    return Math.round(min + Math.random() * (max - min));
  }

  async function getTabId() {
    try {
      const res = await sendRuntimeMessage({ type: 'GET_TAB_ID' });
      if (res && typeof res.tabId === 'number') return res.tabId;
    } catch (e) { /* bỏ qua */ }
    return null;
  }
  function findRunning(queue, currentId) {
    return queue.find(function (it) { return it && it.status === 'running' && it.id === currentId; }) ||
      queue.find(function (it) { return it && it.status === 'running'; }) || null;
  }
  function isDownloaded(it) {
    return it.phase === 'DOWNLOADED' || (Array.isArray(it.downloadedFilenames) && it.downloadedFilenames.length > 0);
  }
  function markDownloadedDone(it, settings) {
    const names = Array.isArray(it.downloadedFilenames) ? it.downloadedFilenames : [];
    return U.transitionPromptState(it, 'SUCCESS', { finalFilename: names[names.length - 1] || it.filename }, settings).item;
  }
  function startHeartbeat(token) {
    return setInterval(function () {
      commit(token, function (state) {
        if (state.runtime.isRunning !== true || state.runtime.ownerTabId !== myTabId) return { skip: true };
        state.runtime.lastActionAt = Date.now();
        return null;
      }).catch(noop);
    }, HEARTBEAT_MS);
  }

  async function runLoop(token, gen, resume) {
    let heartbeat = null;
    try {
      const tabId = await getTabId();
      ensureAlive(token);
      myTabId = tabId;
      if (typeof myTabId !== 'number') {
        await commit(token, function (state) {
          state.runtime.isRunning = false;
          state.runtime.ownerTabId = null;
          state.runtime.currentPromptId = null;
          state.runtime.lastStopReason = 'E_NO_GEMINI_TAB';
          state.runtime.lastActionAt = Date.now();
          return { log: { level: 'error', message: '[E_NO_GEMINI_TAB] Không lấy được tabId của tab Gemini' } };
        });
        return;
      }
      heartbeat = startHeartbeat(token);
      if (!resume) {
      // Tab khác đang chạy (còn hoạt động) thì không giành: chỉ một tab được ghi queue/runtime (Mục 7.2).
      const cur = (await chrome.storage.local.get('runtime')).runtime;
      ensureAlive(token);
      if (cur && cur.isRunning === true && typeof cur.ownerTabId === 'number' && cur.ownerTabId !== myTabId &&
          Date.now() - (Number(cur.lastActionAt) || 0) <= STALE_OWNER_MS) {
        console.warn('[Gemini Auto Image] Hàng đợi đang chạy ở tab khác, bỏ qua START_QUEUE');
        return;
      }
      // Ghi isRunning + ownerTabId (content.js tự ghi theo Mục 0.7 #8) và reset stopSignal cũ.
      const init = await commit(token, function (state) {
        const now = Date.now();
        // Prompt 'running' còn sót từ tab đã chết: không để bị bỏ quên.
        state.queue = state.queue.map(function (it) {
          if (!it || it.status !== 'running') return it;
          if (isDownloaded(it)) return markDownloadedDone(it, state.settings);
          const next = U.transitionPromptState(it, 'USER_STOP', {}, state.settings).item;
          next.errorCode = null;
          return next;
        });
        state.runtime.isRunning = true;
        state.runtime.ownerTabId = myTabId;
        state.runtime.currentPromptId = null;
        state.runtime.startedAt = now;
        state.runtime.lastActionAt = now;
        state.runtime.lastStopReason = null;
        return { log: { level: 'info', message: 'Bắt đầu xử lý hàng đợi' }, stopSignal: { requested: false, ts: null } };
      });
      if (!init) return;
      } else {
        // Khôi phục: không reset stopSignal/startedAt. Prompt đã tải xong thì chốt done ngay.
        const restored = await commit(token, function (state) {
          state.runtime.lastActionAt = Date.now();
          const logs = [{ level: 'info', message: 'Trang đã nạp lại, khôi phục hàng đợi' }];
          const cur = findRunning(state.queue, state.runtime.currentPromptId);
          if (cur && isDownloaded(cur)) {
            patchItem(state.queue, cur.id, function (it) { return markDownloadedDone(it, state.settings); });
            state.runtime.currentPromptId = null;
            logs.push({ level: 'info', message: 'Prompt #' + cur.index + ' đã tải ảnh trước khi nạp lại, không tải lại' });
          }
          return { logsPush: logs };
        });
        if (!restored) return;
        await waitFor(token, function () { return runHealthCheckSafe().ok || null; }, RESTORE_WAIT_MS, 250);
      }
      // Health check bắt buộc trước khi chạy (BR-13)
      const hc = runHealthCheckSafe();
      if (!hc.ok) {
        const missing = Array.isArray(hc.missingKeys) ? hc.missingKeys.join(', ') : '';
        await commit(token, function (state) {
          state.queue = state.queue.map(function (it) {
            if (!it || it.status !== 'running') return it;
            const next = U.transitionPromptState(it, 'USER_STOP', {}, state.settings).item;
            next.errorCode = 'E_SELECTOR_MISSING';
            return next;
          });
          state.runtime.isRunning = false;
          state.runtime.ownerTabId = null;
          state.runtime.currentPromptId = null;
          state.runtime.lastStopReason = 'E_SELECTOR_MISSING';
          state.runtime.lastActionAt = Date.now();
          return { log: { level: 'error', message: '[E_SELECTOR_MISSING] Health check thất bại, thiếu selector: ' + missing } };
        });
        return;
      }
      await commit(token, function () { return { log: { level: 'info', message: 'Health check passed' } }; });
      ensureAlive(token);

      let needDelay = !!resume; // nạp lại lúc đang nghỉ giữa hai prompt: vẫn nghỉ rồi mới chạy
      let resumePending = !!resume;
      for (;;) {
        ensureAlive(token);
        const snap = await readSnapshot();
        ensureAlive(token);
        const queue = Array.isArray(snap.queue) ? snap.queue : [];
        const settings = normSettings(snap.settings);
        let item = null;
        let mode = null;
        if (resumePending) {
          resumePending = false;
          const cur = (await chrome.storage.local.get('runtime')).runtime;
          ensureAlive(token);
          item = findRunning(queue, cur && cur.currentPromptId);
          if (item) mode = item.submittedAt ? 'sent' : 'unsent';
        }
        if (!item) item = queue.find(function (it) { return it && (it.status === 'pending' || it.status === 'error'); });
        if (!item) break;
        if (mode) {
          // lượt khôi phục: chạy ngay, không nghỉ
        } else if (item.status === 'error') {
          const rc = Math.max(1, Math.trunc(Number(item.retryCount) || 1));
          const ms = BACKOFF_BASE_MS * Math.pow(2, rc - 1);
          await commit(token, function (state) {
            state.runtime.lastActionAt = Date.now();
            return { log: { level: 'info', message: 'Chờ backoff ' + ms + 'ms trước khi thử lại prompt #' + (item.index || '') } };
          });
          ensureAlive(token);
          await sleep(ms, token);
          ensureAlive(token);
          needDelay = false;
        } else if (needDelay) {
          const ms = randomDelayMs(settings);
          await commit(token, function (state) {
            state.runtime.lastActionAt = Date.now();
            return { log: { level: 'info', message: 'Chờ ngẫu nhiên ' + ms + 'ms trước prompt kế tiếp' } };
          });
          ensureAlive(token);
          await sleep(ms, token);
          ensureAlive(token);
          needDelay = false;
        }
        const outcome = await runAttempt(token, item.id, settings, mode);
        if (outcome === 'stopped' || !alive(token)) return;
        if (outcome === 'selector') { await finishQueue(token, 'E_SELECTOR_MISSING'); return; }
        if (outcome === 'quota') { await finishQueue(token, 'E_QUOTA_EXCEEDED'); return; }
        needDelay = true;
      }
      await finishQueue(token, null);
    } catch (err) {
      if (isAbortErr(err) || !alive(token)) return; // đã dừng: requestStop lo phần ghi storage
      await commit(token, function (state) {
        state.queue = state.queue.map(function (it) {
          if (!it || it.status !== 'running') return it;
          return U.transitionPromptState(it, 'ERROR', { errorCode: 'E_INPUT_FAIL', errorMessage: errText(err) }, state.settings).item;
        });
        state.runtime.isRunning = false;
        state.runtime.ownerTabId = null;
        state.runtime.currentPromptId = null;
        state.runtime.lastStopReason = 'E_INPUT_FAIL';
        state.runtime.lastActionAt = Date.now();
        return { log: { level: 'error', message: '[E_INPUT_FAIL] Lỗi không mong đợi trong vòng lặp: ' + errText(err) } };
      }).catch(noop);
    } finally {
      if (heartbeat !== null) clearInterval(heartbeat);
      if (gen === loopGen) loopActive = false;
    }
  }

  function handleStartQueue() {
    if (booting) { booting.start = true; booting.stop = false; return true; } // boot() quyết định, không tạo vòng thứ hai
    if (loopActive) return false; // gọi lần hai khi đang chạy: không tạo vòng lặp thứ hai
    startLoop(false);
    return true;
  }
  function startLoop(resume) {
    loopActive = true;
    isAborted = false;
    stopReason = null;
    const gen = ++loopGen;
    const token = ++runSeq;
    activeToken = token;
    try { fetchAbort = new AbortController(); } catch (e) { fetchAbort = null; }
    runLoop(token, gen, resume).catch(noop);
  }

  // ---------- Khôi phục khi content.js nạp lại (Mục 11.3A) ----------
  // Stop hoặc khoá cũ: trả lại hàng đợi, không tự chạy.
  function releaseOwner(tabId, reason) {
    return commit(null, function (state) {
      if (state.runtime.isRunning !== true || state.runtime.ownerTabId !== tabId) return { skip: true };
      state.queue = state.queue.map(function (it) {
        if (!it || it.status !== 'running') return it;
        if (isDownloaded(it)) return markDownloadedDone(it, state.settings);
        const next = U.transitionPromptState(it, 'USER_STOP', {}, state.settings).item;
        if (!reason) next.errorCode = null;
        return next;
      });
      state.runtime.isRunning = false;
      state.runtime.ownerTabId = null;
      state.runtime.currentPromptId = null;
      state.runtime.lastStopReason = reason;
      state.runtime.lastActionAt = Date.now();
      return {
        log: {
          level: 'warn',
          message: reason ? '[' + reason + '] Đã dừng hàng đợi' : 'Hàng đợi không hoạt động quá ' + STALE_OWNER_MS + 'ms, dừng an toàn'
        }
      };
    });
  }
  async function boot() {
    const flags = { start: false, stop: false };
    booting = flags;
    try {
      const first = (await chrome.storage.local.get('runtime')).runtime;
      if (!first || first.isRunning !== true) return;
      const tabId = await getTabId();
      if (tabId === null || tabId !== first.ownerTabId) return;
      const data = await chrome.storage.local.get(['runtime', 'stopSignal']);
      const rt = data.runtime;
      if (!rt || rt.isRunning !== true || rt.ownerTabId !== tabId) return;
      myTabId = tabId;
      const userStop = flags.stop || !!(data.stopSignal && data.stopSignal.requested === true);
      if (userStop || Date.now() - (Number(rt.lastActionAt) || 0) > STALE_OWNER_MS) {
        await releaseOwner(tabId, userStop ? 'E_USER_STOPPED' : null);
        return;
      }
      booting = null;
      startLoop(true);
    } catch (e) {
      console.warn('[Gemini Auto Image] Không khôi phục được hàng đợi: ' + errText(e));
    } finally {
      if (booting === flags) {
        booting = null;
        if (flags.start) handleStartQueue();
      }
    }
  }

  // ---------- Message + storage listeners ----------
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
      const respond = function (p) { try { sendResponse(p); } catch (e) { /* kênh đóng */ } };
      switch (msg.type) {
        case 'PING_GEMINI_TAB':
          respond({ type: 'STATUS_RESPONSE', ok: true, isRunning: loopActive, missingKeys: [], errorCode: null, message: 'Gemini tab sẵn sàng' });
          return false;
        case 'HEALTH_CHECK': {
          const hc = runHealthCheckSafe();
          const missing = Array.isArray(hc.missingKeys) ? hc.missingKeys : [];
          respond({
            type: 'STATUS_RESPONSE',
            ok: !!hc.ok,
            isRunning: loopActive,
            missingKeys: missing,
            details: hc.details || {},
            errorCode: hc.ok ? null : 'E_SELECTOR_MISSING',
            message: hc.ok ? 'Health check passed' : ('Thiếu selector: ' + missing.join(', '))
          });
          return false;
        }
        case 'START_QUEUE': {
          const started = handleStartQueue();
          respond({
            type: 'STATUS_RESPONSE', ok: true, isRunning: true, missingKeys: [], errorCode: null,
            message: started ? 'Đã bắt đầu hàng đợi' : 'Hàng đợi đang chạy'
          });
          return false;
        }
        case 'STOP_QUEUE': {
          requestStop('E_USER_STOPPED');
          respond({ type: 'STATUS_RESPONSE', ok: true, isRunning: loopActive, missingKeys: [], errorCode: null, message: 'Đã yêu cầu dừng (< 1s)' });
          return false;
        }
        case 'DOWNLOAD_RESULT': {
          const resolve = resultWaiters.get(msg.token);
          if (resolve) resolve(msg);
          return false;
        }
        default:
          return false;
      }
    });
  }
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes || !changes.stopSignal) return;
      const nv = changes.stopSignal.newValue;
      if (nv && nv.requested === true) requestStop('E_USER_STOPPED');
    });
  }
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && U && S) boot();
})();
