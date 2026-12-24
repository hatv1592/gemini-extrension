// Popup (Classic Script). Single-writer (Mục 7.2 + 0.7): popup KHÔNG BAO GIỜ ghi `runtime`;
// khi đang chạy chỉ ghi `stopSignal`.
(function () {
  'use strict';

  const STALE_MS = 180000; // quá mức này coi như vòng chạy đã chết
  const MAX_LOGS = 500;
  const DRAFT_KEY = 'gai_draft';
  const GEMINI_URL = 'https://gemini.google.com/*';
  const DEFAULTS = {
    delayMinSec: 5, delayMaxSec: 10, maxRetries: 3, chatMode: 'new_chat', renameFile: true,
    saveFolder: 'gemini-auto', aspectRatio: 'auto', imageQuality: 'auto', language: 'vi'
  };
  const STATUS_TEXT = { pending: 'chờ', running: 'đang chạy', done: 'xong', error: 'lỗi, sẽ thử lại', error_final: 'lỗi' };
  const ERROR_TEXT = {
    E_NO_GEMINI_TAB: 'Không có tab Gemini hoặc tab đã bị đóng',
    E_SELECTOR_MISSING: 'Giao diện Gemini đã đổi, không tìm thấy nút/ô cần dùng',
    E_INPUT_FAIL: 'Không điền được prompt vào ô nhập',
    E_SEND_FAIL: 'Không bấm được nút gửi',
    E_QUOTA_EXCEEDED: 'Đã hết lượt tạo ảnh hôm nay',
    E_RATE_LIMITED: 'Gửi quá nhanh, Gemini tạm chặn',
    E_IMAGE_TIMEOUT: 'Chờ quá lâu mà không có ảnh',
    E_DOWNLOAD_FAIL: 'Tải ảnh thất bại',
    E_USER_STOPPED: 'Bạn đã bấm Dừng',
    E_PAGE_RELOADED_AFTER_SUBMIT: 'Trang tải lại sau khi gửi, mất câu trả lời',
    E_NO_IMAGE_RETURNED: 'Gemini chỉ trả lời chữ, không tạo ảnh'
  };

  const $ = (id) => document.getElementById(id);
  const state = { queue: [], runtime: {}, settings: DEFAULTS, logs: [] };
  let busy = false;

  // ---------- Đọc trạng thái ----------
  function isAlive(rt) {
    return !!rt && rt.isRunning === true && Date.now() - (Number(rt.lastActionAt) || 0) <= STALE_MS;
  }
  // 'running' còn sót khi vòng chạy đã chết vẫn chạy lại được (content.js đưa về pending khi START).
  function hasRunnable(queue) {
    return queue.some((it) => it && (it.status === 'pending' || it.status === 'error' || it.status === 'running'));
  }
  async function readAll() {
    const d = await chrome.storage.local.get(['queue', 'runtime', 'settings', 'logs']);
    return {
      queue: Array.isArray(d.queue) ? d.queue : [],
      runtime: d.runtime && typeof d.runtime === 'object' ? d.runtime : {},
      settings: Object.assign({}, DEFAULTS, d.settings),
      logs: Array.isArray(d.logs) ? d.logs : []
    };
  }

  // ---------- Hiển thị ----------
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function notify(message, isError) {
    const box = $('notice');
    box.textContent = message || '';
    box.hidden = !message;
    box.classList.toggle('error', !!isError);
  }

  function renderStatus() {
    const running = isAlive(state.runtime);
    const q = state.queue;
    const count = (...s) => q.filter((it) => it && s.includes(it.status)).length;
    const images = q.reduce((n, it) => n + (it && Array.isArray(it.downloadedFilenames) ? it.downloadedFilenames.length : 0), 0);
    const summary = 'Chờ: ' + count('pending') + ' | Lỗi: ' + count('error', 'error_final') + ' | Đã tạo: ' + images + ' ảnh';
    let head;
    if (running) {
      head = 'Đang chạy: ' + Math.min(q.length, count('done', 'error_final') + 1) + '/' + q.length;
    } else if (state.runtime.isRunning === true && hasRunnable(q)) {
      head = 'Lần chạy trước bị ngắt giữa chừng, bấm Chạy để tiếp tục';
    } else {
      const reason = ERROR_TEXT[state.runtime.lastStopReason];
      head = reason ? 'Đã dừng: ' + reason : 'Sẵn sàng (' + count('done') + '/' + q.length + ' xong)';
    }
    $('banner').textContent = head + ' | ' + summary;
    $('banner').classList.toggle('running', running);

    $('run').disabled = busy || running || !hasRunnable(q);
    $('stop').disabled = !running;
    $('clear').disabled = busy || running || q.length === 0;
    $('add').disabled = busy || running;
    $('clearLogs').disabled = busy || running || state.logs.length === 0;
    $('copyLogs').disabled = state.logs.length === 0;
    $('settingsFields').disabled = running;
    $('settingsLock').hidden = !running;
    if (running || q.length === 0) $('confirmClear').hidden = true;
  }

  function renderQueue() {
    $('queue').replaceChildren(...state.queue.filter(Boolean).map((it) => {
      const li = el('li');
      const text = String(it.prompt || '');
      li.append(
        el('strong', '#' + it.index),
        el('span', STATUS_TEXT[it.status] || it.status, 'badge ' + it.status),
        el('span', text.length > 40 ? text.slice(0, 40) + '…' : text)
      );
      li.title = text;
      if (it.status !== 'done' && it.status !== 'running' && (it.errorCode || it.errorMessage)) {
        li.append(el('div', ERROR_TEXT[it.errorCode] || it.errorMessage || it.errorCode, 'reason'));
      }
      return li;
    }));
    $('queueEmpty').hidden = state.queue.length > 0;
  }

  function logLine(entry) {
    const time = new Date(entry.ts).toLocaleString('vi-VN');
    return time + ' [' + (entry.level || 'info') + '] ' + entry.message;
  }
  function renderLogs() {
    const box = $('logs');
    box.replaceChildren(...state.logs.slice(-MAX_LOGS).filter(Boolean).map((e) => el('div', logLine(e), e.level)));
    $('logsEmpty').hidden = state.logs.length > 0;
    box.scrollTop = box.scrollHeight;
  }

  function fillSettings(s) {
    for (const key of ['delayMinSec', 'delayMaxSec', 'maxRetries', 'chatMode', 'aspectRatio', 'saveFolder']) {
      $(key).value = s[key];
    }
    $('renameFile').checked = s.renameFile !== false;
  }

  // ---------- Tab Gemini ----------
  async function findGeminiTab() {
    const active = await chrome.tabs.query({ url: GEMINI_URL, active: true, lastFocusedWindow: true });
    if (active.length) return active[0];
    const any = await chrome.tabs.query({ url: GEMINI_URL });
    return any[0] || null;
  }

  // Trả { ok, tabId, message }
  async function healthCheck() {
    const tab = await findGeminiTab();
    if (!tab) {
      return { ok: false, message: '[E_NO_GEMINI_TAB] Chưa có tab Gemini. Hãy mở https://gemini.google.com, đăng nhập rồi thử lại.' };
    }
    let res = null;
    try { res = await chrome.tabs.sendMessage(tab.id, { type: 'HEALTH_CHECK' }); } catch (e) { res = null; }
    if (!res) {
      return { ok: false, message: 'Tab Gemini không phản hồi. Hãy tải lại tab Gemini (F5) rồi thử lại.' };
    }
    if (!res.ok) {
      const missing = Array.isArray(res.missingKeys) && res.missingKeys.length ? res.missingKeys.join(', ') : 'không rõ';
      return { ok: false, message: '[E_SELECTOR_MISSING] Trang Gemini thiếu: ' + missing + '. Hãy kiểm tra đã đăng nhập, hoặc sửa selectors.js.' };
    }
    return { ok: true, tabId: tab.id, message: 'Kết nối tốt, có thể chạy.' };
  }

  // ---------- Hành động ----------
  // Chạy tuần tự một thao tác, khóa nút trong lúc chờ và báo lỗi nếu có.
  async function action(fn) {
    if (busy) return;
    busy = true;
    notify('');
    renderStatus();
    try {
      await fn();
    } catch (e) {
      notify(e && e.message ? e.message : String(e), true);
    } finally {
      busy = false;
      renderStatus();
    }
  }
  // Đọc lại storage ngay trước khi ghi; từ chối nếu đang chạy.
  async function freshIdle() {
    const fresh = await readAll();
    if (isAlive(fresh.runtime)) {
      notify('Đang chạy, hãy bấm Dừng trước.', true);
      return null;
    }
    return fresh;
  }

  async function addPrompts() {
    const prompts = globalThis.GeminiUtils.parsePrompts($('prompts').value);
    if (!prompts.length) { notify('Chưa có prompt nào để thêm.', true); return; }
    const fresh = await freshIdle();
    if (!fresh) return;
    let index = fresh.queue.reduce((max, it) => Math.max(max, Number(it && it.index) || 0), 0);
    const now = Date.now();
    const items = prompts.map((prompt) => {
      index += 1;
      return {
        id: 'p_' + now + '_' + index, index, prompt, status: 'pending', retryCount: 0, attemptKey: null,
        phase: 'IDLE', submittedAt: null, downloadedFilenames: [], downloadedForAttempt: null,
        errorCode: null, errorMessage: null, filename: null, createdAt: now
      };
    });
    await chrome.storage.local.set({ queue: fresh.queue.concat(items) });
    $('prompts').value = '';
    saveDraft();
    notify('Đã thêm ' + items.length + ' prompt.');
  }

  async function run() {
    const health = await healthCheck();
    if (!health.ok) { notify(health.message, true); return; }
    const fresh = await freshIdle();
    if (!fresh) return;
    if (!hasRunnable(fresh.queue)) { notify('Không còn prompt nào để chạy.', true); return; }
    await chrome.storage.local.set({ stopSignal: { requested: false, ts: null } });
    const res = await chrome.tabs.sendMessage(health.tabId, { type: 'START_QUEUE' });
    if (!res || !res.ok) { notify('Không bắt đầu được, hãy tải lại tab Gemini.', true); return; }
    notify('Đã bắt đầu. Giữ tab Gemini mở trong lúc chạy.');
  }

  // Dừng không đi qua action(): phải bấm được ngay cả khi đang có thao tác khác.
  async function stop() {
    try {
      await chrome.storage.local.set({ stopSignal: { requested: true, ts: Date.now() } });
      const { runtime } = await chrome.storage.local.get('runtime');
      if (runtime && typeof runtime.ownerTabId === 'number') {
        // stopSignal đã ghi nên tab không nhận message vẫn dừng được.
        await chrome.tabs.sendMessage(runtime.ownerTabId, { type: 'STOP_QUEUE' }).catch(() => {});
      }
      notify('Đã yêu cầu dừng.');
    } catch (e) {
      notify('Không dừng được: ' + e.message, true);
    }
  }

  async function clearQueue() {
    $('confirmClear').hidden = true;
    if (!await freshIdle()) return;
    await chrome.storage.local.set({ queue: [] });
    notify('Đã xóa hàng đợi.');
  }

  function readSettingsForm() {
    const num = (id) => ($(id).value.trim() === '' ? NaN : Number($(id).value));
    const delayMinSec = num('delayMinSec');
    const delayMaxSec = num('delayMaxSec');
    const maxRetries = num('maxRetries');
    const saveFolder = $('saveFolder').value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!(delayMinSec >= 0 && Number.isFinite(delayMaxSec) && delayMaxSec >= 0)) throw new Error('Thời gian nghỉ phải là số từ 0 trở lên.');
    if (delayMinSec > delayMaxSec) throw new Error('Thời gian nghỉ ít nhất không được lớn hơn nhiều nhất.');
    if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 10) throw new Error('Số lần thử lại phải từ 1 đến 10.');
    if (!saveFolder || saveFolder.startsWith('/') || /[<>:"|?*]/.test(saveFolder) ||
        saveFolder.split('/').some((p) => !p.trim() || p.startsWith('.') || p.endsWith('.'))) {
      throw new Error('Tên thư mục không hợp lệ (ví dụ đúng: gemini-auto).');
    }
    return {
      delayMinSec, delayMaxSec, maxRetries, saveFolder,
      chatMode: $('chatMode').value,
      aspectRatio: $('aspectRatio').value,
      renameFile: $('renameFile').checked
    };
  }
  async function saveSettings(values, message) {
    const fresh = await freshIdle();
    if (!fresh) return;
    const settings = Object.assign({}, fresh.settings, values);
    await chrome.storage.local.set({ settings });
    fillSettings(settings);
    notify(message);
  }

  async function copyLogs() {
    await navigator.clipboard.writeText(state.logs.map(logLine).join('\n'));
    notify('Đã sao chép nhật ký.');
  }
  async function clearLogs() {
    if (!await freshIdle()) return;
    await chrome.storage.local.set({ logs: [] });
    notify('Đã xóa nhật ký.');
  }

  // ---------- Bản nháp ----------
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, $('prompts').value); } catch (e) { /* không lưu được thì thôi */ }
  }
  async function loadFile() {
    const file = $('file').files[0];
    $('file').value = '';
    if (!file) return;
    const text = (await file.text()).replace(/^\uFEFF/, '');
    const current = $('prompts').value.trimEnd();
    $('prompts').value = current ? current + '\n\n' + text : text;
    saveDraft();
    notify('Đã nạp file. Xem lại rồi bấm "Thêm vào hàng đợi".');
  }

  // ---------- Khởi tạo ----------
  function bind() {
    for (const tab of document.querySelectorAll('.tab')) {
      tab.addEventListener('click', () => {
        for (const other of document.querySelectorAll('.tab')) {
          other.classList.toggle('active', other === tab);
          $('tab-' + other.dataset.tab).hidden = other !== tab;
        }
        notify('');
        if (tab.dataset.tab === 'logs') $('logs').scrollTop = $('logs').scrollHeight;
      });
    }
    $('prompts').addEventListener('input', saveDraft);
    $('pickFile').addEventListener('click', () => $('file').click());
    $('file').addEventListener('change', () => action(loadFile));
    $('add').addEventListener('click', () => action(addPrompts));
    $('run').addEventListener('click', () => action(run));
    $('stop').addEventListener('click', stop);
    $('check').addEventListener('click', () => action(async () => {
      const health = await healthCheck();
      notify(health.message, !health.ok);
    }));
    $('clear').addEventListener('click', () => { $('confirmClear').hidden = false; });
    $('clearNo').addEventListener('click', () => { $('confirmClear').hidden = true; });
    $('clearYes').addEventListener('click', () => action(clearQueue));
    $('settingsForm').addEventListener('submit', (event) => {
      event.preventDefault();
      action(() => saveSettings(readSettingsForm(), 'Đã lưu cài đặt.'));
    });
    $('reset').addEventListener('click', () => action(() => saveSettings(DEFAULTS, 'Đã đặt lại mặc định.')));
    $('copyLogs').addEventListener('click', () => action(copyLogs));
    $('clearLogs').addEventListener('click', () => action(clearLogs));
  }

  async function init() {
    try { $('prompts').value = localStorage.getItem(DRAFT_KEY) || ''; } catch (e) { /* bỏ qua */ }
    bind();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.queue) state.queue = changes.queue.newValue || [];
      if (changes.runtime) {
        const wasAlive = isAlive(state.runtime);
        state.runtime = changes.runtime.newValue || {};
        if (wasAlive && !isAlive(state.runtime)) notify(''); // banner đã nói kết quả
      }
      if (changes.logs) { state.logs = changes.logs.newValue || []; renderLogs(); }
      if (changes.settings) state.settings = Object.assign({}, DEFAULTS, changes.settings.newValue);
      if (changes.queue) renderQueue();
      renderStatus();
    });
    Object.assign(state, await readAll());
    fillSettings(state.settings);
    renderQueue();
    renderLogs();
    renderStatus();
    setInterval(renderStatus, 5000); // để phát hiện vòng chạy đã chết
  }

  init().catch((e) => notify('Không đọc được dữ liệu: ' + e.message, true));
})();
