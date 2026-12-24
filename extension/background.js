importScripts('utils.js');

// background.js - MV3 Service Worker (Classic Script) - Muc 11.4 FULL-SPEC v1.2.
// Trach nhiem: GET_TAB_ID, UPDATE_BADGE, DOWNLOAD_IMAGE (validate URL, dedup 11.4A, ten -1/-2 BR-10,
// cho complete/interrupted), PREPARE_BLOB_DOWNLOAD / EXPECT_NATIVE_DOWNLOAD (Dual-Store Ticket RAM +
// pendingTickets TTL 20s), tabs.onRemoved (BR-14). Khong don runtime khi trinh duyet khoi dong.
// Ticket khop -> consumed=true + downloadId=item.id o CA RAM lan storage; chi xoa ca hai khi onChanged
// complete/interrupted; consumed khong bao gio khop lai, khong bi don theo expiresAt khi dang tai.
// renameFile === false -> ten co so 001.png, 002.png... theo index.
// Storage key dung: queue, runtime, pendingTickets. Error code dung: E_DOWNLOAD_FAIL, E_NO_GEMINI_TAB.
(function () {
  'use strict';
  const TTL = 20000, OWN_STALE = 120000, OWN_TTL = 600000, TERM_TTL = 300000, MAXU = 100000;
  const U = globalThis.GeminiUtils || null;
  let ram = [];                    // ban sao RAM cua pendingTickets
  let own = [];                    // luot tai do extension tu goi (giu cho ten + suggest dung ten)
  const waiters = new Map();       // downloadId -> resolve({ state, error })
  const terminals = new Map();     // downloadId -> { state, error, ts } (onChanged co the ban truoc khi download() resolve)
  let nameChain = Promise.resolve(), tChain = Promise.resolve();
  const noop = () => {};

  function errText(err) {
    if (err == null) return '';
    if (typeof err === 'string') return err;
    if (err && typeof err.message === 'string' && err.message) return err.message;
    try { return String(err); } catch (e) { return 'Unknown error'; }
  }
  function pad3(i) { const n = Number(i); return String(Number.isFinite(n) && n > 0 ? Math.trunc(n) : 1).padStart(3, '0'); }

  // ---------- Chuan hoa saveFolder / ten file / URL ----------
  // saveFolder an toan: bo '..', duong dan tuyet doi, ky tu cam; rong -> gemini-auto
  function safeFolder(raw) {
    const DEF = 'gemini-auto';
    if (typeof raw !== 'string') return DEF;
    const v = raw.trim().replace(/\\/g, '/');
    if (!v || /^[a-zA-Z]:/.test(v) || v[0] === '/') return DEF;
    const segs = [];
    for (const p of v.split('/')) {
      const s = p.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/[. ]+$/g, '');
      if (s && s !== '.' && s !== '..') segs.push(s);
    }
    return segs.join('/').slice(0, 120).replace(/[. ]+$/g, '') || DEF;
  }
  function safeBase(raw, index) {
    const fb = pad3(index) + '.png';
    if (typeof raw !== 'string') return fb;
    const n = (raw.split(/[\\/]/).pop() || '').replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/[. ]+$/g, '').slice(0, 180).replace(/[. ]+$/g, '');
    return !n || n === '.' || n === '..' ? fb : n;
  }
  const baseName = (raw, index, renameFile) => renameFile === false ? pad3(index) + '.png' // 001.png, 002.png... theo index
    : typeof raw === 'string' && raw.trim() ? safeBase(raw, index)
    : U && typeof U.sanitizeFilename === 'function' ? U.sanitizeFilename('', index) : pad3(index) + '-prompt.png';
  function okImageUrl(url) {
    if (typeof url !== 'string' || !url) return false;
    if (url.indexOf('data:image/') === 0) return true;
    let p; try { p = new URL(url); } catch (e) { return false; }
    const h = String(p.hostname || '').toLowerCase(); // so hostname bang URL, khong dung includes
    return p.protocol === 'https:' && (h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com'));
  }
  const segsOf = (p) => String(p).replace(/\\/g, '/').split('/');
  const baseOf = (p) => { const a = segsOf(p); return a[a.length - 1] || ''; };
  function dirEnds(dir, segs) {
    if (!segs.length || dir.length < segs.length) return false;
    const off = dir.length - segs.length;
    for (let i = 0; i < segs.length; i++) if (String(dir[off + i]).toLowerCase() !== segs[i]) return false;
    return true;
  }
  const normRel = (raw) => typeof raw === 'string' ? raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/').trim() : '';
  function dlRel(raw) {
    if (typeof raw !== 'string') return '';
    let p = normRel(raw);
    if (/^[a-zA-Z]:\//.test(p) || p[0] === '/') { const m = p.match(/\/downloads\/(.+)$/i); p = m ? m[1] : (p.split('/').pop() || ''); }
    const out = [];
    for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); }
    return out.join('/');
  }

  // ---------- Promise chain tuan tu hoa (mot loi khong lam ket chain) ----------
  function nameLock(task) { const r = nameChain.then(task, task); nameChain = r.then(noop, noop); return r; }
  function tLock(task) { const r = tChain.then(task, task); tChain = r.then(noop, noop); return r; }

  // ---------- Dual-Store Ticket: RAM (ram) + storage (pendingTickets) ----------
  const readT = () => chrome.storage.local.get('pendingTickets').then((d) => d && Array.isArray(d.pendingTickets) ? d.pendingTickets : []);
  const writeT = (list) => chrome.storage.local.set({ pendingTickets: list });
  const cloneT = (t) => Object.assign({}, t);
  // Gop storage + RAM theo token; RAM la trang thai moi nhat cua consumed/downloadId.
  function mergeT(stored, ramList) {
    const m = new Map(), order = [];
    for (const list of [stored, ramList]) for (const t of Array.isArray(list) ? list : []) {
      if (!t || typeof t !== 'object' || typeof t.token !== 'string' || !t.token) continue;
      const e = m.get(t.token);
      if (!e) { m.set(t.token, cloneT(t)); order.push(t.token); continue; }
      if (t.consumed === true && e.consumed !== true) e.consumed = true;
      if (t.downloadId != null && e.downloadId == null) e.downloadId = t.downloadId;
    }
    return order.map((k) => m.get(k));
  }
  // CHI don ticket chua consumed qua han; ticket consumed (dang tai) giu toi khi complete/interrupted.
  const pruneT = (list, now) => list.filter((t) => t && (t.consumed === true || (typeof t.expiresAt === 'number' && now <= t.expiresAt)));
  const reserving = (t, now) => !!t && (t.consumed === true || (typeof t.expiresAt === 'number' && now <= t.expiresAt));
  const tPath = (t) => normRel(String(t.saveFolder || 'gemini-auto') + '/' + String(t.targetFilename || ''));
  function upsertRam(t) {
    const c = cloneT(t); let hit = false;
    ram = ram.map((x) => x && x.token === c.token ? (hit = true, c) : x);
    if (!hit) ram.push(c);
  }
  // Tao ticket: doc-sua-ghi storage tuan tu; ghi xong storage moi cap nhat RAM (va moi phan hoi).
  function addTicket(ticket) {
    return tLock(async () => {
      const now = Date.now();
      let list = mergeT(await readT(), ram);
      if (list.some((t) => t.token === ticket.token && t.consumed === true)) throw new Error('Token dang duoc dung boi mot luot tai khac');
      list = pruneT(list.filter((t) => t.token !== ticket.token), now);
      list.push(cloneT(ticket));
      await writeT(list);
      ram = list.map(cloneT);
      return ticket;
    });
  }
  function persistConsumed(token, downloadId) {
    return tLock(async () => {
      const now = Date.now(), stored = await readT(), list = mergeT(stored, ram);
      let seen = false;
      for (const t of list) if (t.token === token) { seen = true; t.consumed = true; t.downloadId = downloadId; }
      if (!seen) { const r = ram.find((t) => t.token === token); if (r) { const c = cloneT(r); c.consumed = true; c.downloadId = downloadId; list.push(c); } }
      const pruned = pruneT(list, now);
      if (JSON.stringify(pruned) !== JSON.stringify(stored)) await writeT(pruned);
      ram = pruned.map(cloneT);
      return pruned;
    });
  }
  // complete/interrupted: xoa ticket theo downloadId khoi CA RAM lan storage, don ticket het han, gui DOWNLOAD_RESULT.
  function finalizeTicket(id, state, errorName) {
    return tLock(async () => {
      const now = Date.now(), stored = await readT();
      let finished = null; const kept = [];
      for (const t of mergeT(stored, ram)) { if (t.downloadId === id) { if (!finished) finished = t; } else kept.push(t); }
      const pruned = pruneT(kept, now);
      let ok = true;
      if (JSON.stringify(pruned) !== JSON.stringify(stored)) { try { await writeT(pruned); } catch (e) { ok = false; } }
      // storage loi: van bo ticket khoi RAM de khong giu ten sai
      ram = ok ? pruned.map(cloneT) : ram.filter((t) => t.downloadId !== id);
      return finished;
    }).then((f) => f ? deliverResult(f, id, state, errorName) : undefined);
  }
  async function deliverResult(t, id, state, errorName) {
    const ok = state === 'complete';
    const finalFilename = ok ? await finalNameOf(t.targetFilename, id) : null;
    // Chi BLOB_ANCHOR va NATIVE_BUTTON co ticket -> deu gui DOWNLOAD_RESULT ve ownerTabId.
    sendTab(t.ownerTabId, {
      type: 'DOWNLOAD_RESULT', ok, finalFilename, deduplicated: false,
      errorCode: ok ? null : 'E_DOWNLOAD_FAIL', error: ok ? null : 'Download ' + state + (errorName ? ': ' + errorName : ''),
      promptId: t.promptId ?? null, attemptKey: t.attemptKey ?? null, token: t.token ?? null, mode: t.mode ?? null, downloadId: id
    });
  }

  // ---------- So khop ticket (hostname chinh xac) ----------
  const okHost = (h) => { h = String(h || '').toLowerCase(); return !!h && (h === 'gemini.google.com' || h === 'googleusercontent.com' || h.endsWith('.googleusercontent.com')); };
  // WHATWG URL tra hostname '' cho blob: -> boc 'blob:' roi parse URL ben trong (blob:https://host/uuid).
  function parseUrl(v) {
    if (typeof v !== 'string' || !v) return null;
    try { const p = new URL(v); return p.protocol === 'blob:' ? new URL(p.pathname) : p; } catch (e) { return null; }
  }
  const gemHost = (v) => { const p = parseUrl(v); return !!p && p.protocol === 'https:' && okHost(p.hostname); };
  const gemBlob = (v) => { if (typeof v !== 'string' || v.indexOf('blob:') !== 0) return false; const p = parseUrl(v); return !!p && p.protocol === 'https:' && String(p.hostname || '').toLowerCase() === 'gemini.google.com'; };
  function tMatches(t, item) {
    const url = typeof item.url === 'string' ? item.url : '';
    if (t.mode === 'BLOB_ANCHOR') {
      const tok = typeof t.token === 'string' ? t.token : '', fn = typeof item.filename === 'string' ? item.filename : '';
      if (!tok || !gemBlob(url)) return false;
      return (!!url && url.includes(tok)) || (!!fn && fn.includes(tok));
    }
    if (t.mode === 'NATIVE_BUTTON') return gemHost(url) || gemHost(item.finalUrl) || gemHost(item.referrer);
    return false;
  }
  // consumed khong bao gio khop lai; het han (now > expiresAt) bo qua; nhieu ticket -> moi nhat.
  function findTicket(list, item, now) {
    if (!item || !Array.isArray(list)) return null;
    let best = null;
    for (const t of list) {
      if (!t || typeof t !== 'object' || t.consumed === true || typeof t.expiresAt !== 'number' || now > t.expiresAt) continue;
      if (tMatches(t, item) && (!best || (Number(t.createdAt) || 0) >= (Number(best.createdAt) || 0))) best = t;
    }
    return best;
  }

  // ---------- Giu cho cho download do CHINH extension goi (chrome.downloads.download) ----------
  const pruneOwn = (now) => { own = own.filter((o) => now - o.createdAt <= (o.downloadId == null ? OWN_STALE : OWN_TTL)); };
  function removeOwn(e) { const i = own.indexOf(e); if (i !== -1) own.splice(i, 1); }
  function ownByFile(e, item) {
    const rel = normRel(e.saveFolder + '/' + e.filename).toLowerCase();
    const f = typeof item.filename === 'string' ? normRel(item.filename).toLowerCase() : '';
    return !!f && (f === rel || f.endsWith('/' + rel));
  }
  function ownByUrl(e, item) {
    const u = typeof item.url === 'string' ? item.url : '';
    return !!u && ((!!e.url && u === e.url) || (!!e.urlPrefix && u.indexOf(e.urlPrefix) === 0));
  }
  // byExtensionId === chrome.runtime.id: KHONG bao gio khop ticket NATIVE_BUTTON; suggest dung saveFolder/ten da cap.
  function ownDetermining(item, reply) {
    pruneOwn(Date.now());
    const id = typeof item.id === 'number' ? item.id : null;
    // Bo entry da gan downloadId khac (tranh nham giua 2 luot tai dong thoi cung URL).
    const usable = own.filter((c) => c.downloadId == null || (id != null && c.downloadId === id));
    const e = (id != null && usable.find((c) => c.downloadId === id)) || usable.find((c) => ownByFile(c, item))
      || usable.find((c) => ownByUrl(c, item)) || (usable.length === 1 ? usable[0] : null);
    if (e) {
      if (e.downloadId == null && id != null) e.downloadId = id;
      reply({ filename: normRel(e.saveFolder + '/' + e.filename), conflictAction: 'uniquify' });
      return;
    }
    // RAM rong (SW vua tinh): van suggest duong dan tuong doi da cap tu item.filename neu co.
    const rel = dlRel(item.filename);
    if (rel) reply({ filename: rel, conflictAction: 'uniquify' }); else reply(); // no-arg -> Chrome dung filename trong options
  }

  // ---------- resolveUniqueFilename(saveFolder, baseName) - BR-10 (-1, -2, ...) ----------
  const addUsed = (set, raw) => { if (typeof raw === 'string' && raw) { const b = baseOf(raw); if (b) set.add(b.toLowerCase()); } };
  async function collectUsed(folder) {
    const used = new Set();
    // (1) queue[].downloadedFilenames + queue[].filename
    const qd = await chrome.storage.local.get('queue');
    for (const q of Array.isArray(qd && qd.queue) ? qd.queue : []) {
      if (!q) continue;
      if (Array.isArray(q.downloadedFilenames)) for (const n of q.downloadedFilenames) addUsed(used, n);
      if (typeof q.filename === 'string') addUsed(used, q.filename);
    }
    // (2) ticket con han / dang tai (RAM + storage)
    const now = Date.now();
    let stored = [];
    try { const td = await chrome.storage.local.get('pendingTickets'); stored = td && Array.isArray(td.pendingTickets) ? td.pendingTickets : []; } catch (e) { /* bo qua */ }
    for (const t of ram.concat(stored)) if (reserving(t, now)) addUsed(used, t.targetFilename);
    // (3) luot tai extension dang giu cho (chua kip xuat hien trong downloads.search)
    pruneOwn(now);
    for (const o of own) addUsed(used, o.filename);
    // (4) chrome.downloads.search trong DUNG saveFolder (Windows \, khong phan biet hoa thuong)
    const items = await chrome.downloads.search({ limit: 0 }); // 0 = tat ca; mac dinh Chrome chi tra 1000
    const segs = String(folder).split('/').filter(Boolean).map((s) => s.toLowerCase());
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it.filename !== 'string' || !it.filename) continue;
      if (it.state === 'interrupted') continue; // interrupted KHONG chiem ten
      if (it.state !== 'in_progress' && it.exists === false) continue; // file khong con tren dia
      const a = segsOf(it.filename), b = a.pop() || '';
      if (dirEnds(a.filter(Boolean), segs)) addUsed(used, b);
    }
    return used;
  }
  function pickName(base, used) {
    if (!used.has(base.toLowerCase())) return base;
    const dot = base.lastIndexOf('.'), stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : '';
    for (let n = 1; n <= MAXU; n++) { const c = stem + '-' + n + ext; if (!used.has(c.toLowerCase())) return c; }
    throw new Error('Khong the cap ten file duy nhat');
  }
  // Phai goi BEN TRONG nameLock cung buoc giu cho (own / ticket).
  const resolveName = async (folder, base) => pickName(safeBase(base, 1), await collectUsed(safeFolder(folder)));

  // ---------- Dedup 11.4A (doc queue tu storage, khong dua RAM) ----------
  async function dedupInfo(promptId, attemptKey) {
    const none = { deduplicated: false, finalFilename: null };
    if (!promptId) return none;
    const d = await chrome.storage.local.get('queue');
    const it = (Array.isArray(d && d.queue) ? d.queue : []).find((q) => q && q.id === promptId);
    if (!it) return none;
    const files = Array.isArray(it.downloadedFilenames) ? it.downloadedFilenames.filter((n) => typeof n === 'string' && n) : [];
    if (!(attemptKey != null && it.downloadedForAttempt === attemptKey) && !files.length) return none;
    return { deduplicated: true, finalFilename: files.length ? files[files.length - 1] : (typeof it.filename === 'string' && it.filename ? it.filename : null) };
  }

  // ---------- Cho ket qua download ----------
  function notifyTerminal(id, state, error) {
    const w = waiters.get(id);
    if (w) { waiters.delete(id); w({ state, error: error || null }); return; }
    terminals.set(id, { state, error: error || null, ts: Date.now() });
    if (terminals.size > 200) {
      const now = Date.now();
      for (const [k, v] of Array.from(terminals.entries())) if (now - v.ts > TERM_TTL) terminals.delete(k);
      while (terminals.size > 200) terminals.delete(terminals.keys().next().value);
    }
  }
  function waitTerminal(id) {
    const c = terminals.get(id);
    if (c) { terminals.delete(id); return Promise.resolve({ state: c.state, error: c.error }); }
    return new Promise((res) => waiters.set(id, res));
  }
  async function finalNameOf(fallback, id) {
    try {
      const f = (await chrome.downloads.search({ id }))?.[0];
      if (f && typeof f.filename === 'string') { const b = baseOf(f.filename); if (b) return b; }
    } catch (e) { /* dung fallback */ }
    return fallback;
  }
  function sendTab(tabId, payload) {
    if (typeof tabId !== 'number') return;
    // tab da dong / khong con content script -> nuot loi (promise rejection lan throw dong bo)
    try { const p = chrome.tabs.sendMessage(tabId, payload); if (p && typeof p.catch === 'function') p.catch(noop); } catch (e) { /* bo qua */ }
  }

  // ---------- Handlers ----------
  const dlFail = (error) => ({ type: 'DOWNLOAD_RESULT', ok: false, finalFilename: null, deduplicated: false, errorCode: 'E_DOWNLOAD_FAIL', error: errText(error) });
  const strOrNull = (v) => typeof v === 'string' && v ? v : null;

  async function onDownloadImage(msg) {
    const url = msg && typeof msg.url === 'string' ? msg.url : '';
    if (!okImageUrl(url)) return dlFail('URL không hợp lệ: chỉ chấp nhận https://*.googleusercontent.com hoặc data:image/');
    const folder = safeFolder(msg.saveFolder), base = baseName(msg.baseFilename, msg.index, msg.renameFile);
    const promptId = strOrNull(msg.promptId), attemptKey = strOrNull(msg.attemptKey);
    let resv = null;
    try {
      // Cap ten + giu cho trong cung vung tuan tu.
      const alloc = await nameLock(async () => {
        const dd = await dedupInfo(promptId, attemptKey);
        if (dd.deduplicated) return { dd: dd.finalFilename };
        const targetFilename = await resolveName(folder, base);
        resv = {
          saveFolder: folder, filename: targetFilename,
          url: url.length <= 2048 ? url : '', urlPrefix: url.length > 2048 ? url.slice(0, 96) : '',
          downloadId: null, createdAt: Date.now()
        };
        own.push(resv);
        return { targetFilename };
      });
      if ('dd' in alloc) return { type: 'DOWNLOAD_RESULT', ok: true, finalFilename: alloc.dd, deduplicated: true, errorCode: null, error: null };
      const targetFilename = alloc.targetFilename;
      let id;
      try { id = await chrome.downloads.download({ url, filename: folder + '/' + targetFilename, conflictAction: 'uniquify', saveAs: false }); }
      catch (e) { removeOwn(resv); return dlFail(e); }
      if (typeof id !== 'number') { removeOwn(resv); return dlFail('chrome.downloads.download khong tra ve downloadId hop le'); }
      resv.downloadId = id;
      const term = await waitTerminal(id);
      removeOwn(resv);
      if (term.state !== 'complete') return dlFail('Download interrupted' + (term.error ? ': ' + term.error : ''));
      return { type: 'DOWNLOAD_RESULT', ok: true, finalFilename: await finalNameOf(targetFilename, id), deduplicated: false, errorCode: null, error: null };
    } catch (e) {
      if (resv) removeOwn(resv);
      return dlFail(e);
    }
  }

  function newToken(promptId, attemptKey, now) {
    return ('gai_' + (promptId || 'p') + '_' + (attemptKey || 'r' + now) + '_' + now).replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  async function ownerTab(sender) {
    if (sender && sender.tab && typeof sender.tab.id === 'number') return sender.tab.id;
    try { const rt = (await chrome.storage.local.get('runtime')).runtime; if (rt && typeof rt.ownerTabId === 'number') return rt.ownerTabId; } catch (e) { /* bo qua */ }
    return null;
  }
  async function onPrepare(msg, mode, sender) {
    const folder = safeFolder(msg.saveFolder), base = baseName(msg.baseFilename, msg.index, msg.renameFile);
    const promptId = strOrNull(msg.promptId), attemptKey = strOrNull(msg.attemptKey);
    let token = typeof msg.token === 'string' && msg.token.trim() ? msg.token.trim() : null;
    try {
      const out = await nameLock(async () => {
        const dd = await dedupInfo(promptId, attemptKey);
        if (dd.deduplicated) return { dd: dd.finalFilename };
        const targetFilename = await resolveName(folder, base);
        if (!token) token = newToken(promptId, attemptKey, Date.now());
        const ownerTabId = await ownerTab(sender), now = Date.now();
        // Ghi xong RAM + pendingTickets roi moi phan hoi.
        await addTicket({ token, attemptKey, promptId, mode, targetFilename, saveFolder: folder, createdAt: now, expiresAt: now + TTL, consumed: false, downloadId: null, ownerTabId });
        return { targetFilename, token };
      });
      // 11.4A: da tai truoc do -> tra ngay dang DOWNLOAD_RESULT, khong tao ticket, khong tai lai.
      if ('dd' in out) return { type: 'DOWNLOAD_RESULT', ok: true, token, targetFilename: out.dd, finalFilename: out.dd, deduplicated: true, errorCode: null, error: null };
      return { ok: true, token: out.token, targetFilename: out.targetFilename, deduplicated: false };
    } catch (e) {
      return { ok: false, token, targetFilename: null, deduplicated: false, errorCode: 'E_DOWNLOAD_FAIL', error: errText(e) };
    }
  }

  async function onBadge(msg) {
    const text = msg && (typeof msg.text === 'string' || typeof msg.text === 'number') ? String(msg.text) : '';
    await chrome.action.setBadgeText({ text });
    if (msg && typeof msg.color === 'string' && msg.color && typeof chrome.action.setBadgeBackgroundColor === 'function') {
      try { await chrome.action.setBadgeBackgroundColor({ color: msg.color }); } catch (e) { /* mau khong hop le */ }
    }
    return { ok: true };
  }

  // BR-14: noi DUY NHAT background ghi queue/runtime - khi chinh ownerTabId bi dong luc dang chay.
  async function onTabRemoved(tabId) {
    let d;
    try { d = await chrome.storage.local.get(['runtime', 'queue']); } catch (e) { return; }
    const rt = d && d.runtime;
    if (!rt || rt.isRunning !== true || rt.ownerTabId !== tabId) return;
    const upd = { runtime: Object.assign({}, rt, { isRunning: false, ownerTabId: null, lastStopReason: 'E_NO_GEMINI_TAB' }) };
    const q = d && Array.isArray(d.queue) ? d.queue : null;
    if (q) {
      let changed = false;
      const next = q.map((it) => {
        if (!it || it.status !== 'running') return it; // cac prompt con lai giu nguyen (pending)
        changed = true;
        return Object.assign({}, it, { status: 'error', errorCode: 'E_NO_GEMINI_TAB', errorMessage: 'Tab Gemini đã bị đóng', phase: 'IDLE', submittedAt: null, attemptKey: null });
      });
      if (changed) upd.queue = next;
    }
    try { await chrome.storage.local.set(upd); } catch (e) { /* bo qua */ }
  }

  // ---------- Listener dang ky DONG BO o top-level ----------
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    const respond = (p) => { try { sendResponse(p); } catch (e) { /* kenh da dong */ } };
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
    switch (msg.type) {
      case 'GET_TAB_ID':
        respond({ tabId: sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null });
        return false;
      case 'UPDATE_BADGE':
        onBadge(msg).then(respond, (err) => respond({ ok: false, error: errText(err) }));
        return true;
      case 'DOWNLOAD_IMAGE':
        onDownloadImage(msg).then(respond, (err) => respond(dlFail(err)));
        return true;
      case 'PREPARE_BLOB_DOWNLOAD':
      case 'EXPECT_NATIVE_DOWNLOAD':
        onPrepare(msg, msg.type === 'PREPARE_BLOB_DOWNLOAD' ? 'BLOB_ANCHOR' : 'NATIVE_BUTTON', sender).then(respond, (err) => respond({
          ok: false, token: msg.token || null, targetFilename: null, deduplicated: false, errorCode: 'E_DOWNLOAD_FAIL', error: errText(err)
        }));
        return true;
      default:
        return false; // khong phai message cua background
    }
  });

  // onDeterminingFilename: TUYET DOI KHONG async.
  //  - Luot tai cua extension (byExtensionId === chrome.runtime.id): suggest dong bo, khong return true.
  //  - Fast path (RAM hit): suggest dong bo, KHONG return true.
  //  - Slow path (RAM miss): return true DONG BO; luon goi suggest dung mot lan ke ca khi storage loi.
  chrome.downloads.onDeterminingFilename.addListener(function (item, suggest) {
    let replied = false;
    const reply = (options) => {
      if (replied) return;
      replied = true;
      try { options === undefined ? suggest() : suggest(options); } catch (e) { /* suggest da dong */ }
    };
    if (!item || typeof item !== 'object') { reply(); return false; }
    let slow = false;
    try {
      if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) { ownDetermining(item, reply); return false; }
      const m = findTicket(ram, item, Date.now());
      if (m) { // fast path
        m.consumed = true; // danh dau dong bo truoc khi suggest -> khong bao gio khop lai
        m.downloadId = item.id;
        persistConsumed(m.token, item.id).catch(noop);
        reply({ filename: tPath(m), conflictAction: 'uniquify' });
        return false;
      }
      slow = true;
      chrome.storage.local.get('pendingTickets').then((data) => {
        const stored = data && Array.isArray(data.pendingTickets) ? data.pendingTickets : [];
        const now = Date.now();
        // RAM la trang thai moi nhat: ticket da co trong RAM (ke ca vua bi consume boi slow path khac) thi
        // ban trong storage la ban cu -> bo qua de khong consume 2 lan.
        const ramTokens = new Set(ram.map((t) => t && t.token));
        const mt = findTicket(ram, item, now) || findTicket(stored.filter((t) => t && !ramTokens.has(t.token)), item, now);
        if (!mt) { reply(); return undefined; } // no-arg: khong lam ket luot tai thuong cua user
        const ack = cloneT(mt); ack.consumed = true; ack.downloadId = item.id;
        upsertRam(ack);
        const done = () => reply({ filename: tPath(mt), conflictAction: 'uniquify' });
        return persistConsumed(mt.token, item.id).then(done, done);
      }).catch(() => reply()); // storage loi: van goi suggest() dung mot lan
      return true; // BAT BUOC return true dong bo o slow path
    } catch (err) { reply(); return slow; }
  });

  chrome.downloads.onChanged.addListener(function (delta) {
    const state = delta && delta.state && delta.state.current;
    if (!delta || typeof delta.id !== 'number' || (state !== 'complete' && state !== 'interrupted')) return;
    const errorName = delta.error && delta.error.current ? String(delta.error.current) : null;
    notifyTerminal(delta.id, state, errorName);
    finalizeTicket(delta.id, state, errorName).catch(noop);
  });

  chrome.tabs.onRemoved.addListener(function (tabId) { onTabRemoved(tabId).catch(noop); });
})();
