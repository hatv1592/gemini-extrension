# AGENT-BRIEF: Hướng dẫn Triển khai cho Coding Agent

> **Đọc bắt buộc:** Đọc toàn bộ [FULL-SPEC-v1.2.md](file:///var/www/gemini-extension/FULL-SPEC-v1.2.md) trước khi viết bất kỳ dòng code nào. Không được sáng tạo tính năng ngoài spec, không thêm dependency/build tool, và không thay đổi bất kỳ mục nào trong Frozen Contracts.

---

## 1. NGUYÊN TẮC TỐI CAO
1. **Nguồn sự thật duy nhất:** `FULL-SPEC-v1.2.md`. Nếu có điều gì chưa rõ, dừng lại hỏi chủ dự án thay vì tự đoán.
2. **Không sáng tạo ngoài phạm vi v0.1:** Không thêm chế độ nền, không thêm `chrome.alarms`, không thêm `offscreen`, không thêm video/image-to-image/CSV/Side Panel/preview ảnh/song song.
3. **Không dùng công cụ build hoặc thư viện ngoài:** Cấm tạo `package.json`, `package-lock.json`, `node_modules`, cấm chạy `npm install`, cấm Vite/Webpack/Rollup/esbuild/TypeScript/React/Vue/Tailwind/jQuery.
4. **Quy tắc cổng kiểm soát (Phase Gate):** Làm lần lượt từng Phase từ `P1` → `P6`. Cuối **mỗi Phase**, bắt buộc chạy **Self-Audit Script** (Mục 5) — và `node tests/run-unit-tests.mjs` từ `P2` trở đi — đạt **PASS 100%** trước khi chuyển sang Phase kế tiếp.

---

## 2. FROZEN CONTRACTS (COPY NGUYÊN TỪ SPEC — CẤM ĐỔI)

### 2.1. Cấu trúc Repo 2 tầng
```text
gemini-extension/
├── extension/              # Thư mục DUY NHẤT dùng để "Load unpacked" (< 100KB, đúng 9 mục)
│   ├── manifest.json
│   ├── utils.js
│   ├── selectors.js
│   ├── background.js
│   ├── content.js
│   ├── popup.html
│   ├── popup.css
│   ├── popup.js
│   └── icons/
│       ├── icon16.png
│       ├── icon48.png
│       └── icon128.png
├── tests/                  # Tách hẳn ngoài extension/, KHÔNG nạp vào manifest.json
│   ├── run-unit-tests.mjs
│   └── mock-gemini.html
├── FULL-SPEC-v1.2.md
└── AGENT-BRIEF.md
```

### 2.2. Tech Stack & Hợp đồng `extension/utils.js`
- **Vanilla JS ES2022 Classic Script**, HTML5, CSS3 thuần.
- **Cấm từ khóa ES Module (`export`, `import`)** trong mọi file `extension/*.js`.
- `extension/utils.js` phải gán lên `globalThis.GeminiUtils` và có dòng cuối tương thích Node:
  ```javascript
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = GeminiUtils;
  }
  ```
- Bắt buộc chứa đủ 6 thành phần: `QUOTA_PATTERNS`, `RATE_LIMIT_PATTERNS`, `parsePrompts`, `sanitizeFilename`, `transitionPromptState`, `detectResponseErrorType`.
- Thứ tự nạp bắt buộc:
  - `manifest.json` → `content_scripts[0].js`: `["utils.js", "selectors.js", "content.js"]`
  - `popup.html` → `<script src="utils.js"></script>` trước `<script src="popup.js"></script>`
  - `background.js` → `importScripts('utils.js');` ở dòng đầu tiên

### 2.3. `extension/manifest.json` Permissions
- `manifest_version`: `3`
- `permissions`: `["storage", "downloads"]`
- `host_permissions`: `["https://gemini.google.com/*"]`
- Cấm tuyệt đối: `debugger`, `alarms`, `offscreen`, `web_accessible_resources`, `externally_connectable`, `eval()`, `new Function()`.

### 2.4. Storage Top-Level Keys (`chrome.storage.local` — đúng 6 keys)
`settings`, `queue`, `runtime`, `logs`, `stopSignal`, `pendingTickets`.
- Không tự ý đổi tên field (ví dụ giữ nguyên `delayMinSec`, `delayMaxSec`, `saveFolder`, `ownerTabId`, `lastActionAt`, `attemptKey`, `phase`, `submittedAt`, `downloadedFilenames`, `downloadedForAttempt`).

### 2.5. Message Protocol (`type` — đúng 11 message types)
`PING_GEMINI_TAB`, `HEALTH_CHECK`, `START_QUEUE`, `STOP_QUEUE`, `STATUS_RESPONSE`, `GET_TAB_ID`, `DOWNLOAD_IMAGE`, `UPDATE_BADGE`, `DOWNLOAD_RESULT`, `PREPARE_BLOB_DOWNLOAD`, `EXPECT_NATIVE_DOWNLOAD`.

### 2.6. Error Codes (đúng 11 mã lỗi)
`E_NO_GEMINI_TAB`, `E_SELECTOR_MISSING`, `E_INPUT_FAIL`, `E_SEND_FAIL`, `E_QUOTA_EXCEEDED`, `E_RATE_LIMITED`, `E_IMAGE_TIMEOUT`, `E_DOWNLOAD_FAIL`, `E_USER_STOPPED`, `E_PAGE_RELOADED_AFTER_SUBMIT`, `E_NO_IMAGE_RETURNED`.

### 2.7. Hợp đồng cứng về Runtime, Single-Writer & `background.js`
- **Single-Writer:**
  - Khi `runtime.isRunning === false`: `popup.js` được ghi `settings`, `queue`, reset `stopSignal`.
  - Khi `runtime.isRunning === true`: chỉ `content.js` tại `tabId === runtime.ownerTabId` được ghi `queue` và `runtime`. `popup.js` chỉ đọc + gửi `STOP_QUEUE` + ghi riêng key `stopSignal`. `background.js` chỉ ghi `queue`/`runtime` trong `chrome.tabs.onRemoved` khi `ownerTabId` bị đóng (BR-14).
- **Không dựa vào RAM của Service Worker xuyên các prompt:** kiểm tra dedup và tên file trùng qua `chrome.storage.local` (`queue[]`) và `chrome.downloads.search`.
- **`resolveUniqueFilename(saveFolder, baseName)`:** chủ động sinh hậu tố `-1`, `-2` khớp BR-10 (`conflictAction: 'uniquify'` chỉ là chốt bảo hiểm cuối vì Chrome tạo `(1)` thay vì `-1`).
- **Dual-Store Ticket cho `chrome.downloads.onDeterminingFilename`:**
  - **Cấm `async` listener:** Không bao giờ viết `onDeterminingFilename.addListener(async (item, suggest) => ...)`.
  - Ghi ticket vào **cả RAM (`ramTickets`) lẫn `chrome.storage.local` (`pendingTickets`, TTL 20s)** trước khi trả phản hồi cho `PREPARE_BLOB_DOWNLOAD` / `EXPECT_NATIVE_DOWNLOAD`.
  - **Fast path (RAM hit):** Đọc RAM, match ticket + `expiresAt`, gọi `suggest({ filename, conflictAction: 'uniquify' })` đồng bộ, **không `return true`**.
  - **Slow path (RAM miss khi SW vừa tỉnh):** `chrome.storage.local.get('pendingTickets').then(...)` → match thì gọi `suggest({ filename, conflictAction: 'uniquify' })`, không match thì gọi `suggest()` không đối số → cuối listener **bắt buộc `return true` đồng bộ**.
  - Khi `chrome.downloads.onChanged` báo `complete` hoặc `interrupted`: xóa ticket khỏi **cả RAM lẫn `pendingTickets`**.

---

## 3. HỢP ĐỒNG BẮT BUỘC VỀ `extension/selectors.js` (ĐÃ XÁC THỰC DOM THẬT 100%)
Toàn bộ 5 nhóm phần tử trên `gemini.google.com` (2026-12-24: `lm-input-redesign` + `ia-redesign lr26` + `luminous-layout`) đã được chủ dự án lấy HTML thực tế và chốt cứng tại **Mục 11.2 của `FULL-SPEC-v1.2.md`**. Không còn trạng thái chờ khảo sát hay `TODO`.

6 quy tắc DOM bắt buộc phải code đúng trong `extension/selectors.js` và `extension/content.js`:
1. **Loại trừ `.ql-clipboard` khỏi `inputBox`:** Dùng `[role="textbox"]:not(.ql-clipboard)` (`input-area-v2 [data-test-id="textarea-wrapper"] rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]`) để không gõ nhầm vào ô đệm ẩn của Quill.
2. **`runHealthCheck()` khi `inputBox` rỗng:** Khi chưa có chữ, Angular gỡ `[data-test-id="send-button-container"]` bởi `*ngIf` và chỉ hiện `<speech-dictation-mic-button>` trong `input-area-v2 .input-buttons-wrapper-bottom`. Do đó khi `inputBox` rỗng, phải chấp nhận `composerActionArea` (`input-area-v2 .input-buttons-wrapper-bottom`); chỉ kiểm tra `sendButton` khi `inputBox` đã có chữ.
3. **`sendButton`:** Dùng `[data-test-id="send-button-container"] button`, `gem-icon-button.send-button.submit button`, `gem-icon-button.send-button button`, icon `mat-icon[data-mat-icon-name="arrow_upward"]` / `fonticon="arrow_upward"` (fallback regex `/\b(send|submit)\b|gửi tin nhắn|gửi/i`).
4. **`newChatButton` & `chatContainer`:**
   - `newChatButton` dùng `bard-sidenav gem-nav-list-item a[href="/app"]:has(mat-icon[data-mat-icon-name="gemini_chat"])` / `bard-sidenav .top-action-list a[href="/app"]`, **loại trừ** `[data-test-id="all-conversations"], .chat-history-list`.
   - `chatContainer` **bắt buộc loại trừ `bard-sidenav`** để không bắt nhầm `bard-sidenav infinite-scroller` cuộn lịch sử chat.
5. **`resultImage`, `responseComplete` & `quotaAlertContainer`:**
   - Chỉ quét ảnh trong `model-response` (`generated-image single-image img.image.loaded`, `blob:`), **loại trừ** `img[data-test-id="uploaded-img"]` trong `user-query`.
   - Phát hiện trả lời xong qua `.response-footer.complete` hoặc `message-actions [data-test-id="thumb-up-button"]` / `[data-test-id="regenerate-button"]` **VÀ** không còn `[aria-busy="true"]` trong `lastResponseEl`.
   - Quét lỗi quota trên `lastResponseEl.innerText` + thẻ anh em `model-response-disclaimers` + `[role="alert"]` / `mat-snack-bar-container` (tuyệt đối không quét `user-query`).
6. **Tải Bậc 3 (nút Download gốc của Gemini):** Hỗ trợ cả `downloadButton` trực tiếp lẫn menu 2 bước `generated-image-overflow-menu button` (`more_horiz`) → chờ tối đa 800ms lấy `cdkMenuDownloadItem` trong `.cdk-overlay-container [role="menu"]` (không có thì đóng menu bằng `Escape` và fallback Bậc 4 `<a download>`).

---

## 4. LỘ TRÌNH 6 PHASE (`P1` → `P6`) & TIÊU CHÍ ACCEPTANCE

| Phase | Đầu việc bắt buộc | Tiêu chí Acceptance (phải PASS 100% mới qua Phase sau) |
| :--- | :--- | :--- |
| **P1** | Tạo cây thư mục `extension/` + `extension/icons/` (16, 48, 128 png) + `extension/manifest.json` + các file stub Classic Script trống đúng tên Frozen (chưa cần logic). | `Load unpacked` thư mục `extension/` lên `chrome://extensions` thành công, 0 error, 0 warning; **Self-Audit PASS**. |
| **P2** | Triển khai đầy đủ `extension/utils.js` (Classic Script), `extension/selectors.js` (API 3 tầng dùng trực tiếp bộ selector thật ở Mục 11.2 `FULL-SPEC-v1.2.md`, không để `TODO`), và `tests/run-unit-tests.mjs` (đủ 4 nhóm: parse prompt, sanitize filename, state machine, quota regex positive/negative). | `node tests/run-unit-tests.mjs` **PASS 100%** cả 4 nhóm test; **Self-Audit PASS**. |
| **P3** | Triển khai `extension/background.js` (`importScripts('utils.js')`, `GET_TAB_ID`, `DOWNLOAD_IMAGE`, `UPDATE_BADGE`, `PREPARE_BLOB_DOWNLOAD`, `EXPECT_NATIVE_DOWNLOAD`, `resolveUniqueFilename` `-1/-2`, Dual-Store Ticket Fast/Slow path không dùng `async`, `chrome.tabs.onRemoved` BR-14). | Verify logic dedup (`DOWNLOAD_RESULT.deduplicated`), tên file `-1/-2`, tải PNG đúng `Downloads/gemini-auto/001-test.png`, đóng tab `ownerTabId` reset `runtime.isRunning = false`; **Self-Audit + unit tests PASS**. |
| **P4** | Triển khai `extension/content.js` (vòng lặp chính, Single-Writer, Idempotent Reconciliation 3 nhánh `phase`, `detectVisualAsset` 4 loại, fetch `blob:` ngay, chiến lược tải ảnh 4 bậc gồm overflow menu 2 bước, 3 lớp chống trùng, dừng `< 1s`) và `tests/mock-gemini.html` (mô phỏng đúng cấu trúc DOM thật: `input-area-v2`, `rich-textarea`, `ql-editor` + `ql-clipboard`, `send-button-container` ẩn khi rỗng, `bard-sidenav` `a[href="/app"]` + bẫy `bard-sidenav infinite-scroller`, `.conversation-container > model-response > generated-image > single-image > img.image.loaded`, `.response-footer.complete`, `[data-test-id="thumb-up-button"]`). | Chạy `tests/mock-gemini.html` trên Chrome pass đủ 4 kịch bản: (1) Thành công `img`/`canvas`, (2) Hết quota dừng ngay không tăng `retryCount`, (3) Trả text không ảnh báo `E_NO_IMAGE_RETURNED` ngay không chờ 90s, (4) Timeout backoff `3s/6s/12s → error_final` & Stop `< 200ms`; **Self-Audit + unit tests PASS**. |
| **P5** | Triển khai `extension/popup.html`, `extension/popup.css`, `extension/popup.js` (3 Tab UI tiếng Việt: Điều khiển, Cài đặt, Debug Logs; nạp `utils.js` trước `popup.js`; tuân thủ Single-Writer). | Upload `.txt` UTF-8 BOM đúng; đóng Popup mở lại vẫn thấy tiến độ live qua `storage.onChanged`; nút Run disabled khi rỗng/đang chạy/Health Check fail; Stop chỉ ghi `stopSignal` + gửi `STOP_QUEUE`; Copy/Clear log hoạt động; **Self-Audit + unit tests PASS**. |
| **P6** | Chạy kiểm thử E2E trực tiếp trên `gemini.google.com` thật với bộ selector đã xác thực ở Mục 11.2 `FULL-SPEC-v1.2.md`. | Chạy thật ≥ 3–5 prompt liên tiếp tải đủ ảnh đúng thư mục & tên (test cả tiếng Việt có dấu, `-1/-2`, Stop giữa chừng, và xác nhận `E_QUOTA_EXCEEDED` nếu chạm giới hạn); **Self-Audit + unit tests PASS**. |

---

## 5. SELF-AUDIT SCRIPT (BẮT BUỘC CHẠY CUỐI MỖI PHASE)

### 5.1. Bash (Linux / macOS / Git Bash / WSL)
Chạy tại thư mục gốc repo `gemini-extension/`:

```bash
#!/usr/bin/env bash
set -euo pipefail

FAIL=0
pass() { echo "[PASS] $1"; }
fail() { echo "[FAIL] $1"; FAIL=1; }

echo "=== SELF-AUDIT: GEMINI AUTO IMAGE (v1.2) ==="

# 1. Cấm bundler / npm / TypeScript / JSX
if [ -e package.json ] || [ -e package-lock.json ] || [ -d node_modules ] || \
   [ -n "$(find . -maxdepth 3 \( -name '*.ts' -o -name '*.tsx' -o -name '*.jsx' \) 2>/dev/null)" ]; then
  fail "Phát hiện file/thư mục build tool hoặc TS/JSX bị cấm"
else
  pass "Không có package.json / node_modules / TS / JSX"
fi

# 2. Kiểm tra đúng cấu trúc extension/ và không lọt file thừa
REQUIRED_EXT=(
  extension/manifest.json
  extension/utils.js
  extension/selectors.js
  extension/background.js
  extension/content.js
  extension/popup.html
  extension/popup.css
  extension/popup.js
  extension/icons/icon16.png
  extension/icons/icon48.png
  extension/icons/icon128.png
)
MISSING=0
for f in "${REQUIRED_EXT[@]}"; do
  if [ ! -f "$f" ]; then
    echo "       Thiếu: $f"
    MISSING=1
  fi
done
if [ "$MISSING" -eq 0 ]; then pass "Đủ tất cả file Frozen trong extension/"; else fail "Thiếu file Frozen trong extension/"; fi

if [ -n "$(find extension -maxdepth 3 \( -name '*.md' -o -name '*test*' -o -name 'mock-*' \) 2>/dev/null)" ]; then
  fail "Phát hiện file .md hoặc file test lọt vào trong extension/"
else
  pass "Không có file .md hoặc test lọt vào extension/"
fi

# 3. Kiểm tra dung lượng extension/ < 100KB
if [ -d extension ]; then
  SIZE_KB=$(du -sk extension | awk '{print $1}')
  if [ "$SIZE_KB" -lt 100 ]; then
    pass "Dung lượng extension/: ${SIZE_KB}KB (< 100KB)"
  else
    fail "Dung lượng extension/ quá lớn: ${SIZE_KB}KB (>= 100KB)"
  fi
fi

# 4. Kiểm tra cú pháp JS bằng node --check
if command -v node >/dev/null 2>&1; then
  for js in extension/utils.js extension/selectors.js extension/background.js extension/content.js extension/popup.js; do
    if [ -f "$js" ]; then
      if node --check "$js" >/dev/null 2>&1; then
        pass "Syntax OK: $js"
      else
        fail "Syntax Error: $js"
      fi
    fi
  done
else
  fail "Không tìm thấy node để chạy node --check"
fi

# 5. Cấm từ khóa ES Module (export / import) trong extension/*.js (không bắt nhầm importScripts)
if grep -rnE '^\s*(export|import)\s' extension/*.js >/dev/null 2>&1; then
  grep -rnE '^\s*(export|import)\s' extension/*.js
  fail "Phát hiện từ khóa ES Module (export/import) trong extension/*.js"
else
  pass "Không có ES Module export/import trong extension/*.js"
fi

# 6. Quét bảo mật F6 & cấm async trong onDeterminingFilename
FORBIDDEN_REGEX='eval\s*\(|new\s+Function\s*\(|chrome\.debugger|chrome\.alarms|web_accessible_resources|externally_connectable|onDeterminingFilename\.addListener\s*\(\s*async'
if grep -rnE "$FORBIDDEN_REGEX" extension/*.js extension/manifest.json >/dev/null 2>&1; then
  grep -rnE "$FORBIDDEN_REGEX" extension/*.js extension/manifest.json
  fail "Phát hiện API/cấu hình bị cấm (F6 hoặc async onDeterminingFilename)"
else
  pass "Quét bảo mật F6 & async onDeterminingFilename sạch"
fi

# 7. Kiểm tra hợp đồng manifest.json
if [ -f extension/manifest.json ] && command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync("extension/manifest.json", "utf8"));
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (m.manifest_version !== 3) throw new Error("manifest_version phải là 3");
    if (!eq(m.permissions, ["storage", "downloads"])) throw new Error("permissions sai: " + JSON.stringify(m.permissions));
    if (!eq(m.host_permissions, ["https://gemini.google.com/*"])) throw new Error("host_permissions sai: " + JSON.stringify(m.host_permissions));
    const cs = m.content_scripts && m.content_scripts[0] && m.content_scripts[0].js;
    if (!eq(cs, ["utils.js", "selectors.js", "content.js"])) throw new Error("content_scripts[0].js sai thứ tự: " + JSON.stringify(cs));
    if (m.web_accessible_resources || m.externally_connectable) throw new Error("Cấm web_accessible_resources/externally_connectable");
  ' && pass "manifest.json khớp Frozen Contracts" || fail "manifest.json sai Frozen Contracts"
fi

echo "============================================"
if [ "$FAIL" -ne 0 ]; then
  echo "KẾT QUẢ: FAIL — Phải sửa hết lỗi trước khi chuyển Phase."
  exit 1
fi
echo "KẾT QUẢ: PASS — Đủ điều kiện kiểm tra test/chuyển Phase."
```

### 5.2. PowerShell (Windows PowerShell / pwsh)
Chạy tại thư mục gốc repo `gemini-extension/`:

```powershell
$ErrorActionPreference = "Stop"
$Fail = 0
function Pass($msg) { Write-Host "[PASS] $msg" -ForegroundColor Green }
function Fail($msg) { Write-Host "[FAIL] $msg" -ForegroundColor Red; $script:Fail = 1 }

Write-Host "=== SELF-AUDIT: GEMINI AUTO IMAGE (v1.2) ==="

# 1. Cam bundler / npm / TypeScript / JSX
$ForbiddenBuild = (Test-Path "package.json") -or (Test-Path "package-lock.json") -or (Test-Path "node_modules")
$ForbiddenTs = Get-ChildItem -Path . -Recurse -Depth 2 -File -Include *.ts, *.tsx, *.jsx -ErrorAction SilentlyContinue
if ($ForbiddenBuild -or $ForbiddenTs) {
  Fail "Phat hien file/thu muc build tool hoac TS/JSX bi cam"
} else {
  Pass "Khong co package.json / node_modules / TS / JSX"
}

# 2. Kiem tra dung cau truc extension/ va khong lot file thua
$RequiredExt = @(
  "extension/manifest.json",
  "extension/utils.js",
  "extension/selectors.js",
  "extension/background.js",
  "extension/content.js",
  "extension/popup.html",
  "extension/popup.css",
  "extension/popup.js",
  "extension/icons/icon16.png",
  "extension/icons/icon48.png",
  "extension/icons/icon128.png"
)
$Missing = $RequiredExt | Where-Object { -not (Test-Path $_) }
if ($Missing.Count -eq 0) {
  Pass "Du tat ca file Frozen trong extension/"
} else {
  $Missing | ForEach-Object { Write-Host "       Thieu: $_" -ForegroundColor Yellow }
  Fail "Thieu file Frozen trong extension/"
}

$Leaked = Get-ChildItem -Path "extension" -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -eq ".md" -or $_.Name -match "test|^mock-" }
if ($Leaked) {
  Fail "Phat hien file .md hoac file test lot vao trong extension/"
} else {
  Pass "Khong co file .md hoac test lot vao extension/"
}

# 3. Kiem tra dung luong extension/ < 100KB
if (Test-Path "extension") {
  $TotalBytes = (Get-ChildItem -Path "extension" -Recurse -File | Measure-Object -Property Length -Sum).Sum
  $SizeKB = [math]::Ceiling($TotalBytes / 1024)
  if ($SizeKB -lt 100) {
    Pass "Dung luong extension/: ${SizeKB}KB (< 100KB)"
  } else {
    Fail "Dung luong extension/ qua lon: ${SizeKB}KB (>= 100KB)"
  }
}

# 4. Kiem tra cu phap JS bang node --check
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
$JsFiles = @(
  "extension/utils.js",
  "extension/selectors.js",
  "extension/background.js",
  "extension/content.js",
  "extension/popup.js"
)
if ($NodeCmd) {
  foreach ($js in $JsFiles) {
    if (Test-Path $js) {
      node --check $js 2>$null
      if ($LASTEXITCODE -eq 0) { Pass "Syntax OK: $js" } else { Fail "Syntax Error: $js" }
    }
  }
} else {
  Fail "Khong tim thay node de chay node --check"
}

# 5. Cam tu khoa ES Module (export / import) trong extension/*.js (khong bat nham importScripts)
$EsmHits = Select-String -Path "extension/*.js" -Pattern '^\s*(export|import)\s' -ErrorAction SilentlyContinue
if ($EsmHits) {
  $EsmHits | ForEach-Object { Write-Host $_.ToString() -ForegroundColor Yellow }
  Fail "Phat hien tu khoa ES Module (export/import) trong extension/*.js"
} else {
  Pass "Khong co ES Module export/import trong extension/*.js"
}

# 6. Quet bao mat F6 & cam async trong onDeterminingFilename
$ForbiddenPattern = 'eval\s*\(|new\s+Function\s*\(|chrome\.debugger|chrome\.alarms|web_accessible_resources|externally_connectable|onDeterminingFilename\.addListener\s*\(\s*async'
$ScanTargets = @("extension/manifest.json") + ($JsFiles | Where-Object { Test-Path $_ })
$SecHits = Select-String -Path $ScanTargets -Pattern $ForbiddenPattern -ErrorAction SilentlyContinue
if ($SecHits) {
  $SecHits | ForEach-Object { Write-Host $_.ToString() -ForegroundColor Yellow }
  Fail "Phat hien API/cau hinh bi cam (F6 hoac async onDeterminingFilename)"
} else {
  Pass "Quet bao mat F6 & async onDeterminingFilename sach"
}

# 7. Kiem tra hop dong manifest.json
if ((Test-Path "extension/manifest.json") -and $NodeCmd) {
  try {
    $m = Get-Content "extension/manifest.json" -Raw | ConvertFrom-Json
    if ($m.manifest_version -ne 3) { throw "manifest_version phai la 3" }
    if (($m.permissions -join ",") -ne "storage,downloads") { throw "permissions sai" }
    if (($m.host_permissions -join ",") -ne "https://gemini.google.com/*") { throw "host_permissions sai" }
    if (($m.content_scripts[0].js -join ",") -ne "utils.js,selectors.js,content.js") { throw "content_scripts[0].js sai thu tu" }
    if ($null -ne $m.web_accessible_resources -or $null -ne $m.externally_connectable) { throw "Cam web_accessible_resources/externally_connectable" }
    Pass "manifest.json khop Frozen Contracts"
  } catch {
    Fail "manifest.json sai Frozen Contracts: $($_.Exception.Message)"
  }
}

Write-Host "============================================"
if ($Fail -ne 0) {
  Write-Host "KET QUA: FAIL - Phai sua het loi truoc khi chuyen Phase." -ForegroundColor Red
  exit 1
}
Write-Host "KET QUA: PASS - Du dieu kien kiem tra test/chuyen Phase." -ForegroundColor Green
```

---

## 6. THỰC THI UNIT TESTS (TỪ PHASE 2 TRỞ ĐI)
```bash
node tests/run-unit-tests.mjs
```
Phải đạt `PASS` cho cả 4 nhóm: `parsePrompts`, `sanitizeFilename`, `transitionPromptState`, và `detectResponseErrorType` (bao gồm negative test).
