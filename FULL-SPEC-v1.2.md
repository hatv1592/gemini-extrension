# ĐẶC TẢ DỰ ÁN TỔNG HỢP (BA + TECH SPEC)
## Extension: Gemini Auto Image (Tự viết - Bảo mật tối đa)

- **Phiên bản:** 1.2 (Bản hợp nhất chính thức: BA + Tech Spec + Frozen Contracts + 5 Phản biện kỹ thuật + Bổ sung Dual-Store Ticket)
- **Ngày:** 2026-12-24
- **Mục tiêu:** Extension Chrome MV3 tự động tạo ảnh hàng loạt trên `gemini.google.com`. Dùng cá nhân, Gemini Free, bảo mật tuyệt đối (không server, không remote code, không `debugger`, không `alarms`, không `offscreen`).

---

# MỤC 0: FROZEN CONTRACTS (HỢP ĐỒNG ĐÓNG BĂNG)

> **Cảnh báo:** Mọi thành phần trong Mục 0 đã được chốt cứng. Nghiêm cấm tự ý đổi tên, thêm/bớt hoặc thay thế bằng công nghệ khác khi triển khai.

## 0.1. Cấu trúc Repo 2 tầng (Phản biện 4)
```text
gemini-extension/
├── extension/              # Thư mục DUY NHẤT dùng để "Load unpacked" (< 200KB, đúng 9 mục)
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

- **Đúng 9 mục trong `extension/`:** `manifest.json`, `utils.js`, `selectors.js`, `background.js`, `content.js`, `popup.html`, `popup.css`, `popup.js`, `icons/`.
- **Không** đặt `tests/`, file `.md`, file cấu hình hay file nháp bên trong `extension/`.

## 0.2. Frozen Tech Stack
- **Ngôn ngữ:** Vanilla JavaScript **ES2022**, HTML5, CSS3 thuần.
- **Định dạng module:** Toàn bộ các file `.js` trong `extension/` bắt buộc viết dưới dạng **Classic Script**.
  - **Cấm tuyệt đối** từ khóa ES Module (`export`, `import`) trong `extension/*.js` vì `content_scripts` và `importScripts()` của Chrome MV3 sẽ crash với `Uncaught SyntaxError`.
  - Riêng `extension/utils.js` gán API vào `globalThis.GeminiUtils` và có dòng tương thích Node ở cuối file:
    ```javascript
    if (typeof module !== 'undefined' && module.exports) module.exports = GeminiUtils;
    ```
- **Cấm tuyệt đối:** `npm`, `package.json`, `package-lock.json`, `node_modules`, Vite, Webpack, Rollup, esbuild, TypeScript (`.ts`/`.tsx`), JSX (`.jsx`), React, Vue, Tailwind, jQuery hoặc bất kỳ bước build/transpile nào.

## 0.3. Frozen Permissions (`extension/manifest.json`)
- `manifest_version`: `3`
- `permissions`: `["storage", "downloads"]`
- `host_permissions`: `["https://gemini.google.com/*"]`
- **Cấm tuyệt đối:** `debugger`, `alarms`, `offscreen`, `web_accessible_resources`, `externally_connectable`, `eval()`, `new Function()`.

## 0.4. Frozen Storage Top-Level Keys (`chrome.storage.local` — đúng 6 keys)
1. `settings`
2. `queue`
3. `runtime`
4. `logs`
5. `stopSignal`
6. `pendingTickets`

## 0.5. Frozen Message Protocol (`type` — đúng 11 message types)
1. `PING_GEMINI_TAB`
2. `HEALTH_CHECK`
3. `START_QUEUE`
4. `STOP_QUEUE`
5. `STATUS_RESPONSE`
6. `GET_TAB_ID`
7. `DOWNLOAD_IMAGE`
8. `UPDATE_BADGE`
9. `DOWNLOAD_RESULT`
10. `PREPARE_BLOB_DOWNLOAD`
11. `EXPECT_NATIVE_DOWNLOAD`

## 0.6. Frozen Error Codes (đúng 11 mã lỗi)
1. `E_NO_GEMINI_TAB`
2. `E_SELECTOR_MISSING`
3. `E_INPUT_FAIL`
4. `E_SEND_FAIL`
5. `E_QUOTA_EXCEEDED`
6. `E_RATE_LIMITED`
7. `E_IMAGE_TIMEOUT`
8. `E_DOWNLOAD_FAIL`
9. `E_USER_STOPPED`
10. `E_PAGE_RELOADED_AFTER_SUBMIT`
11. `E_NO_IMAGE_RETURNED`

## 0.7. Quyết định bổ sung (chủ dự án chốt 2026-12-25 — ưu tiên hơn mọi mục khác nếu mâu thuẫn)
1. **Giới hạn dung lượng `extension/`:** `< 200KB` (trước đây 100KB). Không nén/rút gọn code chỉ để giảm dung lượng.
2. **`maxRetries = 3`** nghĩa là 1 lần đầu + 3 lần retry (backoff 3s/6s/12s), lỗi thứ 4 → `error_final`.
3. **`E_NO_IMAGE_RETURNED`:** retry tối đa **1 lần** (và không vượt `maxRetries`), sau đó `error_final`.
4. **`E_DOWNLOAD_FAIL`:** chỉ tải lại chính ảnh đã có, tối đa 2 lần tải lại; vẫn lỗi → `error_final` ngay. **Không gửi lại prompt.**
5. **Stop:** prompt đang chạy về `pending`, `retryCount` giữ nguyên. Lần Run sau chạy các prompt `pending` và `error`, bỏ qua `done` và `error_final`.
6. **`renameFile = false`:** tên file là `001.png`, `002.png`... theo `index`.
7. **Ticket tải:** khi khớp thì đánh dấu `consumed: true` + `downloadId`, giữ tới khi `onChanged` báo `complete`/`interrupted` mới xóa. Ticket có thêm `ownerTabId` để gửi `DOWNLOAD_RESULT`.
8. **Quyền ghi:** `content.js` tự ghi `runtime.isRunning` và `runtime.ownerTabId` khi nhận `START_QUEUE`; `popup.js` không ghi `runtime`. `content.js` là nơi ghi `logs`; `popup.js` chỉ được xóa `logs`.
9. **Nhập liệu:** Popup có nút "Thêm vào hàng đợi"; file `.txt` được đổ vào ô nhập để xem lại trước. Không hiện tùy chọn chất lượng ảnh ở v0.1.

---

# PHẦN I: PHÂN TÍCH NGHIỆP VỤ (BA)

## 1. BỐI CẢNH & MỤC TIÊU
- **Vấn đề:** Tạo ảnh hàng loạt thủ công tốn thời gian. Extension tham chiếu ("Gemini Automation") có rủi ro bảo mật (quyền `debugger` ẩn, remote config selector từ xa, link ngoài `watermark.kylenguyen.me`, quota thương mại 10 prompt/ngày, sync mơ hồ).
- **Giải pháp:** Tự viết extension thay thế: không mã từ xa, không gửi dữ liệu ra ngoài, quyền tối thiểu (`storage`, `downloads`), chỉ thao tác DOM thuần, không giới hạn thương mại.
- **Mục tiêu:**
  - `MT-01`: Chạy ≥ 5 prompt liên tiếp ổn định.
  - `MT-02`: Bảo mật tuyệt đối (Zero-trust, local-only).
  - `MT-03`: Sửa selector trong đúng 1 file (`selectors.js`) khi Gemini đổi UI.
  - `MT-04`: Tải ảnh đúng thư mục `Downloads/gemini-auto/` và đúng quy tắc tên file.
  - `MT-05`: Chống rate limit (delay ngẫu nhiên + retry backoff).
  - `MT-06`: Xử lý hết quota Free (dừng an toàn, không retry vô ích).

## 2. PHẠM VI & GIẢ ĐỊNH
- **Trong phạm vi (v0.1):**
  - Chỉ Text to Image.
  - Nhập prompt trực tiếp (phân tách dòng trống) + upload `.txt` (UTF-8, hỗ trợ BOM).
  - Hàng đợi (chạy/dừng/xóa/tự lưu).
  - Tự động điền – gửi – chờ – nhận diện – tải ảnh.
  - Delay ngẫu nhiên 5–10s, retry tối đa 3 lần backoff nhân đôi.
  - Phát hiện hết quota, phát hiện từ chối/chỉ trả text (`E_NO_IMAGE_RETURNED`).
  - Health check selector trước khi Run.
  - **Tự động khôi phục (resume) ngay trên tab active** khi thao tác New Chat / SPA routing gây reload trang giữa chừng.
  - Debug log đầy đủ.
  - Popup tiếng Việt.
- **Ngoài phạm vi (v0.1):**
  - Video, Image-to-Image, Text Processing, Ingredients, Workflow editor, Excel/CSV.
  - **Chế độ nền (background mode):** Không tự mở tab ẩn, không chạy Service Worker độc lập khi không có tab Gemini, không dùng trick Audio/WebRTC chống background tab throttling.
  - Chạy song song nhiều tab/nhiều prompt.
  - Link watermark/report ngoài, Side Panel, preview ảnh, Firefox.
- **Giả định & Thực tế Gemini Web Free:**
  - Trình duyệt nhân Chromium (Chrome / Edge / Cốc Cốc).
  - Tài khoản Gemini Free; cài đặt bằng `Load unpacked` trỏ vào thư mục `extension/`.
  - Tự cập nhật `extension/selectors.js` khi Google đổi giao diện.
  - Giao diện chat `gemini.google.com` bản Free không có menu UI chọn `1k/2k/4k` hay số lượng ảnh mỗi lần gửi (mặc định sinh 1 ảnh/prompt, chất lượng do Gemini quyết định). Với `aspectRatio`, nếu cấu hình khác `"auto"`, extension thực hiện bằng cách nối chỉ dẫn tỷ lệ khung hình vào cuối prompt khi gửi (ví dụ `\n(Aspect ratio: 16:9)`).

## 3. YÊU CẦU CHỨC NĂNG (F1–F7)

### F1. Nhập liệu
| ID | Chức năng | Mặc định | Ưu tiên |
| :--- | :--- | :--- | :--- |
| F1.01 | Nhập prompt (phân tách dòng trống) | — | Must |
| F1.02 | Upload `.txt` (UTF-8, BOM) | — | Must |
| F1.03 | Chế độ: chỉ Text to Image | Text to Image | Must |
| F1.04 | Số ảnh mỗi prompt (Gemini Web Free mặc định 1) | 1 | Should |
| F1.05 | Thư mục lưu trong Downloads | `gemini-auto` | Must |
| F1.06 | Đổi tên file tự động | On | Should |
| F1.07 | Chất lượng ảnh (1k/2k/4k — Gemini tự quyết ở v0.1) | `auto` | Should |
| F1.08 | Aspect ratio (khác `auto` → nối chỉ dẫn vào cuối prompt) | `auto` | Should |

### F2. Hàng đợi
| ID | Chức năng | Ưu tiên |
| :--- | :--- | :--- |
| F2.01 | Hiển thị trạng thái (`pending` / `running` / `done` / `error` / `error_final`) | Must |
| F2.02 | Đếm active / tổng prompt | Should |
| F2.03 | Nút Run (disabled khi rỗng / đang chạy / lỗi health check) | Must |
| F2.04 | Nút Clear | Must |
| F2.05 | Dừng khẩn cấp (ngay lập tức, < 1s) | Must |
| F2.06 | Lưu trạng thái vào `chrome.storage.local` | Must |
| F2.07 | Range Start–End | Could (v0.2) |

### F3. Thực thi
| ID | Chức năng | Ưu tiên |
| :--- | :--- | :--- |
| F3.01 | Health check selector trước Run | Must |
| F3.02 | Điền prompt (hỗ trợ nhiều dòng) vào `contenteditable` | Must |
| F3.03 | Click Send (sau khi xác nhận đủ điều kiện `isSendReady`) | Must |
| F3.04 | Chat mode: New Chat mỗi prompt (mặc định) | Must |
| F3.05 | Phát hiện ảnh mới trong `<model-response>` cuối (`img`/`canvas`/`css-bg`/`native-download-only`) | Must |
| F3.06 | Lấy ảnh theo chiến lược ưu tiên 4 bậc (HTTPS URL → dataUrl ≤ 1.4MB → nút Download gốc → `<a download>`) | Must |
| F3.07 | Tải ảnh bằng `chrome.downloads` vào `Downloads/<saveFolder>/` | Must |
| F3.08 | Chạy tuần tự | Must |
| F3.09 | Delay ngẫu nhiên `delayMinSec..delayMaxSec` (mặc định 5–10s) | Must |
| F3.10 | Retry tối đa 3 lần (1–10), backoff nhân đôi | Must |
| F3.11 | Phát hiện hết quota (regex EN/VI + fallback 90s); phát hiện trả text không ảnh (`E_NO_IMAGE_RETURNED`) | Must |
| F3.12 | Lỗi hết retry → `error_final`, chạy tiếp prompt sau | Must |

### F4. Cấu hình (Settings)
| ID | Chức năng | Mặc định | Ưu tiên |
| :--- | :--- | :--- | :--- |
| F4.01 | Số retry (1–10) | 3 | Must |
| F4.02 | Delay min/max (giây) | 5 / 10 | Must |
| F4.03 | Chat mode (`new_chat` / `current_chat`) | `new_chat` | Should |
| F4.04 | Aspect ratio | `auto` | Should |
| F4.05 | Chất lượng ảnh | `auto` | Should |
| F4.06 | Ngôn ngữ UI | Tiếng Việt (`vi`) | Should |
| F4.07 | Reset mặc định | — | Should |
| F4.08 | Lưu cấu hình | — | Must |

### F5. Log & Debug
| ID | Chức năng | Ưu tiên |
| :--- | :--- | :--- |
| F5.01 | Log có timestamp + mức độ (`info`/`warn`/`error`) | Must |
| F5.02 | Auto-scroll | Should |
| F5.03 | Copy log | Should |
| F5.04 | Clear log | Should |
| F5.05 | Empty state | Nice |

### F6. Bảo mật (Bắt buộc)
| ID | Yêu cầu |
| :--- | :--- |
| F6.01 | Không tải mã từ xa (không `eval`, không `new Function`) |
| F6.02 | Không gửi dữ liệu ra ngoài (không `fetch` domain lạ) |
| F6.03 | Không dùng `debugger` / CDP |
| F6.04 | `host_permissions` chỉ `https://gemini.google.com/*` |
| F6.05 | Không `web_accessible_resources` / `externally_connectable` / `alarms` / `offscreen` |
| F6.06 | Manifest V3 |
| F6.07 | Selector tách riêng file `extension/selectors.js` |
| F6.08 | Không link ra ngoài |
| F6.09 | Chỉ dùng `chrome.storage.local` (không server riêng) |

### F7. Xử lý giới hạn gói Free (Bắt buộc)
| ID | Yêu cầu | Ưu tiên |
| :--- | :--- | :--- |
| F7.01 | Phát hiện giới hạn ngày, dừng an toàn | Must |
| F7.02 | Phát hiện rate limit, retry có backoff | Must |
| F7.03 | Dừng khẩn cấp ngay lập tức | Must |
| F7.04 | Thông báo rõ lý do dừng (`runtime.lastStopReason`) | Must |
| F7.05 | Đếm "Đã tạo: X ảnh" trong phiên | Must |
| F7.06 | Không retry khi hết quota | Must |

## 4. NFR & ƯU TIÊN
- **NFR:** Xử lý 50 prompt không treo; không crash khi DOM đổi; UI tiếng Việt dễ hiểu; selector gói gọn trong 1 file `extension/selectors.js`; tổng dung lượng thư mục `extension/` **< 200KB** (không thư viện ngoài); lưu vài trăm–1000 prompt không tràn `chrome.storage.local`.
- **MoSCoW:**
  - **Must:** F1.01–03, F1.05, F2.01/03–06, F3.01–12, F4.01/02/08, F5.01, F6, F7.
  - **Should:** F1.04/06–08, F2.02, F4.03–07, F5.02–04.
  - **Could:** F2.07, F5.05, background mode, song song (không làm ở v0.1).

## 5. BUSINESS RULES & QUY TẮC
| ID | Quy tắc |
| :--- | :--- |
| BR-01 | 1 prompt = 1 nhóm dòng phân tách bằng blank line |
| BR-02 | Regex tách prompt: `\r?\n[ \t]*\r?\n` (loại bỏ BOM `\uFEFF`, bỏ qua prompt rỗng, giữ nguyên xuống dòng nội bộ trong 1 prompt) |
| BR-03 | Chạy tuần tự; prompt sau bắt đầu khi prompt trước xong |
| BR-04 | Delay ngẫu nhiên `delayMinSec..delayMaxSec` (mặc định 5–10s) giữa các prompt |
| BR-05 | Retry tối đa 3 (cấu hình 1–10), backoff `3s → 6s → 12s` (tổng quát: `3000 * 2^(retryCount - 1)` ms) |
| BR-06 | Hết quota: prompt hiện tại về `pending`, các prompt sau giữ `pending`, dừng hàng đợi |
| BR-07 | Hết quota không tính retry (`retryCount` giữ nguyên) |
| BR-08 | Mọi đổi trạng thái ghi `chrome.storage.local` ngay (tuân thủ quy tắc Single-Writer) |
| BR-09 | Tên file mặc định: `001-<prompt 40 ký tự bỏ dấu>.png` |
| BR-10 | Trùng tên file cơ sở → thêm hậu tố `-1`, `-2` (ví dụ `001-a-cat-1.png`, `001-a-cat-2.png`). **Lưu ý kỹ thuật bắt buộc:** Tham số `conflictAction: 'uniquify'` mặc định của Chrome đổi tên thành `001-a-cat (1).png` (dấu cách + ngoặc tròn), **KHÔNG** phải `-1`, `-2`. Do đó `background.js` bắt buộc chủ động gọi `resolveUniqueFilename(saveFolder, baseName)` đối chiếu `queue[].downloadedFilenames` và `chrome.downloads.search` để cấp phát `-1`, `-2` trước khi tải; `conflictAction: 'uniquify'` chỉ giữ làm chốt bảo hiểm cuối cùng ở tầng hệ điều hành (khi có file chép tay ngoài lịch sử tải của Chrome). |
| BR-11 | Stop dừng ngay (< 1s), không chờ prompt hiện tại hoàn thành |
| BR-12 | Không `fetch` domain lạ, không `eval`, không `new Function`, không `debugger` |
| BR-13 | Health check bắt buộc trước khi Run |
| BR-14 | Đóng tab Gemini (`ownerTabId`) giữa chừng → `background.js` dừng hàng đợi (`runtime.isRunning = false`), prompt đang `running` chuyển sang `error`, các prompt còn lại giữ `pending` |
| BR-15 | Mặc định `new_chat` cho mỗi prompt |
| BR-16 | Prompt lỗi hết retry → `error_final`, chạy tiếp prompt kế tiếp |

### State Machine & Execution Phases
**Trạng thái mức prompt (`queue[].status`):**
```text
pending -> running -> done
             |---> error --(còn retry, backoff 3s/6s/12s)--> running
             |       |--(hết retry)--> error_final (chạy tiếp prompt kế)
             |---> pending (khi E_QUOTA_EXCEEDED, không tăng retryCount)
```
- Khi gặp `E_NO_IMAGE_RETURNED` (Gemini đã trả lời xong nhưng chỉ có văn bản/từ chối vẽ, không có media): **không chờ hết 90s**, chuyển ngay sang `error` (hoặc `error_final` theo chính sách retry của `transitionPromptState`).

**Giai đoạn nguyên tử trong một lượt chạy (`queue[].phase`):**
```text
IDLE -> NAVIGATING_NEW_CHAT -> INPUT_READY -> SUBMITTED -> DOWNLOADING -> DOWNLOADED
```

### Phát hiện hết quota ngày
- **Câu gốc thực tế (EN):** `I can create more images as soon as your limit resets. Check your usage in Settings.`
- **Regex dò (không phân biệt hoa/thường):**
  - EN: `I can create more images as soon as your limit resets` | `Check your usage in Settings` | `limit resets.*image`
  - VI: `Tôi có thể tạo thêm ảnh ngay khi giới hạn.*đặt lại` | `Kiểm tra mức sử dụng.*Cài đặt` | `đạt giới hạn.*(ảnh|hình ảnh)`
- **Phạm vi quét chống báo giả (BẮT BUỘC):** Chỉ đọc `.innerText` của phần tử `<model-response>` **cuối cùng** và các banner cảnh báo toàn cục (`mat-snack-bar-container`, `[role="alert"]`). **Tuyệt đối không quét `<user-query>`** để tránh trường hợp chính nội dung prompt của người dùng chứa chữ trùng.
- **Quy trình:** Chờ DOM tối đa 90s. Khớp `QUOTA_PATTERNS` → `E_QUOTA_EXCEEDED` ngay, dừng hàng đợi. Khớp `RATE_LIMIT_PATTERNS` → `E_RATE_LIMITED` (retry + backoff). Phản hồi kết thúc mà không có media và không khớp lỗi → `E_NO_IMAGE_RETURNED` ngay. Hết 90s không có ảnh & không khớp lỗi → `E_IMAGE_TIMEOUT` (retry).

### Quy tắc chuẩn hóa tên file (`sanitizeFilename`)
- `NFD` bỏ dấu thanh (`[\u0300-\u036f]`) + đổi `đ/Đ` → `d/D`.
- Cụm ký tự ngoài `[a-zA-Z0-9]+` → `-`, cắt dấu `-` dư ở đầu và cuối.
- Cắt tối đa 40 ký tự và cắt bỏ dấu `-` thừa ở rìa phải sau khi cắt (nếu có).
- Nếu chuỗi sau chuẩn hóa rỗng (ví dụ prompt toàn emoji) → fallback `prompt`.
- Tiền tố số thứ tự 3 chữ số + `.png`: `001-A-cozy-cabin-in-the-snow.png`. Khi toàn emoji: `001-prompt.png`.

## 6. DECISION LOG & NGHIỆM THU
- **Q1:** Lỗi sau retry → `error_final`, chạy tiếp.
- **Q2:** `new_chat` mặc định.
- **Q3:** Đóng tab → dừng, prompt hiện tại `error`, còn lại `pending` (`background.js` xử lý qua `chrome.tabs.onRemoved`).
- **Q4:** Dò text quota EN/VI trong `<model-response>` cuối + `[role="alert"]` + fallback 90s; kết thúc không ảnh → `E_NO_IMAGE_RETURNED`.
- **Q5:** Có health check trước khi Run.
- **Q6:** Popup (không Side Panel).
- **Q7:** Thư mục phẳng `Downloads/gemini-auto/`.
- **Q8:** Không preview ảnh.
- **Q9:** Gemini Free.
- **Q10:** Bỏ quota thương mại 10 prompt/ngày của extension gốc.
- **Q11:** Không dùng `chrome.alarms` ở v0.1; resume trên tab active bằng reconciliation ở `content.js`.
- **Q12:** Tách repo 2 tầng (`extension/` cho Load unpacked, `tests/` tách ngoài); thêm `utils.js` dạng Classic Script để dùng chung cho Extension và Node unit tests.

**Tiêu chí nghiệm thu tổng thể v0.1:**
- Chạy ≥ 5 prompt OK trên Gemini thật sau khi điền selector đã kiểm chứng.
- Tải đúng thư mục `Downloads/gemini-auto/` và đúng tên file (kể cả tiếng Việt có dấu và hậu tố `-1`, `-2` theo BR-10).
- Sửa selector chỉ trong `extension/selectors.js`.
- Source pass toàn bộ Self-Audit (không `eval`, không `new Function`, không `debugger`, không `alarms`, không ES module trong `extension/`, không domain lạ, không bundler/framework, `< 200KB`).
- Retry/backoff/delay đúng; phát hiện quota đúng; phát hiện trả text không ảnh đúng; Stop < 1s; đóng tab giữa chừng dừng đúng BR-14; reload trang giữa chừng không double-send và không double-download.

---

# PHẦN II: ĐẶC TẢ KỸ THUẬT (TECH SPEC)

## 7. KIẾN TRÚC, SINGLE-WRITER & LÝ DO KHÔNG DÙNG `chrome.alarms`

### 7.1. Nguyên lý phân vai
- **MV3 kill Service Worker sau ~30 giây nghỉ:** Do đó `content.js` giữ vòng lặp thực thi chính (trên tab Gemini active).
- **`background.js` (Service Worker):**
  - Không lưu trạng thái xuyên suốt giữa các prompt chỉ trên RAM.
  - Đảm nhiệm: trả `tabId` (`GET_TAB_ID`), tải ảnh & `resolveUniqueFilename` (khớp BR-10), quản lý Dual-Store Ticket (`ramTickets` + `pendingTickets` trong `storage.local`) cho `onDeterminingFilename`, cập nhật badge, và dọn trạng thái khi tab `ownerTabId` bị đóng (`chrome.tabs.onRemoved`).
- **`utils.js`:** Chứa toàn bộ hàm logic thuần + hằng regex (`QUOTA_PATTERNS`, `RATE_LIMIT_PATTERNS`), dùng chung cho `content.js`, `background.js`, `popup.js` và `tests/run-unit-tests.mjs`.
- **`selectors.js`:** Chứa cấu hình selector 3 tầng đa ngôn ngữ + `queryAllDeep`, `findLogicalElement`, `isSendReady`, `runHealthCheck`.
- **`popup.html` / `popup.css` / `popup.js`:** Giao diện 3 tab tiếng Việt, tương tác qua `chrome.storage.local` + messages.

### 7.2. Quy tắc Single-Writer (Chống xung đột ghi `chrome.storage.local`)
- **Khi `runtime.isRunning === false`:** `popup.js` được phép ghi `settings`, `queue` (thêm/xóa prompt), reset `stopSignal`.
- **Khi `runtime.isRunning === true`:**
  - **Chỉ duy nhất `content.js` tại tab có `tabId === runtime.ownerTabId`** được phép ghi vào `queue` và `runtime`.
  - **`popup.js` chỉ ĐỌC** (`chrome.storage.local.get` + `chrome.storage.onChanged`). Khi người dùng bấm nút **Stop**, `popup.js` gửi message `STOP_QUEUE` tới `content.js` **đồng thời ghi riêng** vào top-level key `stopSignal: { requested: true, ts: Date.now() }` — tuyệt đối không ghi đè `queue` hay `runtime`.
  - **`background.js` không ghi `queue`/`runtime` khi tab `ownerTabId` còn sống.** Ngoại lệ duy nhất: trong sự kiện `chrome.tabs.onRemoved` khi chính `ownerTabId` bị đóng (`content.js` đã chết hẳn), `background.js` đặt `runtime.isRunning = false`, `runtime.ownerTabId = null`, `runtime.lastStopReason = "E_NO_GEMINI_TAB"`, chuyển prompt đang `running` sang `error` và giữ nguyên các prompt còn lại là `pending` (BR-14).

### 7.3. Tại sao KHÔNG dùng `chrome.alarms` ở v0.1
1. **Reload tự nạp `content.js` nhanh hơn:** Khi trang Gemini reload/chuyển hướng về `/app`, trình duyệt tự nạp lại `content.js` tại `document_idle` trong `< 1 giây` — nhanh và chính xác hơn chu kỳ tối thiểu 30 giây của `chrome.alarms` trên MV3.
2. **Bảo toàn quyền tối thiểu:** Dùng `chrome.alarms` bắt buộc thêm quyền `"alarms"` vào `manifest.json` và mang bản chất đánh thức tiến trình nền, vi phạm nguyên tắc quyền tối thiểu (`["storage", "downloads"]`) và phạm vi "không chạy nền" của v0.1.

## 8. `extension/manifest.json`
```json
{
  "manifest_version": 3,
  "name": "Gemini Auto Image (Personal)",
  "version": "0.1.0",
  "description": "Tu dong tao anh hang loat tren Gemini - Cuc bo, bao mat.",
  "permissions": ["storage", "downloads"],
  "host_permissions": ["https://gemini.google.com/*"],
  "background": {
    "service_worker": "background.js"
  },
  "content_scripts": [
    {
      "matches": ["https://gemini.google.com/*"],
      "js": ["utils.js", "selectors.js", "content.js"],
      "run_at": "document_idle"
    }
  ],
  "action": {
    "default_popup": "popup.html",
    "default_title": "Gemini Auto Image"
  },
  "icons": {
    "16": "icons/icon16.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  }
}
```
- **Thứ tự nạp `utils.js`:**
  - `content_scripts`: `["utils.js", "selectors.js", "content.js"]` (bắt buộc đúng thứ tự).
  - `popup.html`: `<script src="utils.js"></script>` đặt trước `<script src="popup.js"></script>`.
  - `background.js`: gọi `importScripts('utils.js');` ở dòng đầu tiên.

## 9. DATA MODEL (`chrome.storage.local` — đúng 6 keys)
```json
{
  "settings": {
    "delayMinSec": 5,
    "delayMaxSec": 10,
    "maxRetries": 3,
    "chatMode": "new_chat",
    "renameFile": true,
    "saveFolder": "gemini-auto",
    "aspectRatio": "auto",
    "imageQuality": "auto",
    "language": "vi"
  },
  "queue": [
    {
      "id": "p_1735000000000_1",
      "index": 1,
      "prompt": "A cozy cabin in the snow",
      "status": "pending",
      "retryCount": 0,
      "attemptKey": null,
      "phase": "IDLE",
      "submittedAt": null,
      "downloadedFilenames": [],
      "downloadedForAttempt": null,
      "errorCode": null,
      "errorMessage": null,
      "filename": null,
      "createdAt": 1735000000000
    }
  ],
  "runtime": {
    "isRunning": false,
    "ownerTabId": null,
    "currentPromptId": null,
    "startedAt": null,
    "lastActionAt": null,
    "stats": { "total": 0, "done": 0, "error": 0, "pending": 0 },
    "lastStopReason": null
  },
  "logs": [
    { "ts": 1735000000000, "level": "info", "message": "Health check passed" }
  ],
  "stopSignal": {
    "requested": false,
    "ts": null
  },
  "pendingTickets": [
    {
      "token": "gai_p_1735000000000_1_r0_1735000012345",
      "attemptKey": "p_1735000000000_1:r0",
      "promptId": "p_1735000000000_1",
      "mode": "NATIVE_BUTTON",
      "targetFilename": "001-A-cozy-cabin-in-the-snow.png",
      "saveFolder": "gemini-auto",
      "createdAt": 1735000012345,
      "expiresAt": 1735000032345
    }
  ]
}
```

**Ghi chú kiểu dữ liệu từng key:**
- `settings.chatMode`: `"new_chat"` | `"current_chat"`.
- `queue[].status`: `"pending"` | `"running"` | `"done"` | `"error"` | `"error_final"`.
- `queue[].attemptKey`: `null` hoặc `"${id}:r${retryCount}"`.
- `queue[].phase`: `"IDLE"` | `"NAVIGATING_NEW_CHAT"` | `"INPUT_READY"` | `"SUBMITTED"` | `"DOWNLOADING"` | `"DOWNLOADED"`.
- `queue[].submittedAt`: epoch ms ghi **ngay trước khi `.click()` nút Send**, mặc định `null`.
- `queue[].downloadedFilenames`: mảng tên file đã tải thành công cho prompt này (`string[]`).
- `queue[].downloadedForAttempt`: `null` hoặc `attemptKey` đã tải thành công (khóa idempotent chống tải trùng).
- `runtime.ownerTabId`: `number | null` — ID của tab Gemini duy nhất đang sở hữu vòng lặp.
- `runtime.lastActionAt`: `number | null` — epoch ms cập nhật ở mỗi bước chuyển `phase` (kiểm tra stale lock `> 180_000` ms).
- `logs`: tối đa **500** entry (cắt FIFO).
- `stopSignal`: tín hiệu dừng tách riêng cho Popup ghi khi `isRunning === true`.
- `pendingTickets[].mode`: `"BLOB_ANCHOR"` | `"NATIVE_BUTTON"`; `expiresAt = createdAt + 20_000` (TTL 20 giây).

## 10. MESSAGE PROTOCOL (đúng 11 message types)
| Message `type` | Hướng | Payload chính | Phản hồi / Ghi chú |
| :--- | :--- | :--- | :--- |
| `PING_GEMINI_TAB` | Popup → Content | `{}` | Trả `STATUS_RESPONSE` báo tab Gemini sẵn sàng |
| `HEALTH_CHECK` | Popup → Content | `{}` | Chạy `runHealthCheck()`, trả `{ type: 'STATUS_RESPONSE', ok, missingKeys, details }` |
| `START_QUEUE` | Popup → Content | `{}` | Khởi chạy vòng lặp trên tab hiện tại (nếu chưa chạy) |
| `STOP_QUEUE` | Popup → Content | `{}` | Bật cờ `isAborted = true` dừng vòng lặp ngay (< 1s) |
| `STATUS_RESPONSE` | Content → Popup | `{ ok, isRunning, missingKeys, errorCode, message }` | Phản hồi trạng thái đồng bộ cho Popup |
| `GET_TAB_ID` | Content → Background | `{}` | Background đọc `sender.tab?.id` và trả `{ tabId }` |
| `DOWNLOAD_IMAGE` | Content → Background | `{ url, promptId, attemptKey, baseFilename, index, saveFolder, renameFile }` | `url` là `https://...` hoặc `data:image/...` (≤ 1.4MB gốc); Background kiểm tra dedup, gọi `resolveUniqueFilename`, tải file và trả `DOWNLOAD_RESULT` |
| `UPDATE_BADGE` | Content → Background | `{ text, color }` | Cập nhật badge trên icon extension |
| `DOWNLOAD_RESULT` | Background → Content | `{ ok, finalFilename, deduplicated, errorCode, error }` | `deduplicated: true` nếu `promptId`/`attemptKey` đã tải trước đó (không tải lặp) |
| `PREPARE_BLOB_DOWNLOAD` | Content → Background | `{ token, attemptKey, promptId, baseFilename, index, saveFolder, renameFile }` | Background tính `targetFilename` duy nhất qua `resolveUniqueFilename`, ghi ticket `mode: 'BLOB_ANCHOR'` vào **RAM + `pendingTickets` (storage)** TTL 20s rồi mới trả `{ ok, token, targetFilename, deduplicated }` |
| `EXPECT_NATIVE_DOWNLOAD` | Content → Background | `{ token, attemptKey, promptId, baseFilename, index, saveFolder, renameFile }` | Background tính `targetFilename` duy nhất qua `resolveUniqueFilename`, ghi ticket `mode: 'NATIVE_BUTTON'` vào **RAM + `pendingTickets` (storage)** TTL 20s rồi mới trả `{ ok, token, targetFilename, deduplicated }` |

## 11. CHI TIẾT TRIỂN KHAI TỪNG MODULE

### 11.1. `extension/utils.js` (Classic Script + CommonJS fallback)
- Bắt buộc chứa đủ 6 thành phần trong `globalThis.GeminiUtils`:
  1. `QUOTA_PATTERNS` (mảng `RegExp` EN + VI).
  2. `RATE_LIMIT_PATTERNS` (mảng `RegExp` EN + VI).
  3. `parsePrompts(rawText)`: bỏ BOM `\uFEFF`, chuẩn hóa CRLF/LF, tách bằng `/\r?\n[ \t]*\r?\n/`, trim từng block, loại bỏ block rỗng, giữ nguyên xuống dòng đơn bên trong prompt.
  4. `sanitizeFilename(prompt, index)`: chuẩn hóa NFD, bỏ dấu thanh, `đ/Đ → d/D`, thay cụm ký tự ngoài `[a-zA-Z0-9]+` bằng `-`, cắt `-` ở rìa, tối đa 40 ký tự, cắt `-` rìa phải sau khi slice, rỗng → `prompt`, format `${String(index).padStart(3, '0')}-${clean}.png`.
  5. `transitionPromptState(item, eventType, payload, settings)`: hàm thuần cập nhật state machine (`START`, `SUCCESS`, `ERROR`, `QUOTA_EXCEEDED`, `USER_STOP`), tính `retryCount`, `backoffMs = 3000 * Math.pow(2, retryCount - 1)`, phân biệt `error` vs `error_final` theo `settings.maxRetries`, không tăng `retryCount` khi `QUOTA_EXCEEDED`.
  6. `detectResponseErrorType(text, quotaPatterns = QUOTA_PATTERNS, rateLimitPatterns = RATE_LIMIT_PATTERNS)`: trả về `'E_QUOTA_EXCEEDED' | 'E_RATE_LIMITED' | null`.

**Khung bắt buộc của `extension/utils.js`:**
```javascript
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

  function parsePrompts(rawText) { /* ... */ }
  function sanitizeFilename(prompt, index) { /* ... */ }
  function transitionPromptState(item, eventType, payload, settings) { /* ... */ }
  function detectResponseErrorType(text, quotaPatterns = QUOTA_PATTERNS, rateLimitPatterns = RATE_LIMIT_PATTERNS) { /* ... */ }

  const GeminiUtils = {
    QUOTA_PATTERNS,
    RATE_LIMIT_PATTERNS,
    parsePrompts,
    sanitizeFilename,
    transitionPromptState,
    detectResponseErrorType
  };

  root.GeminiUtils = GeminiUtils;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = GeminiUtils;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
```

### 11.2. `extension/selectors.js` (Chiến lược 3 tầng đa ngôn ngữ + Selector DOM thật đã xác thực)

> **Trạng thái xác thực (2026-12-24):** Toàn bộ selector bên dưới đã được trích xuất và xác thực 100% từ HTML thực tế của `gemini.google.com` (giao diện `lm-input-redesign` + `ia-redesign lr26` + `luminous-layout`). Không còn Blocker `TODO` chờ khảo sát.

#### A. Chiến lược Selector 3 tầng không phụ thuộc ngôn ngữ (Issue 6)
1. **Tầng 1 — Cấu trúc DOM & Custom Element (bất biến mọi ngôn ngữ):** tên thẻ Angular (`input-area-v2`, `rich-textarea`, `bard-sidenav`, `gem-nav-list-item`, `model-response`, `generated-image`, `single-image`, `message-actions`, `model-response-disclaimers`) và quan hệ cha-con/anh-em.
2. **Tầng 2 — Thuộc tính kỹ thuật nội bộ:** `role="textbox"`, `data-test-id` (`textarea-wrapper`, `send-button-container`, `thumb-up-button`, `thumb-down-button`, `regenerate-button`, `uploaded-img`), `data-mat-icon-name` / `fonticon` (`arrow_upward`, `gemini_chat`, `more_horiz`), `href="/app"`.
3. **Tầng 3 — Deep Open-Shadow-DOM & Fallback Regex đa ngôn ngữ:** duyệt đệ quy `el.shadowRoot` (open Shadow DOM) và khớp regex `aria-label` / `mattooltip` / `title` đa ngôn ngữ (EN/VI).

#### B. 6 phát hiện DOM thực tế BẮT BUỘC tuân thủ
1. **Ô nhập (`inputBox`):** Bên trong `<rich-textarea>` có **2 thẻ `contenteditable="true"`** nằm cạnh nhau: `div.ql-editor[role="textbox"]` (ô nhập thật) và `div.ql-clipboard[tabindex="-1"]` (ô đệm ẩn của Quill). Selector **bắt buộc** kèm `[role="textbox"]:not(.ql-clipboard)` để không bao giờ gõ nhầm vào `.ql-clipboard`.
2. **Nút Send (`sendButton`) & Hành vi ẩn khi ô nhập rỗng (`composerActionArea`):** Nằm tại `[data-test-id="send-button-container"] > gem-icon-button.send-button.submit > button` với icon `<mat-icon data-mat-icon-name="arrow_upward" fonticon="arrow_upward">` (không còn icon `send` cũ; class `.send-button` nằm ở `<gem-icon-button>`, không nằm ở `<button>`). Khi ô nhập rỗng, Angular gỡ/ẩn `[data-test-id="send-button-container"]` (`*ngIf` `ng-star-inserted`) và chỉ hiện `<speech-dictation-mic-button>` trong `.input-buttons-wrapper-bottom.persistent-mic`. Vì vậy **`runHealthCheck()`**: nếu `inputBox` đang có chữ thì kiểm tra `sendButton`; nếu `inputBox` đang rỗng thì kiểm tra `composerActionArea` (`input-area-v2 .input-buttons-wrapper-bottom`) để không khóa nhầm nút Run trên trang mới mở.
3. **Nút New Chat (`newChatButton`):** Là thẻ `<a mat-list-item href="/app">` trong `bard-sidenav .top-action-list gem-nav-list-item`, chứa `<mat-icon data-mat-icon-name="gemini_chat" fonticon="gemini_chat">` (không còn `edit_square` hay `[data-test-id="new-chat-button"]` cũ). Bắt buộc loại trừ danh sách lịch sử `[data-test-id="all-conversations"]` / `[data-test-id="conversation"]` (các hội thoại cũ có `href="/app/<id>"`).
4. **Khung chat (`chatContainer`):** Bắt buộc **loại trừ `bard-sidenav`** vì bên trong `<bard-sidenav>` cũng có một thẻ `<infinite-scroller>` cuộn lịch sử chat! Ưu tiên `chat-window`, `main`, `[role="main"]`, `.conversation-container` (có thể fallback về tổ tiên của `input-area-v2` ngoài `bard-sidenav` để hoạt động cả ở màn hình chào `is-zero-state` `/app` chưa có `.conversation-container`).
5. **Ảnh kết quả (`resultImage`) & Dấu hiệu trả lời xong (`responseComplete`):**
   - Mỗi lượt hội thoại nằm trong `div.conversation-container` gồm `<user-query>`, `<model-response>`, và `<model-response-disclaimers>`. Trong `<user-query>` có thể chứa ảnh do người dùng upload (`img[data-test-id="uploaded-img"]` từ `lh3.googleusercontent.com/gg/...`) → **chỉ quét ảnh kết quả bên trong `<model-response>`**, tuyệt đối không quét `<user-query>`.
   - Ảnh AI tạo trên giao diện hiện tại render dạng **`blob:https://gemini.google.com/<uuid>`** tại đường dẫn: `model-response generated-image single-image button.image-button img.image.loaded` (lúc đang tải có `generated-image .loader`, khi xong thẻ `<img>` có class `loaded`).
   - Khi `<model-response>` hoàn tất: xuất hiện `.response-footer.complete` và thanh `<message-actions>` chứa `[data-test-id="thumb-up-button"]`, `[data-test-id="thumb-down-button"]`, `[data-test-id="regenerate-button"]`, đồng thời `.markdown` và `.model-response-label-announcer` có `aria-busy="false"`.
6. **Nút Download ảnh gốc (`downloadButton` & `imageOverflowMenuButton`):** Trên `luminous-layout`, thanh nổi `.generated-image-controls` trên ảnh chỉ hiển thị `<edit-button>` và menu 3 chấm `<generated-image-overflow-menu> button` (`data-mat-icon-name="more_horiz"`, `aria-label="Lựa chọn khác"`). Nút tải ảnh nằm trong menu CDK overlay (`.cdk-overlay-container [role="menu"]`) mở ra sau khi click nút 3 chấm đó (hoặc nút download trực tiếp ở một số layout khác).

#### C. Cấu hình `GEMINI_SELECTORS` chính thức (đã xác thực)
```javascript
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
  chatContainer: [
    'chat-window',
    'main',
    '[role="main"]',
    '.conversation-container'
  ],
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
  quotaAlertContainer: [
    'model-response-disclaimers',
    '[role="alert"]',
    'mat-snack-bar-container'
  ]
};

const SELECTOR_FALLBACK_REGEX = {
  sendAria: /\b(send|submit)\b|gửi tin nhắn|gửi/i,
  stopAria: /\bstop\b|dừng|ngừng/i,
  newChatAria: /new chat|cuộc trò chuyện mới|đoạn chat mới/i,
  downloadAria: /download|tải xuống|tải hình ảnh|full size|kích thước đầy đủ/i
};
```
- **Lưu ý lọc bắt buộc:**
  - `newChatButton`: loại trừ mọi phần tử có `.closest('[data-test-id="all-conversations"], .chat-history-list')`.
  - `chatContainer`: loại trừ mọi phần tử có `.closest('bard-sidenav')`.
  - `resultImage`, `downloadButton`, `imageOverflowMenuButton`: chỉ tìm bên trong `lastResponseEl` (`model-response` cuối cùng), **không** tìm trong `user-query`.
  - `cdkMenuDownloadItem`: tìm bên trong `.cdk-overlay-container [role="menu"]` sau khi click mở `imageOverflowMenuButton`.
  - `quotaAlertContainer`: kết hợp `.innerText` của `lastResponseEl` + anh em `model-response-disclaimers` trong cùng `.conversation-container` + `[role="alert"]` / `mat-snack-bar-container`; **tuyệt đối không** quét `user-query`.

#### D. API bắt buộc export vào `globalThis.GeminiSelectors`
- `queryAllDeep(selector, root = document)`: trả mảng tất cả phần tử khớp, duyệt xuyên qua open `shadowRoot`.
- `findLogicalElement(key, root = document)`: tìm theo khóa logic (`inputBox`, `composerActionArea`, `sendButton`, `newChatButton`, `chatContainer`, `responseTurn`, `responseComplete`, `resultImage`, `downloadButton`, `imageOverflowMenuButton`, `cdkMenuDownloadItem`, `quotaAlertContainer`) kèm lọc loại trừ & regex fallback ở mục C. Trả `{ el, matchedBy, key }`.
- `isSendReady(btn)`: kiểm tra đủ 4 trạng thái: `btn && btn.isConnected && btn.getBoundingClientRect().width > 0 && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && !isStopButton(btn)`.
- `runHealthCheck()`: kiểm tra bắt buộc `inputBox`, `newChatButton`, `chatContainer`, và **có điều kiện cho nút gửi**: nếu `inputBox` đang có text thì kiểm tra `sendButton`; nếu `inputBox` đang rỗng thì kiểm tra `composerActionArea` (tránh báo lỗi giả khi Angular ẩn `sendButton` lúc chưa nhập chữ). Trả `{ ok: boolean, missingKeys: string[], details: Record<string, object> }`. Khi thiếu phần tử, log **bắt buộc ghi rõ tên khóa logic bị thiếu** (ví dụ: `[ERROR] [E_SELECTOR_MISSING] Không tìm thấy phần tử logic: "sendButton"...`).

#### E. Script DevTools Console kiểm chứng nhanh (dùng chẩn đoán khi Google đổi UI sau này)
```javascript
(() => {
  const queryAllDeep = (selector, root = document) => {
    const out = [...root.querySelectorAll(selector)];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.shadowRoot) out.push(...queryAllDeep(selector, node.shadowRoot));
    }
    return out;
  };

  const firstMatch = (selectors, root = document, filterFn = () => true) => {
    for (const sel of selectors) {
      const found = queryAllDeep(sel, root).find(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && filterFn(el);
      });
      if (found) return { el: found, matchedBy: sel };
    }
    return { el: null, matchedBy: null };
  };

  const input = firstMatch([
    'input-area-v2 [data-test-id="textarea-wrapper"] rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
    'rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
    'rich-textarea div[contenteditable="true"][role="textbox"]:not(.ql-clipboard)',
    'input-area-v2 div[contenteditable="true"][role="textbox"]:not(.ql-clipboard)'
  ]);

  const hasText = Boolean(input.el?.innerText.trim());
  const actionArea = firstMatch([
    'input-area-v2 .input-buttons-wrapper-bottom',
    'input-area-v2 [data-test-id="send-button-container"]',
    'input-area-v2 speech-dictation-mic-button'
  ]);
  const send = firstMatch([
    'input-area-v2 [data-test-id="send-button-container"] button',
    'input-area-v2 gem-icon-button.send-button.submit button',
    'input-area-v2 gem-icon-button.send-button button',
    'input-area-v2 button:has(mat-icon[data-mat-icon-name="arrow_upward"])',
    'input-area-v2 button:has(mat-icon[fonticon="arrow_upward"])'
  ]);
  const sendReady = Boolean(
    send.el && !send.el.disabled && send.el.getAttribute('aria-disabled') !== 'true' &&
    !/\bstop\b|dừng|ngừng/i.test(send.el.getAttribute('aria-label') || '')
  );

  const newChat = firstMatch([
    'bard-sidenav gem-nav-list-item a[href="/app"]:has(mat-icon[data-mat-icon-name="gemini_chat"])',
    'bard-sidenav .top-action-list a[href="/app"]',
    'bard-sidenav a[href="/app"]:not([data-test-id="conversation"] a)',
    'a[href="/app"]:has(mat-icon[fonticon="gemini_chat"])'
  ], document, el => !el.closest('[data-test-id="all-conversations"], .chat-history-list'));

  const container = firstMatch(
    ['chat-window', 'main', '[role="main"]', '.conversation-container'],
    document,
    el => !el.closest('bard-sidenav')
  );

  const turns = queryAllDeep('model-response');
  const lastTurn = turns.at(-1) || null;
  const img = lastTurn ? firstMatch([
    'generated-image single-image img.image.loaded',
    'generated-image single-image img.image',
    '.generated-images img[src^="blob:"]',
    'img[src^="blob:"]:not([data-test-id="uploaded-img"])'
  ], lastTurn) : { el: null, matchedBy: null };
  const overflow = lastTurn ? firstMatch([
    'generated-image generated-image-overflow-menu button',
    'generated-image .generated-image-controls button:has(mat-icon[data-mat-icon-name="more_horiz"])'
  ], lastTurn) : { el: null, matchedBy: null };
  const complete = lastTurn ? firstMatch([
    '.response-footer.complete',
    'message-actions [data-test-id="thumb-up-button"]',
    'message-actions [data-test-id="regenerate-button"]'
  ], lastTurn) : { el: null, matchedBy: null };

  console.table({
    inputBox:           { found: !!input.el, hasText, selector: input.matchedBy },
    composerActionArea: { found: !!actionArea.el, selector: actionArea.matchedBy },
    sendButton:         { found: !!send.el, readyToClick: sendReady, selector: send.matchedBy },
    newChatButton:      { found: !!newChat.el, selector: newChat.matchedBy },
    chatContainer:      { found: !!container.el, tag: container.el?.tagName, selector: container.matchedBy },
    lastModelResponse:  { found: !!lastTurn, totalTurns: turns.length, complete: !!complete.el },
    resultImage:        { found: !!img.el, w: img.el?.naturalWidth, srcType: img.el?.src?.slice(0, 20), selector: img.matchedBy },
    imageOverflowMenu:  { found: !!overflow.el, selector: overflow.matchedBy }
  });
})();
```

### 11.3. `extension/content.js` (Vòng lặp chính, Idempotent Resume, Visual Detection & Tải ảnh 4 bậc)

#### A. Idempotent Reconciliation khi `content.js` khởi động lại (`document_idle`)
Khi thấy `runtime.isRunning === true`:
1. Gửi `GET_TAB_ID` tới `background.js`. Nếu `myTabId !== runtime.ownerTabId` → **thoát ngay** (không can thiệp tab khác).
2. Kiểm tra `stopSignal.requested === true` hoặc stale lock (`Date.now() - runtime.lastActionAt > 180_000`) → đặt `runtime.isRunning = false`, dừng an toàn, không tự chạy lại.
3. Dựa vào `phase` của `currentPromptId`:
   - `phase === 'NAVIGATING_NEW_CHAT'` và `submittedAt === null`: trang reload là do vừa bấm New Chat, chưa gửi prompt → **tiếp tục điền prompt và gửi (0% double-send)**.
   - `phase === 'SUBMITTED'` (`submittedAt !== null`) và `downloadedFilenames.length === 0`: **tuyệt đối không tự gửi lại ngay**. Kiểm tra `<model-response>` cuối trên DOM hiện tại: nếu có ảnh hợp lệ thì tải và hoàn tất; nếu trang đã về `/app` trắng mất lượt trả lời thì ghi nhận lỗi `E_PAGE_RELOADED_AFTER_SUBMIT`, tăng `retryCount` (nếu còn lượt) rồi mới retry có kiểm soát.
   - `phase === 'DOWNLOADED'` hoặc `downloadedFilenames.length > 0`: **không tải lại (0% double-download)**, chuyển prompt sang `done`, nghỉ `delayMinSec..delayMaxSec` rồi qua prompt kế.

#### B. Thực thi từng prompt
1. Thiết lập `attemptKey = "${prompt.id}:r${prompt.retryCount}"`. Ghi `phase = 'NAVIGATING_NEW_CHAT'`, `runtime.lastActionAt = Date.now()`.
2. Nếu `settings.chatMode === 'new_chat'`, click New Chat (ưu tiên nút SPA router trước `a[href="/app"]`), chờ ô nhập sạch.
3. Ghi `phase = 'INPUT_READY'`. Điền prompt vào `inputBox`:
   - Xóa sạch nội dung cũ trước khi điền.
   - Nếu `settings.aspectRatio !== 'auto'`, nối `\n(Aspect ratio: ${settings.aspectRatio})` vào cuối prompt gửi đi (không làm bẩn prompt gốc trong queue).
   - Chèn text an toàn cho editor nhiều dòng (tránh `insertText` làm Quill hiểu nhầm `\n` là phím Enter gửi sớm; sau khi chèn bắt buộc bắn `el.dispatchEvent(new InputEvent('input', { bubbles: true }))`).
4. Ghi lại `baselineTurnCount = queryAllDeep('model-response').length`.
5. Ghi `submittedAt = Date.now()`, `phase = 'SUBMITTED'`, `runtime.lastActionAt = Date.now()` **ngay trước** khi `.click()` nút Send (sau khi `isSendReady(sendBtn) === true`).
6. Theo dõi DOM (`MutationObserver` + polling kiểm tra hủy mỗi `200ms`) tối đa `90_000ms`:
   - **Dừng khẩn cấp:** nếu `isAborted === true` hoặc `stopSignal.requested === true` → thoát ngay (`E_USER_STOPPED`, < 1s).
   - **Quét lỗi:** chỉ đọc `<model-response>` mới (`index >= baselineTurnCount`, lấy phần tử cuối) + thẻ anh em `<model-response-disclaimers>` trong cùng `.conversation-container` + `[role="alert"]` / `mat-snack-bar-container` (**tuyệt đối không** quét `<user-query>`). Khớp `QUOTA_PATTERNS` → `E_QUOTA_EXCEEDED` (dừng ngay, trả prompt về `pending`, không tính retry). Khớp `RATE_LIMIT_PATTERNS` → `E_RATE_LIMITED` (retry + backoff).
   - **Phát hiện ảnh mới (`detectVisualAsset(lastResponseEl)`):** chỉ chấp nhận `<model-response>` có `index >= baselineTurnCount` (loại trừ `img[data-test-id="uploaded-img"]` của `<user-query>`) và chọn phần tử hợp lệ **đầu tiên** (`validVisuals[0]`) theo thứ tự ưu tiên loại:
     1. `type: 'img'`: ưu tiên `generated-image single-image img.image.loaded` (hoặc `img` hợp lệ có `img.complete && img.naturalWidth >= 256 && img.naturalHeight >= 256`, không phải avatar `!/\/a(-|\/)/.test(src)`).
     2. `type: 'canvas'`: `canvas.width >= 256 && canvas.height >= 256` (có nội dung pixel không trong suốt hoàn toàn).
     3. `type: 'css-bg'`: custom element hoặc `div` kích thước `>= 256px` có `background-image` khớp `blob:` hoặc `googleusercontent.com`.
     4. `type: 'native-download-only'`: có khối media + nút Download gốc (hoặc `imageOverflowMenuButton`) trong `<model-response>` cuối.
   - **Phản hồi kết thúc không có ảnh:** dựa trên DOM thật đã xác thực — khi xuất hiện `.response-footer.complete` hoặc `message-actions [data-test-id="thumb-up-button"]` / `[data-test-id="regenerate-button"]` **VÀ** không còn `[aria-busy="true"]` trong `lastResponseEl`, sau khoảng đệm ngắn (ví dụ 800ms) mà vẫn không có visual asset & không khớp regex lỗi → trả ngay `E_NO_IMAGE_RETURNED` (không chờ hết 90s).
   - **Timeout 90s:** trả `E_IMAGE_TIMEOUT` (retry).

#### C. Nguyên tắc sống còn với `blob:` URL & Thứ tự ưu tiên tải ảnh 4 bậc (Issue 3 + Phản biện 3)
- **Nguyên tắc bắt buộc:** Với nguồn `blob:`, phải `fetch(blobUrl)` ngay lập tức trong `content.js` để giữ đối tượng `Blob` trong RAM ngay khi ảnh render xong, **trước khi** chuyển trạng thái hoặc mở New Chat (vì SPA sẽ revoke `blob:` URL cũ).
- **Giới hạn kỹ thuật Chromium MV3 cần nhớ:** `chrome.runtime.sendMessage` cho phép tối đa ~64 MiB, nhưng `chrome.downloads.download({ url: dataUrl })` bị chặn bởi `url::kMaxURLChars = 2 MiB` (khoảng an toàn ảnh gốc **≤ 1.4 MB**). MV3 Service Worker không có `URL.createObjectURL()`.

**Thứ tự ưu tiên tải ảnh 4 bậc:**
1. **Bậc 1 — URL HTTPS `https://*.googleusercontent.com/...`:** Gửi thẳng URL sang `background.js` qua `DOWNLOAD_IMAGE` để `chrome.downloads.download({ url })` tải bằng cookie/network stack của Chrome (0 KB overhead Base64, không vướng giới hạn 2 MiB, không hỏi quyền tải nhiều file).
2. **Bậc 2 — `blob:` hoặc `<canvas>` có `blob.size <= 1.4 MB`:** Đọc `Blob` thành `dataUrl` → gửi `DOWNLOAD_IMAGE`. Nếu `canvas.toBlob()` / `toDataURL()` văng `SecurityError` (tainted canvas) → nhảy thẳng sang **Bậc 3**.
3. **Bậc 3 — `blob:` lớn (`1.4 MB < size <= 15 MB`), tainted canvas, hoặc `native-download-only`:** Quy trình 2 bước trên `luminous-layout`:
   - **(1) Nếu có `downloadButton` trực tiếp** trong `lastResponseEl`: gửi `EXPECT_NATIVE_DOWNLOAD` (đợi `background.js` ghi xong ticket vào RAM + `storage.local`) → `.click()` nút Download gốc.
   - **(2) Nếu không có nút trực tiếp nhưng có `imageOverflowMenuButton`** (`generated-image-overflow-menu button`): bấm mở menu → chờ tối đa `800ms` tìm `cdkMenuDownloadItem` trong `.cdk-overlay-container [role="menu"]` → nếu thấy thì gửi `EXPECT_NATIVE_DOWNLOAD` rồi `.click()` item đó; nếu không thấy thì đóng menu (`Escape` hoặc click ngoài) và chuyển sang **Bậc 4**.
4. **Bậc 4 — Không tìm thấy nút Download gốc và `1.4 MB < blob.size <= 15 MB`:** Tạo `safeBlobUrl = URL.createObjectURL(blob)` do `content.js` quản lý → gửi `PREPARE_BLOB_DOWNLOAD` (đợi ticket lưu xong) → click `<a href={safeBlobUrl} download={token}>` → đợi kết quả xong rồi gọi `URL.revokeObjectURL(safeBlobUrl)`.
   - *Lưu ý README cho người dùng:* Ở Bậc 4, từ ảnh thứ 2 trở đi Chrome sẽ hiện popup **"Allow gemini.google.com to download multiple files automatically?"** (cơ chế Automatic Downloads gate, không phải CSP) — người dùng cần bấm **Allow** 1 lần.
   - **Ngưỡng bảo vệ cứng:** Nếu `blob.size > 15 MB` → không đọc vào RAM, trả lỗi có kiểm soát `E_DOWNLOAD_FAIL` (`"Image size exceeds 15MB safety limit"`).

#### D. 3 lớp chống tải trùng khi Retry (Issue 8)
1. **Cô lập theo `baselineTurnCount`:** Chỉ chấp nhận ảnh nằm trong `<model-response>` có `index >= baselineTurnCount`.
2. **Khóa idempotent `downloadedForAttempt`:** Ngay khi `DOWNLOAD_RESULT { ok: true }` trả về, ghi cứng `downloadedForAttempt = attemptKey`, `phase = 'DOWNLOADED'`, cập nhật `downloadedFilenames` và chuyển prompt sang `done`.
3. **Chữ ký ảnh (`seenImageSignatures`):** `Set` chữ ký trong phiên (`src` chuẩn hóa hoặc `${w}x${h}:${byteSize}`) để bỏ qua ảnh trùng chữ ký trong cùng cuộc hội thoại.

### 11.4. `extension/background.js` (Download, `resolveUniqueFilename`, Dual-Store Ticket & Tab Cleanup)

#### A. Chống phụ thuộc RAM của Service Worker
- Vì Service Worker MV3 bị kill sau ~30s nghỉ, **không được** dùng biến `Map` trên RAM làm nguồn sự thật duy nhất để chống trùng giữa các prompt.
- Trước khi tải trong `DOWNLOAD_IMAGE` / `PREPARE_BLOB_DOWNLOAD` / `EXPECT_NATIVE_DOWNLOAD`, `background.js` bắt buộc đọc `queue` từ `chrome.storage.local`: nếu prompt đó đã có `downloadedForAttempt === attemptKey` hoặc `downloadedFilenames.length > 0` (cho cùng `promptId` ở chế độ 1 ảnh/prompt v0.1) → trả ngay `DOWNLOAD_RESULT { ok: true, finalFilename: existing, deduplicated: true }` mà không tải lại.

#### B. `resolveUniqueFilename(saveFolder, baseName)` — Đúng BR-10 (`-1`, `-2`)
- Tập hợp tên đã dùng từ: (1) `queue[].downloadedFilenames` / `queue[].filename` trong `chrome.storage.local` + (2) truy vấn `chrome.downloads.search` cho các file đã tải trong `saveFolder`.
- Nếu `baseName` (ví dụ `001-a-cat.png`) chưa tồn tại → trả nguyên `001-a-cat.png`.
- Nếu đã tồn tại → thử tuần tự `001-a-cat-1.png`, `001-a-cat-2.png`, ... đến khi chưa trùng.
- Vẫn truyền `conflictAction: 'uniquify'` vào `chrome.downloads.download` / `suggest()` như chốt bảo hiểm cuối cùng của hệ điều hành.

#### C. Quy tắc CỨNG cho `chrome.downloads.onDeterminingFilename` (Dual-Store Ticket — Bổ sung Phản biện 2)
> **CẤM TUYỆT ĐỐI:** Không bao giờ viết `chrome.downloads.onDeterminingFilename.addListener(async (item, suggest) => { ... })`. Hàm `async` trả về `Promise` (không phải boolean `true` nguyên thủy), khiến Chrome hủy hiệu lực `suggest()`.

Cơ chế **Dual-Store Ticket (`ramTickets` + `pendingTickets` trong `chrome.storage.local`, TTL 20s):**
1. Khi nhận `PREPARE_BLOB_DOWNLOAD` hoặc `EXPECT_NATIVE_DOWNLOAD`: `background.js` tạo ticket `{ token, attemptKey, promptId, mode, targetFilename, saveFolder, createdAt, expiresAt: createdAt + 20000 }`, ghi vào **cả `ramTickets` (RAM) lẫn `pendingTickets` (`chrome.storage.local`)** trước khi gửi phản hồi cho `content.js`.
2. Khi `chrome.downloads.onDeterminingFilename.addListener((item, suggest) => { ... })` bắn ra:
   - **Điều kiện match an toàn (chống gợi ý nhầm file người dùng tự tải cùng lúc):** chỉ match ticket còn hạn (`Date.now() <= ticket.expiresAt`) khi:
     - `mode === 'BLOB_ANCHOR'`: `item.filename` hoặc `item.url` chứa `token` (và URL dạng `blob:https://gemini.google.com/`).
     - `mode === 'NATIVE_BUTTON'`: URL/referrer xuất phát từ `gemini.google.com` hoặc `googleusercontent.com` (và chưa bị consume).
   - **Fast path (RAM hit):** Tìm thấy ticket khớp trong `ramTickets` → đánh dấu consumed & xóa khỏi `ramTickets`, kích hoạt xóa ngầm khỏi `pendingTickets` trong storage, gọi **đồng bộ** `suggest({ filename: `${ticket.saveFolder}/${ticket.targetFilename}`, conflictAction: 'uniquify' })`, **KHÔNG `return true`**.
   - **Slow path (RAM miss — SW vừa thức dậy giữa lúc chờ):** Đọc bất đồng bộ:
     ```javascript
     chrome.storage.local.get('pendingTickets').then(({ pendingTickets = [] }) => {
       const matched = findMatchingTicket(pendingTickets, item, Date.now());
       if (matched) {
         // Xóa ticket đã tiêu thụ khỏi storage + ghi nhận downloadId
         suggest({ filename: `${matched.saveFolder}/${matched.targetFilename}`, conflictAction: 'uniquify' });
       } else {
         suggest(); // BẮT BUỘC gọi không đối số để không làm kẹt lượt tải thường của user
       }
     });
     return true; // BẮT BUỘC trả về true đồng bộ ở nhánh slow path
     ```
3. **Dọn dẹp khi hoàn tất:** Trong `chrome.downloads.onChanged`, khi `delta.state?.current === 'complete'` hoặc `'interrupted'`, xóa ticket tương ứng khỏi **cả `ramTickets` lẫn `pendingTickets` trong `chrome.storage.local`**, đồng thời dọn các ticket đã quá hạn `expiresAt` và báo `DOWNLOAD_RESULT` về tab `ownerTabId`.

#### D. Xử lý đóng tab (`BR-14`)
- Lắng nghe `chrome.tabs.onRemoved.addListener(tabId => ...)`: nếu `tabId === runtime.ownerTabId` và `runtime.isRunning === true`, cập nhật `runtime.isRunning = false`, `runtime.ownerTabId = null`, `runtime.lastStopReason = 'E_NO_GEMINI_TAB'`, đổi prompt đang `running` sang `error` (`errorCode: 'E_NO_GEMINI_TAB'`), giữ nguyên các prompt còn lại là `pending`.

### 11.5. `extension/popup.html`, `popup.css`, `popup.js`
- **Tab 1 — Điều khiển:** Banner trạng thái (`Đang chạy: X/Y | Chờ: Z | Lỗi: W | Đã tạo: K ảnh`); textarea nhập prompt (hướng dẫn phân tách bằng dòng trống); nút Upload `.txt` (hỗ trợ UTF-8 & BOM); danh sách hàng đợi (số thứ tự, badge trạng thái, 40 ký tự đầu); các nút `Run` / `Stop` / `Clear` / `Kiểm tra kết nối`.
- **Tab 2 — Cài đặt:** Delay min/max (giây), Max retries (1–10), Chat mode (`new_chat`/`current_chat`), Aspect ratio (`auto`/tỷ lệ), Thư mục lưu (`gemini-auto`), Toggle đổi tên tự động, nút Lưu / Reset mặc định.
- **Tab 3 — Debug Logs:** Hiển thị tối đa 500 log có timestamp + mức độ, auto-scroll, Copy log, Clear log, empty state.
- **Validation & Single-Writer:**
  - `Run` disabled khi queue rỗng, `runtime.isRunning === true`, hoặc `HEALTH_CHECK` lỗi.
  - `Stop` chỉ enable khi `runtime.isRunning === true`.
  - Khi bấm `Run`: gọi `HEALTH_CHECK` → đạt `ok: true` mới ghi `stopSignal: { requested: false, ts: null }`, `runtime.ownerTabId` (từ tab Gemini active) và gửi `START_QUEUE`.
  - Khi `runtime.isRunning === true`: khóa các thao tác sửa/xóa queue; cập nhật UI hoàn toàn qua `chrome.storage.onChanged`. Khi bấm `Stop`: ghi riêng `stopSignal: { requested: true, ts: Date.now() }` và gửi `STOP_QUEUE`.

## 12. ERROR CODES (đúng 11 mã lỗi)
| Mã lỗi | Nguyên nhân | Hành động |
| :--- | :--- | :--- |
| `E_NO_GEMINI_TAB` | Chưa mở tab Gemini hoặc tab `ownerTabId` bị đóng giữa chừng | Báo mở tab / Dừng theo BR-14 (`error` cho prompt hiện tại, còn lại `pending`) |
| `E_SELECTOR_MISSING` | Gemini đổi UI / health check thiếu selector logic | Ghi rõ tên khóa logic thiếu (`sendButton`...), dừng |
| `E_INPUT_FAIL` | Không điền được prompt vào ô nhập | Thử fallback điền text; thất bại → retry/error |
| `E_SEND_FAIL` | Nút Send disabled hoặc đổi cấu trúc | Retry |
| `E_QUOTA_EXCEEDED` | Hết quota ngày gói Free | Dừng ngay, không tăng `retryCount`, prompt về `pending` |
| `E_RATE_LIMITED` | Bị giới hạn tần suất tạm thời | Retry + backoff nhân đôi |
| `E_IMAGE_TIMEOUT` | 90s không có ảnh & không khớp regex lỗi | Retry |
| `E_DOWNLOAD_FAIL` | Lỗi tải file hoặc dung lượng `> 15 MB` | Ghi log chi tiết, đánh dấu lỗi |
| `E_USER_STOPPED` | Người dùng bấm Stop | Dừng ngay (< 1s) |
| `E_PAGE_RELOADED_AFTER_SUBMIT` | Trang reload sau khi đã bấm Send mà mất phản hồi trên DOM | Không auto double-send; ghi nhận lỗi lần thử rồi xét retry theo cấu hình |
| `E_NO_IMAGE_RETURNED` | Gemini đã trả lời xong nhưng chỉ có văn bản / từ chối vẽ | Không chờ 90s, đánh dấu ngay lỗi để xử lý nhanh |

## 13. TEST PLAN

### 13.1. Security Audit (Chạy tự động qua Self-Audit Script ở `AGENT-BRIEF.md`)
- `extension/manifest.json` chỉ có `["storage", "downloads"]` và `["https://gemini.google.com/*"]`.
- `extension/*.js` không có `export`/`import` ES Module, không có `eval(`, `new Function(`, `chrome.debugger`, `chrome.alarms`, không có `onDeterminingFilename.addListener(async`.
- Không có `package.json`, `node_modules`, bundler, TS, framework; tổng dung lượng `extension/` < 200KB.
- DevTools Network khi chạy extension không có request tới domain lạ ngoài hệ sinh thái Google/Gemini.

### 13.2. Lớp A — Unit Tests: `node tests/run-unit-tests.mjs` (thuần Node `node:assert/strict`, không npm)
1. **Parse Prompt (`parsePrompts`):** UTF-8 có BOM `\uFEFF`, CRLF `\r\n\r\n`, LF `\n\n`, dòng trống chứa spaces/tabs, prompt nhiều dòng nội bộ giữ nguyên là 1 prompt, nhiều dòng trống liên tiếp không tạo prompt rỗng.
2. **Sanitize Filename (`sanitizeFilename`):** tiếng Việt đầy đủ dấu + `đ/Đ`, Unicode NFD vs NFC cho kết quả giống hệt, ký tự cấm OS (`/\:*?"<>|`), cắt đúng 40 ký tự không dư dấu `-` ở cuối, prompt toàn emoji → `001-prompt.png`.
3. **State Machine (`transitionPromptState`):** `pending → running → done`; `running → error` backoff `3000 → 6000 → 12000ms` và sang `error_final` sau `maxRetries`; `E_QUOTA_EXCEEDED` trả về `pending` và **không tăng `retryCount`**.
4. **Quota & Rate Limit Regex (`detectResponseErrorType`):** positive EN/VI khớp đúng câu thật; negative test văn bản thường (ví dụ `"Here is an image of a cozy cabin in the settings of winter"`) **không** báo nhầm hết quota.

### 13.3. Lớp B — Mock DOM Harness: `tests/mock-gemini.html` (mở trực tiếp bằng Chrome)
Trang HTML tĩnh mô phỏng cấu trúc DOM Gemini (`<rich-textarea><div contenteditable="true" role="textbox">`, nút Send chỉ enabled khi có chữ, nút New Chat, `<model-response>`) với **4 kịch bản giả lập**:
1. **Thành công:** trả ảnh `<img>` / `<canvas>` sau 1.5s.
2. **Hết Quota:** trả câu lỗi quota EN/VI sau 1s → xác nhận dừng ngay, không retry.
3. **Trả text không ảnh:** trả văn bản thường và hiện thanh action → xác nhận bắt `E_NO_IMAGE_RETURNED` ngay, không chờ 90s.
4. **Treo timeout / Stop khẩn:** treo không trả ảnh → kiểm tra backoff retry → `error_final`, và bấm Stop dừng `< 200ms`.

### 13.4. Functional Test Cases (`TC-01` → `TC-12`)
- `TC-01`: 3 prompt → đủ 3 ảnh `001-`, `002-`, `003-`.
- `TC-02`: Upload `.txt` UTF-8 BOM 5 prompt → parse đúng 5.
- `TC-03`: Chưa mở tab Gemini → `E_NO_GEMINI_TAB`.
- `TC-04`: Selector sai → `E_SELECTOR_MISSING` kèm đúng tên khóa logic thiếu.
- `TC-05`: Stop giữa chừng → dừng `< 1s`.
- `TC-06`: Đóng popup → `content.js` vẫn chạy tiếp, mở lại thấy tiến độ live.
- `TC-07`: Hết quota → dừng ngay, prompt hiện tại & sau giữ `pending`, `retryCount` không tăng.
- `TC-08`: Lỗi timeout → retry backoff 3s/6s/12s → `error_final` → chạy tiếp prompt sau.
- `TC-09`: Tiếng Việt có dấu → tên file bỏ dấu chuẩn.
- `TC-10`: Trùng tên file cơ sở → `resolveUniqueFilename` tạo `-1`, `-2` (không phải `(1)`).
- `TC-11`: Reload trang khi `phase === 'NAVIGATING_NEW_CHAT'` → tiếp tục gửi; khi `phase === 'SUBMITTED'` → không auto double-send; khi `phase === 'DOWNLOADED'` → không double-download.
- `TC-12`: Đóng tab Gemini `ownerTabId` giữa chừng → `background.js` reset `isRunning = false`, prompt đang chạy về `error`, còn lại `pending`.

## 14. LỘ TRÌNH 6 PHASE (`P1` → `P6`) & RỦI RO
- **P1:** Khung repo 2 tầng + `extension/manifest.json` + icons placeholder.
- **P2:** `extension/utils.js` + `extension/selectors.js` (dùng trực tiếp bộ selector thật đã xác thực ở Mục 11.2) + `tests/run-unit-tests.mjs`.
- **P3:** `extension/background.js` (Download, `resolveUniqueFilename`, Dual-Store Ticket, `onRemoved`).
- **P4:** `extension/content.js` + `tests/mock-gemini.html` (mô phỏng đúng cấu trúc DOM thật ở Mục 11.2, test đủ 4 kịch bản mock).
- **P5:** `extension/popup.html`, `popup.css`, `popup.js` (3 tab tiếng Việt, Single-Writer).
- **P6:** E2E test trực tiếp trên `gemini.google.com` với bộ selector đã xác thực ở Mục 11.2 + Security Self-Audit cuối.

**Rủi ro & giảm thiểu:**
- **DOM Gemini đổi / Shadow DOM:** Chiến lược 3 tầng + `queryAllDeep` + tập trung ở `selectors.js`.
- **SW kill 30s làm mất state/ticket:** Vòng lặp ở `content.js`; Dual-Store `pendingTickets` (RAM + storage) và đối chiếu `queue[]` trong storage.
- **Giới hạn 2 MiB `data:` URL của `chrome.downloads.download`:** Chiến lược tải 4 bậc (HTTPS URL trước, dataUrl chỉ `<= 1.4 MB`).
- **Chrome Automatic Downloads gate cho `<a download>`:** Ưu tiên nút Download gốc của Gemini trước `<a download>` và hướng dẫn bấm *Allow* 1 lần.
- **Tab ẩn bị Chrome throttle:** Giữ hướng dẫn để tab Gemini hiển thị trong v0.1.

---

# PHẦN III: PHỤ LỤC

## Phụ lục A — Case kỹ thuật (A–K)
- **A DOM:** A1 contenteditable ✅ | A2 open Shadow DOM ✅ | A3 Send 4 trạng thái ✅ | A4 Send đa ngôn ngữ ✅ | A5 prompt nhiều dòng ✅ | A6 chờ thinking / `E_NO_IMAGE_RETURNED` ✅.
- **B Kết quả:** B1 ảnh mới vs cũ (`baselineTurnCount`) ✅ | B2 `blob:` fetch ngay ✅ | B3 ảnh loading / lọc `>=256px` ✅ | B4 nhiều ảnh (`validVisuals[0]`) ✅ | B5 chất lượng ⚠️ (Gemini Web quyết định) | B6–B7 video ❌ | B8 watermark ❌ | B9 trùng retry (3 lớp) ✅.
- **C Chat:** C1 Current vs New ✅ | C2 last prompt New Chat ✅ | C3 tạo chat mới (SPA ưu tiên) ✅ | C4 reload/resume idempotent ✅.
- **D Queue:** D1 song song ❌ | D2 Range ⚠️ (v0.2) | D3 Stop tức thời ✅ | D4 persistence (`Single-Writer`) ✅ | D5 Run disabled ✅ | D6 đếm active ✅ | D7 scroll ✅.
- **E Lỗi:** E1 delay ✅ | E2 retry ✅ | E3 rate limit ✅ | E4 quota Free ✅ | E5 backoff ✅ | E6 phân biệt lỗi (11 mã) ✅ | E7 dừng khẩn ✅.
- **F Nền:** F1–F3 ❌ (ngoài phạm vi v0.1, không dùng `chrome.alarms`).
- **G Nhập:** G1 blank line ✅ | G2 txt UTF-8/BOM ✅ | G3 Excel/CSV ❌ | G4 file lớn ✅.
- **H Config:** H1 `chrome.storage.local` ✅ | H2 reset ✅ | H3 save ✅ | H4 i18n VI ✅ | H5 `resolveUniqueFilename` `-1/-2` ✅.
- **I Đa chế độ:** I1–I8 ❌.
- **J Log:** J1–J5 ✅.
- **K File:** K1–K5 ✅.

## Phụ lục B — Nghi vấn server extension tham chiếu
| ID | Dấu hiệu | Rủi ro |
| :--- | :--- | :--- |
| S1 | `watermark.kylenguyen.me` | Ảnh gửi ra server bên thứ ba |
| S2 | Sync settings mơ hồ | Prompt/cấu hình lên cloud |
| S3 | Report Bug | Gửi log/prompt kèm báo lỗi |
| S4 | Workflow editor | Prompt/ảnh lưu trên web app tác giả |
| S5 | Plan Banner / 10 prompts | Tài khoản & quota thương mại tác giả |
| S6 | Quyền `debugger` ẩn | Nguy hiểm, khó kiểm soát |
| S7 | Remote config selector | Rủi ro nếu domain tác giả bị chiếm |

- **Nguyên tắc bản tự viết:** Loại bỏ hoàn toàn S1–S7.
