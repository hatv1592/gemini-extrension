// extension/selectors.js — Classic Script (Mục 11.2 FULL-SPEC v1.2, selector DOM thật đã xác thực).
// Chỉ đăng ký globalThis.GeminiSelectors khi nạp; KHÔNG chạm DOM ở top-level.
(function (root) {
  'use strict';

  const GEMINI_SELECTORS = {
    inputBox: [
      'input-area-v2 [data-test-id="textarea-wrapper"] rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
      'rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
      'rich-textarea div[contenteditable="true"][role="textbox"]:not(.ql-clipboard)',
      'input-area-v2 div[contenteditable="true"][role="textbox"]:not(.ql-clipboard)'
    ],
    composerActionArea: [
      'input-area-v2 .input-buttons-wrapper-bottom',
      'input-area-v2 [data-test-id="send-button-container"]',
      'input-area-v2 speech-dictation-mic-button'
    ],
    sendButton: [
      'input-area-v2 [data-test-id="send-button-container"] button',
      'input-area-v2 gem-icon-button.send-button.submit button',
      'input-area-v2 gem-icon-button.send-button button',
      'input-area-v2 button:has(mat-icon[data-mat-icon-name="arrow_upward"])',
      'input-area-v2 button:has(mat-icon[fonticon="arrow_upward"])'
    ],
    newChatButton: [
      'bard-sidenav gem-nav-list-item a[href="/app"]:has(mat-icon[data-mat-icon-name="gemini_chat"])',
      'bard-sidenav .top-action-list a[href="/app"]',
      'bard-sidenav a[href="/app"]:not([data-test-id="conversation"] a)',
      'a[href="/app"]:has(mat-icon[fonticon="gemini_chat"])',
      '[data-test-id="new-chat-button"]'
    ],
    chatContainer: ['chat-window', 'main', '[role="main"]', '.conversation-container'],
    responseTurn: ['model-response'],
    responseComplete: [
      '.response-footer.complete',
      'message-actions [data-test-id="thumb-up-button"]',
      'message-actions [data-test-id="regenerate-button"]'
    ],
    resultImage: [
      'generated-image single-image img.image.loaded',
      'generated-image single-image img.image',
      '.generated-images img[src^="blob:"]',
      'img[src^="blob:"]:not([data-test-id="uploaded-img"])',
      'img[src*="googleusercontent.com"]:not([data-test-id="uploaded-img"])'
    ],
    downloadButton: [
      'generated-image button[data-test-id*="download"]',
      'generated-image [data-test-id*="download"] button',
      'generated-image button:has(mat-icon[data-mat-icon-name*="download"])'
    ],
    imageOverflowMenuButton: [
      'generated-image generated-image-overflow-menu button',
      'generated-image .generated-image-controls button:has(mat-icon[data-mat-icon-name="more_horiz"])'
    ],
    cdkMenuDownloadItem: [
      'button[role="menuitem"]:has(mat-icon[data-mat-icon-name*="download"])',
      'a[role="menuitem"]:has(mat-icon[data-mat-icon-name*="download"])',
      '[role="menuitem"][data-test-id*="download"]'
    ],
    quotaAlertContainer: ['model-response-disclaimers', '[role="alert"]', 'mat-snack-bar-container']
  };

  const SELECTOR_FALLBACK_REGEX = {
    sendAria: /\b(send|submit)\b|gửi tin nhắn|gửi/i,
    stopAria: /\bstop\b|dừng|ngừng/i,
    newChatAria: /new chat|cuộc trò chuyện mới|đoạn chat mới/i,
    downloadAria: /download|tải xuống|tải hình ảnh|full size|kích thước đầy đủ/i
  };

  // Bộ lọc loại trừ bắt buộc (Mục 11.2 B/C/D)
  const HISTORY_SEL = '[data-test-id="all-conversations"], [data-test-id="conversation"], .chat-history-list';
  const SIDENAV_SEL = 'bard-sidenav';
  const TURN_SEL = 'model-response';
  const CDK_MENU_SEL = '.cdk-overlay-container [role="menu"]';
  const MAX_DEPTH = 64;

  function getDoc(node) {
    if (!node) return typeof document !== 'undefined' ? document : null;
    if (node.nodeType === 9) return node;
    return node.ownerDocument || (typeof document !== 'undefined' ? document : null);
  }

  function collectDeep(sel, scope, out, depth) {
    if (!scope || depth > MAX_DEPTH) return;
    if (typeof scope.querySelectorAll === 'function') {
      let list = null;
      try { list = scope.querySelectorAll(sel); } catch (e) { list = null; }
      if (list) for (let i = 0; i < list.length; i++) out.push(list[i]);
    }
    const doc = getDoc(scope);
    if (!doc || typeof doc.createTreeWalker !== 'function') return;
    const show = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_ELEMENT : 1;
    let walker;
    try { walker = doc.createTreeWalker(scope, show); } catch (e) { return; }
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.shadowRoot) collectDeep(sel, node.shadowRoot, out, depth + 1);
    }
  }

  // queryAllDeep(selector, root = document): mọi phần tử khớp, duyệt xuyên open shadowRoot.
  function queryAllDeep(selector, rootNode) {
    const out = [];
    const start = rootNode || (typeof document !== 'undefined' ? document : null);
    if (typeof selector !== 'string' || !selector || !start) return out;
    collectDeep(selector, start, out, 0);
    return out;
  }

  function isVisible(el) {
    if (!el) return false;
    if (typeof el.getBoundingClientRect !== 'function') return true;
    let rect = null;
    try { rect = el.getBoundingClientRect(); } catch (e) { return true; }
    return rect ? (rect.width > 0 && rect.height > 0) : true;
  }

  function firstMatch(selectors, rootNode, filterFn) {
    if (!Array.isArray(selectors)) return { el: null, matchedBy: null };
    for (const sel of selectors) {
      for (const el of queryAllDeep(sel, rootNode)) {
        if (!isVisible(el)) continue;
        if (filterFn && !filterFn(el, sel)) continue;
        return { el: el, matchedBy: sel };
      }
    }
    return { el: null, matchedBy: null };
  }

  function labelText(el) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    const parts = [];
    for (const name of ['aria-label', 'mattooltip', 'title', 'data-tooltip']) {
      const value = el.getAttribute(name);
      if (value) parts.push(String(value));
    }
    if (typeof el.innerText === 'string' && el.innerText) parts.push(el.innerText);
    else if (typeof el.textContent === 'string' && el.textContent) parts.push(el.textContent);
    return parts.join(' ');
  }

  function getElementText(el) {
    if (!el) return '';
    if (typeof el.innerText === 'string') return el.innerText;
    if (typeof el.textContent === 'string') return el.textContent;
    return '';
  }

  function closestSafe(el, selector) {
    if (!el || typeof el.closest !== 'function') return null;
    try { return el.closest(selector); } catch (e) { return null; }
  }

  function tagOf(el) {
    return String((el && el.tagName) || '').toLowerCase();
  }

  function getIconNames(el) {
    const names = [];
    if (!el || typeof el.querySelectorAll !== 'function') return names;
    let icons = null;
    try { icons = el.querySelectorAll('mat-icon, [data-mat-icon-name], [fonticon]'); } catch (e) { icons = null; }
    if (!icons) return names;
    for (const ic of icons) {
      if (typeof ic.getAttribute !== 'function') continue;
      const name = ic.getAttribute('data-mat-icon-name') || ic.getAttribute('fonticon') || '';
      if (name) names.push(String(name).toLowerCase());
    }
    return names;
  }

  // --- Bộ lọc loại trừ ---
  function isQlClipboard(el) {
    if (!el) return true;
    if (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('ql-clipboard')) return true;
    const cls = typeof el.getAttribute === 'function' ? el.getAttribute('class') : '';
    return !!cls && /(^|\s)ql-clipboard(\s|$)/.test(cls);
  }
  function isNotInHistory(el) { return !closestSafe(el, HISTORY_SEL); }       // newChatButton
  function isOutsideSidenav(el) { return !closestSafe(el, SIDENAV_SEL); }     // chatContainer
  function isInsideUserQuery(el) { return !!closestSafe(el, 'user-query'); }
  function isExcludedResultImage(el) {                                        // resultImage
    if (!el) return true;
    if (typeof el.getAttribute === 'function' && el.getAttribute('data-test-id') === 'uploaded-img') return true;
    return isInsideUserQuery(el);
  }

  function getLastResponseEl(rootNode) {
    const start = rootNode || (typeof document !== 'undefined' ? document : null);
    if (!start) return null;
    const turns = queryAllDeep(TURN_SEL, start);
    return turns.length ? turns[turns.length - 1] : null;
  }

  function isStopButton(btn) {
    if (!btn) return false;
    if (typeof btn.getAttribute === 'function' && /stop/i.test(String(btn.getAttribute('data-test-id') || ''))) return true;
    const isStopIcon = function (names) { return names.indexOf('stop') !== -1 || names.indexOf('stop_circle') !== -1; };
    if (isStopIcon(getIconNames(btn))) return true;
    const holder = closestSafe(btn, 'gem-icon-button, button');
    if (holder && holder !== btn) {
      if (/\bstop\b/i.test(typeof holder.className === 'string' ? holder.className : '')) return true;
      if (isStopIcon(getIconNames(holder))) return true;
    }
    return SELECTOR_FALLBACK_REGEX.stopAria.test(labelText(btn));
  }

  // --- Fallback tầng 3 (regex đa ngôn ngữ) ---
  function sendFallback(rootNode) {
    const seen = new Set();
    for (const btn of queryAllDeep('input-area-v2 button, gem-icon-button.send-button button', rootNode)) {
      if (seen.has(btn)) continue;
      seen.add(btn);
      if (!isVisible(btn) || closestSafe(btn, SIDENAV_SEL) || isStopButton(btn)) continue;
      if (SELECTOR_FALLBACK_REGEX.sendAria.test(labelText(btn))) return { el: btn, matchedBy: 'fallback:sendAria' };
    }
    return { el: null, matchedBy: null };
  }

  function newChatFallback(rootNode) {
    const seen = new Set();
    for (const el of queryAllDeep('bard-sidenav a, bard-sidenav button, a[href="/app"], a[href^="/app/"]', rootNode)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (!isVisible(el) || !isNotInHistory(el)) continue;
      if (SELECTOR_FALLBACK_REGEX.newChatAria.test(labelText(el))) return { el: el, matchedBy: 'fallback:newChatAria' };
    }
    return { el: null, matchedBy: null };
  }

  // Fallback tổ tiên của input-area-v2 ngoài bard-sidenav (màn hình chào /app chưa có .conversation-container).
  function chatContainerFallback(rootNode) {
    const inputs = queryAllDeep('input-area-v2', rootNode);
    for (let i = inputs.length - 1; i >= 0; i--) {
      if (!isOutsideSidenav(inputs[i])) continue;
      let node = inputs[i].parentElement;
      let candidate = null;
      for (let guard = 0; node && node.nodeType === 1 && guard < 200; guard++) {
        const tag = tagOf(node);
        if (tag === 'body' || tag === 'html') break;
        if (isOutsideSidenav(node)) candidate = node;
        node = node.parentElement;
      }
      if (candidate && isVisible(candidate)) return { el: candidate, matchedBy: 'fallback:inputAreaAncestor' };
    }
    return { el: null, matchedBy: null };
  }

  function downloadButtonFallback(lastResponseEl) {
    for (const btn of queryAllDeep('generated-image button, generated-image [role="button"]', lastResponseEl)) {
      if (!isVisible(btn) || isInsideUserQuery(btn)) continue;
      if (SELECTOR_FALLBACK_REGEX.downloadAria.test(labelText(btn))) return { el: btn, matchedBy: 'fallback:downloadAria' };
    }
    return { el: null, matchedBy: null };
  }

  function overflowMenuFallback(lastResponseEl) {
    for (const btn of queryAllDeep('generated-image button, generated-image [role="button"]', lastResponseEl)) {
      if (!isVisible(btn) || isInsideUserQuery(btn)) continue;
      if (getIconNames(btn).indexOf('more_horiz') !== -1) return { el: btn, matchedBy: 'fallback:more_horiz' };
    }
    return { el: null, matchedBy: null };
  }

  function findCdkMenuDownloadItem(rootNode) {
    for (const menu of queryAllDeep(CDK_MENU_SEL, rootNode)) {
      const matched = firstMatch(GEMINI_SELECTORS.cdkMenuDownloadItem, menu);
      if (matched.el) return matched;
      for (const item of queryAllDeep('[role="menuitem"]', menu)) {
        if (isVisible(item) && SELECTOR_FALLBACK_REGEX.downloadAria.test(labelText(item))) {
          return { el: item, matchedBy: 'fallback:downloadAria' };
        }
      }
    }
    return { el: null, matchedBy: null };
  }

  // Gom nguồn text quét quota (11.2 C/D): model-response CUỐI + disclaimers cùng conversation-container
  // + [role="alert"] / mat-snack-bar-container. TUYỆT ĐỐI không gồm user-query.
  function collectQuotaElements(rootNode) {
    const start = rootNode || (typeof document !== 'undefined' ? document : null);
    const lastResponseEl = getLastResponseEl(start);
    const disclaimers = [];
    const alerts = [];
    const seen = new Set();
    const push = function (list, el) { if (el && !seen.has(el)) { seen.add(el); list.push(el); } };
    if (lastResponseEl) {
      const scope = closestSafe(lastResponseEl, '.conversation-container') || lastResponseEl.parentElement || null;
      if (scope) for (const d of queryAllDeep('model-response-disclaimers', scope)) {
        if (!isInsideUserQuery(d)) push(disclaimers, d);
      }
      let sib = lastResponseEl.nextElementSibling;
      for (let guard = 0; sib && guard < 6; guard++) {
        if (tagOf(sib) === 'model-response-disclaimers') push(disclaimers, sib);
        sib = sib.nextElementSibling;
      }
    }
    if (start) for (const sel of ['[role="alert"]', 'mat-snack-bar-container']) {
      for (const a of queryAllDeep(sel, start)) if (!isInsideUserQuery(a)) push(alerts, a);
    }
    return { lastResponseEl: lastResponseEl, disclaimers: disclaimers, alerts: alerts };
  }

  function collectQuotaScanTexts(rootNode) {
    const parts = collectQuotaElements(rootNode);
    const texts = [];
    if (parts.lastResponseEl) texts.push(getElementText(parts.lastResponseEl));
    for (const d of parts.disclaimers) texts.push(getElementText(d));
    for (const a of parts.alerts) texts.push(getElementText(a));
    return texts.filter(function (t) { return typeof t === 'string' && t.length > 0; });
  }

  function findQuotaAlertContainer(rootNode) {
    const parts = collectQuotaElements(rootNode);
    const candidates = [];
    for (const d of parts.disclaimers) candidates.push({ el: d, matchedBy: 'model-response-disclaimers' });
    for (const a of parts.alerts) {
      candidates.push({ el: a, matchedBy: tagOf(a) === 'mat-snack-bar-container' ? 'mat-snack-bar-container' : '[role="alert"]' });
    }
    for (const c of candidates) if (isVisible(c.el)) return c;
    return candidates.length ? candidates[0] : { el: null, matchedBy: null };
  }

  // findLogicalElement(key, root = document) -> { el, matchedBy, key }
  function findLogicalElement(key, root) {
    const rootNode = root || (typeof document !== 'undefined' ? document : null);
    const result = function (el, matchedBy) { return { el: el || null, matchedBy: el ? matchedBy : null, key: key }; };
    if (!rootNode) return result(null, null);
    let r;
    switch (key) {
      case 'inputBox':
        r = firstMatch(GEMINI_SELECTORS.inputBox, rootNode, function (el) { return !isQlClipboard(el); });
        return result(r.el, r.matchedBy);
      case 'composerActionArea':
        r = firstMatch(GEMINI_SELECTORS.composerActionArea, rootNode, isOutsideSidenav);
        return result(r.el, r.matchedBy);
      case 'sendButton':
        r = firstMatch(GEMINI_SELECTORS.sendButton, rootNode, function (el) { return isOutsideSidenav(el) && !isStopButton(el); });
        if (!r.el) r = sendFallback(rootNode);
        return result(r.el, r.matchedBy);
      case 'newChatButton':
        r = firstMatch(GEMINI_SELECTORS.newChatButton, rootNode, isNotInHistory);
        if (!r.el) r = newChatFallback(rootNode);
        return result(r.el, r.matchedBy);
      case 'chatContainer':
        r = firstMatch(GEMINI_SELECTORS.chatContainer, rootNode, isOutsideSidenav);
        if (!r.el) r = chatContainerFallback(rootNode);
        return result(r.el, r.matchedBy);
      case 'responseTurn': {
        const turns = queryAllDeep(TURN_SEL, rootNode); // trả về <model-response> CUỐI CÙNG
        for (let i = turns.length - 1; i >= 0; i--) if (isVisible(turns[i])) return result(turns[i], TURN_SEL);
        return result(null, null);
      }
      case 'responseComplete': {
        const last = getLastResponseEl(rootNode);
        if (!last) return result(null, null);
        r = firstMatch(GEMINI_SELECTORS.responseComplete, last, function (el) { return !isInsideUserQuery(el); });
        return result(r.el, r.matchedBy);
      }
      case 'resultImage': {
        const last = getLastResponseEl(rootNode);
        if (!last) return result(null, null);
        r = firstMatch(GEMINI_SELECTORS.resultImage, last, function (el) { return !isExcludedResultImage(el); });
        return result(r.el, r.matchedBy);
      }
      case 'downloadButton': {
        const last = getLastResponseEl(rootNode);
        if (!last) return result(null, null);
        r = firstMatch(GEMINI_SELECTORS.downloadButton, last, function (el) { return !isInsideUserQuery(el); });
        if (!r.el) r = downloadButtonFallback(last);
        return result(r.el, r.matchedBy);
      }
      case 'imageOverflowMenuButton': {
        const last = getLastResponseEl(rootNode);
        if (!last) return result(null, null);
        r = firstMatch(GEMINI_SELECTORS.imageOverflowMenuButton, last, function (el) { return !isInsideUserQuery(el); });
        if (!r.el) r = overflowMenuFallback(last);
        return result(r.el, r.matchedBy);
      }
      case 'cdkMenuDownloadItem':
        r = findCdkMenuDownloadItem(rootNode);
        return result(r.el, r.matchedBy);
      case 'quotaAlertContainer':
        r = findQuotaAlertContainer(rootNode);
        return result(r.el, r.matchedBy);
      default:
        return result(null, null);
    }
  }

  // isSendReady(btn): connected + width > 0 + không disabled/aria-disabled="true" + không phải nút Stop.
  function isSendReady(btn) {
    if (!btn || !btn.isConnected) return false;
    let width = 0;
    if (typeof btn.getBoundingClientRect === 'function') {
      let rect = null;
      try { rect = btn.getBoundingClientRect(); } catch (e) { rect = null; }
      width = rect ? rect.width : 0;
    }
    if (!(width > 0)) return false;
    if (btn.disabled) return false;
    if (typeof btn.getAttribute === 'function' && btn.getAttribute('aria-disabled') === 'true') return false;
    return !isStopButton(btn);
  }

  function hasInputText(inputEl) {
    if (!inputEl) return false;
    const text = (typeof inputEl.innerText === 'string' && inputEl.innerText)
      || (typeof inputEl.textContent === 'string' && inputEl.textContent) || '';
    return text.trim().length > 0;
  }

  // runHealthCheck(): bắt buộc inputBox, newChatButton, chatContainer; inputBox có chữ -> sendButton,
  // inputBox rỗng -> composerActionArea. Trả { ok, missingKeys, details }; thiếu thì log rõ tên khóa logic.
  function runHealthCheck() {
    const details = {};
    const missingKeys = [];
    const check = function (key, extra) {
      const res = findLogicalElement(key, document);
      const found = !!res.el;
      details[key] = Object.assign({ found: found, matchedBy: res.matchedBy || null }, extra || {});
      if (!found) missingKeys.push(key);
      return res;
    };
    const inputRes = check('inputBox');
    const hasText = hasInputText(inputRes.el);
    details.inputBox.hasText = hasText;
    check('newChatButton');
    check('chatContainer');
    if (hasText) {
      const sendRes = check('sendButton', { ready: false });
      if (sendRes.el) details.sendButton.ready = isSendReady(sendRes.el);
    } else {
      check('composerActionArea');
    }
    for (const key of missingKeys) {
      console.error('[ERROR] [E_SELECTOR_MISSING] Không tìm thấy phần tử logic: "' + key + '"');
    }
    return { ok: missingKeys.length === 0, missingKeys: missingKeys, details: details };
  }

  root.GeminiSelectors = {
    GEMINI_SELECTORS: GEMINI_SELECTORS,
    SELECTOR_FALLBACK_REGEX: SELECTOR_FALLBACK_REGEX,
    queryAllDeep: queryAllDeep,
    findLogicalElement: findLogicalElement,
    isSendReady: isSendReady,
    isStopButton: isStopButton,
    runHealthCheck: runHealthCheck,
    getLastResponseEl: getLastResponseEl,
    collectQuotaElements: collectQuotaElements,
    collectQuotaScanTexts: collectQuotaScanTexts
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
