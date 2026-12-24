// extension/utils.js — Classic Script dùng chung cho content/popup/background và unit test Node.
// globalThis.GeminiUtils gồm 6 thành phần (Mục 11.1 FULL-SPEC v1.2):
// QUOTA_PATTERNS, RATE_LIMIT_PATTERNS, parsePrompts, sanitizeFilename, transitionPromptState, detectResponseErrorType.
(function (root) {
  'use strict';
  const QUOTA_PATTERNS = [
    /I can create more images as soon as your limit resets/i,
    /Check your usage in Settings/i,
    /limit resets.*image/i,
    /Tôi có thể tạo thêm ảnh ngay khi giới hạn.*đặt lại/i,
    /Kiểm tra mức sử dụng.*Cài đặt/i,
    /đạt giới hạn.*(ảnh|hình ảnh)/i
  ];
  const RATE_LIMIT_PATTERNS = [
    /too many requests/i,
    /quá nhiều yêu cầu/i,
    /rate limit/i,
    /try again later/i
  ];
  const BACKOFF_BASE_MS = 3000; // BR-05: 3000 * 2^(retryCount - 1)

  // Tách prompt theo blank line (dòng chỉ có space/tab); bỏ BOM, chuẩn hóa CRLF, trim, bỏ block rỗng.
  function parsePrompts(rawText) {
    if (typeof rawText !== 'string') return [];
    const out = [];
    for (const block of rawText.replace(/\uFEFF/g, '').replace(/\r\n?/g, '\n').split(/\r?\n[ \t]*\r?\n/)) {
      const trimmed = block.trim();
      if (trimmed) out.push(trimmed);
    }
    return out;
  }

  // BR-09: bỏ dấu (NFD + [\u0300-\u036f]), đ/Đ->d/D, ký tự ngoài [a-zA-Z0-9]->'-',
  // cắt '-' ở rìa, tối đa 40 ký tự rồi cắt '-' rìa phải, rỗng->'prompt'; tiền tố 3 chữ số + '.png'.
  function sanitizeFilename(prompt, index) {
    const n = index === null || index === undefined || index === '' ? 1 : Number(index);
    const seq = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 1;
    const raw = prompt === null || prompt === undefined ? '' : String(prompt);
    const clean = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd').replace(/Đ/g, 'D')
      .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      .slice(0, 40).replace(/-+$/, '');
    return String(seq).padStart(3, '0') + '-' + (clean || 'prompt') + '.png';
  }

  // Hàm THUẦN, không mutate item/payload/settings. Trả { item, backoffMs, isFinal }:
  //   item = bản sao queue item mới; backoffMs = chờ trước lần thử kế (0 nếu không phải lỗi còn retry);
  //   isFinal = status là 'error_final' hoặc 'done'.
  // Quy ước (chủ dự án chốt): maxRetries=3 = 1 lần đầu + 3 retry: lỗi thứ 1/2/3 -> 'error',
  // retryCount 1/2/3, backoffMs 3000/6000/12000; lỗi thứ 4 -> 'error_final' (backoffMs 0).
  // QUOTA_EXCEEDED/USER_STOP -> 'pending', retryCount giữ nguyên (BR-06/BR-07).
  // Mục 0.7: E_NO_IMAGE_RETURNED retry tối đa 1 lần (và không vượt maxRetries) rồi 'error_final';
  // E_DOWNLOAD_FAIL -> 'error_final' ngay (không gửi lại prompt; việc tải lại chính ảnh do content.js lo).
  // START cấp attemptKey=`${id}:r${retryCount}`, reset phase='IDLE', submittedAt=null.
  // ERROR/QUOTA_EXCEEDED/USER_STOP kết thúc lượt: attemptKey=null, phase='IDLE', submittedAt=null.
  function transitionPromptState(item, eventType, payload, settings) {
    const src = item && typeof item === 'object' ? item : {};
    const p = payload && typeof payload === 'object' ? payload : {};
    const next = Object.assign({}, src);
    next.downloadedFilenames = Array.isArray(src.downloadedFilenames) ? src.downloadedFilenames.slice() : [];
    const cur = Number.isFinite(Number(next.retryCount)) ? Math.max(0, Math.trunc(Number(next.retryCount))) : 0;
    next.retryCount = cur;
    let backoffMs = 0;
    const endAttempt = function () { next.phase = 'IDLE'; next.submittedAt = null; next.attemptKey = null; };
    const errMsg = typeof p.errorMessage === 'string' ? p.errorMessage : (typeof p.message === 'string' ? p.message : null);

    if (eventType === 'START') {
      endAttempt();
      next.status = 'running';
      next.attemptKey = String(next.id) + ':r' + String(next.retryCount);
      next.errorCode = null;
      next.errorMessage = null;
    } else if (eventType === 'SUCCESS') {
      const name = typeof p.finalFilename === 'string' && p.finalFilename ? p.finalFilename
        : (typeof p.filename === 'string' && p.filename ? p.filename : null);
      next.status = 'done';
      next.phase = 'DOWNLOADED';
      next.errorCode = null;
      next.errorMessage = null;
      if (name) {
        next.filename = name;
        if (next.downloadedFilenames.indexOf(name) === -1) next.downloadedFilenames.push(name);
      }
      const key = next.attemptKey || (typeof p.attemptKey === 'string' && p.attemptKey ? p.attemptKey : null);
      if (key) next.downloadedForAttempt = key;
    } else if (eventType === 'ERROR' && (p.errorCode === 'E_QUOTA_EXCEEDED' || p.errorCode === 'E_USER_STOPPED')) {
      // Định tuyến theo mã đặc biệt để không bao giờ tăng retryCount nhầm.
      return transitionPromptState(item, p.errorCode === 'E_QUOTA_EXCEEDED' ? 'QUOTA_EXCEEDED' : 'USER_STOP', p, settings);
    } else if (eventType === 'ERROR') {
      const rawMax = settings && typeof settings === 'object' ? Number(settings.maxRetries) : NaN;
      const maxRetries = Number.isFinite(rawMax) ? Math.min(10, Math.max(0, Math.trunc(rawMax))) : 3;
      const code = typeof p.errorCode === 'string' ? p.errorCode : null;
      // Mục 0.7: E_NO_IMAGE_RETURNED chỉ được retry 1 lần; E_DOWNLOAD_FAIL không retry (error_final ngay).
      let effectiveMax = maxRetries;
      if (code === 'E_NO_IMAGE_RETURNED') effectiveMax = Math.min(maxRetries, 1);
      else if (code === 'E_DOWNLOAD_FAIL') effectiveMax = 0;
      next.retryCount = cur + 1;
      next.errorCode = code;
      next.errorMessage = errMsg;
      endAttempt();
      if (next.retryCount <= effectiveMax) {
        next.status = 'error';
        backoffMs = BACKOFF_BASE_MS * Math.pow(2, next.retryCount - 1);
      } else {
        next.status = 'error_final';
      }
    } else if (eventType === 'QUOTA_EXCEEDED' || eventType === 'USER_STOP') {
      next.status = 'pending';
      next.errorCode = eventType === 'QUOTA_EXCEEDED' ? 'E_QUOTA_EXCEEDED' : 'E_USER_STOPPED';
      next.errorMessage = errMsg;
      endAttempt(); // retryCount giữ nguyên (BR-07)
    }
    return { item: next, backoffMs: backoffMs, isFinal: next.status === 'error_final' || next.status === 'done' };
  }

  function patternMatches(pattern, text) {
    if (pattern && typeof pattern.test === 'function') {
      pattern.lastIndex = 0;
      const hit = pattern.test(text);
      pattern.lastIndex = 0; // cờ /g không làm lệch kết quả lần sau
      return hit;
    }
    return typeof pattern === 'string' && !!pattern && text.toLowerCase().indexOf(pattern.toLowerCase()) !== -1;
  }

  // Trả 'E_QUOTA_EXCEEDED' | 'E_RATE_LIMITED' | null (quota ưu tiên trước rate limit).
  function detectResponseErrorType(text, quotaPatterns = QUOTA_PATTERNS, rateLimitPatterns = RATE_LIMIT_PATTERNS) {
    if (typeof text !== 'string' || !text) return null;
    const quotas = Array.isArray(quotaPatterns) ? quotaPatterns : QUOTA_PATTERNS;
    const rates = Array.isArray(rateLimitPatterns) ? rateLimitPatterns : RATE_LIMIT_PATTERNS;
    for (const pattern of quotas) {
      if (patternMatches(pattern, text)) return 'E_QUOTA_EXCEEDED';
    }
    for (const pattern of rates) {
      if (patternMatches(pattern, text)) return 'E_RATE_LIMITED';
    }
    return null;
  }

  const GeminiUtils = {
    QUOTA_PATTERNS,
    RATE_LIMIT_PATTERNS,
    parsePrompts,
    sanitizeFilename,
    transitionPromptState,
    detectResponseErrorType
  };
  root.GeminiUtils = GeminiUtils;
  if (typeof module !== 'undefined' && module.exports) module.exports = GeminiUtils;
})(typeof globalThis !== 'undefined' ? globalThis : this);
