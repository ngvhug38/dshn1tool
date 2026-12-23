/**
 * SMOKE TEST — index.html (Báo giá chi tiết + Báo giá tổng)
 * ============================================================
 * Chạy: npm test  (hoặc: node tests/smoke-test.js)
 *
 * Mục đích: đóng gói lại các bước kiểm tra đã làm THỦ CÔNG nhiều lần trong quá trình
 * sửa lỗi cho tool này (dò lỗi khi bấm đổi ngành/gói/năm, xuất PDF, gõ ký tự lạ vào ô nhập...)
 * thành 1 script chạy TỰ ĐỘNG mỗi khi có thay đổi — để bắt lỗi TRƯỚC khi khách hàng thấy,
 * thay vì chờ ai đó chụp ảnh báo lỗi rồi mới biết.
 *
 * Cách hoạt động: dựng index.html trong trình duyệt giả lập (jsdom), giả lập người dùng
 * bấm qua toàn bộ tổ hợp ngành × gói × năm, bấm nút xuất PDF (có giả lập html2canvas/jsPDF
 * để không cần trình duyệt thật), rồi kiểm tra không có lỗi JavaScript nào bắn ra.
 *
 * Nếu có bước nào FAIL, script thoát với exit code 1 — dùng trong CI (.github/workflows/ci.yml)
 * để CHẶN/CẢNH BÁO trước khi deploy nếu có lỗi.
 */

const { JSDOM } = require("jsdom");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const INDEX_PATH = path.join(ROOT, "index.html");

let failCount = 0;
let passCount = 0;

function ok(label) {
  passCount++;
  console.log("  \u2713 " + label);
}
function fail(label, detail) {
  failCount++;
  console.log("  \u2717 " + label + (detail ? "  \u2192 " + detail : ""));
}
function section(title) {
  console.log("\n=== " + title + " ===");
}

// -------------------------------------------------------------------------
// BƯỚC 0.5 — Chống lặp lại lỗi "color-mix() làm sập xuất PDF": html2canvas 1.4.1 (thư viện chụp
// ảnh để xuất PDF) chỉ hiểu 1 danh sách CỐ ĐỊNH các hàm màu CSS (rgb/rgba/hsl/hsla/#hex...) — bất kỳ
// hàm màu "hiện đại" nào khác (color-mix, oklch, oklab, lab, lch, color()...) đều khiến html2canvas
// ném lỗi "Attempting to parse an unsupported color function" và HỎNG TOÀN BỘ file PDF, nhưng lại
// KHÔNG hề gây lỗi gì trên màn hình web bình thường — nên rất dễ lọt qua mắt khi chỉ xem giao diện.
// Việc giả lập html2canvas ở các bước dưới (stub function trả thẳng canvas giả) không tự phát hiện
// được lỗi này vì không thực sự parse CSS — nên cần quét CSS bằng regex riêng ở đây.
function checkNoUnsupportedColorFunctions(html) {
  section('Không dùng hàm CSS màu mà html2canvas 1.4.1 chưa hỗ trợ (color-mix/oklch/oklab/lab/lch)');
  const styleBlocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const banned = ["color-mix(", "oklch(", "oklab(", "lch(", "color(display-p3", "color(srgb-linear"];
  let found = [];
  styleBlocks.forEach((css) => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    banned.forEach((fn) => {
      if (withoutComments.includes(fn)) found.push(fn.replace("(", ""));
    });
  });
  if (found.length === 0) ok("không có hàm màu nào ngoài danh sách hỗ trợ của html2canvas");
  else fail("phát hiện hàm màu KHÔNG được html2canvas hỗ trợ", [...new Set(found)].join(", ") + " — sẽ làm sập file PDF dù giao diện web vẫn hiện bình thường");
}

// -------------------------------------------------------------------------
// BƯỚC 0 — Cú pháp JS: mỗi khối <script> trong index.html phải parse được
// -------------------------------------------------------------------------
function checkInlineScriptSyntax(html) {
  section("Cú pháp JS (mỗi khối <script> phải hợp lệ)");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const tmpDir = fs.mkdtempSync("/tmp/kv-smoke-");
  scripts.forEach((src, i) => {
    const f = path.join(tmpDir, "s" + i + ".js");
    fs.writeFileSync(f, src, "utf8");
    try {
      execSync("node --check " + JSON.stringify(f), { stdio: "pipe" });
      ok("script #" + i + " cú pháp hợp lệ");
    } catch (e) {
      fail("script #" + i + " LỖI CÚ PHÁP", e.stderr ? e.stderr.toString().split("\n")[0] : String(e));
    }
  });
}

// -------------------------------------------------------------------------
// Dựng trang trong jsdom, trả về {window, document, errors}
// -------------------------------------------------------------------------
// Mặc định fetch("data/*.json") trả về ĐÚNG file CMS đang có trong repo, để test chạy với giá thật.
// opts.data: thay nội dung vài file, VD { hardware: {...} }; giá trị "fail" = tải lỗi, "hang" = không bao giờ tải xong.
// opts.now: giả lập thời điểm hiện tại (chuỗi ISO).
function readData(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "data", name + ".json"), "utf8"));
}
function fakeFetch(data) {
  return async (url) => {
    const m = /^data\/([\w-]+)\.json$/.exec(String(url));
    if (!m) throw new Error("no network in test env");
    const override = data[m[1]];
    if (override === "hang") return new Promise(() => {});
    const file = path.join(ROOT, "data", m[1] + ".json");
    if (override === "fail" || (!override && !fs.existsSync(file))) return { ok: false, status: 404 };
    const text = override ? JSON.stringify(override) : fs.readFileSync(file, "utf8");
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
  };
}
function bootPage(html, opts = {}) {
  const errors = [];
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "http://localhost/",
    pretendToBeVisual: true,
    // jsdom không có window.matchMedia (trình duyệt thật thì có) — giả lập trước khi script của
    // trang chạy, matches: false nghĩa là bố cục màn hình rộng (máy tính).
    beforeParse(window) {
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      });
      window.fetch = fakeFetch(opts.data || {});
      Object.defineProperty(window.HTMLImageElement.prototype, "complete", { value: true }); // jsdom không tải ảnh
      window.console.warn = () => {}; // dòng "dùng dữ liệu dự phòng" là hành vi bình thường, không phải lỗi
      window.onerror = (msg, src, line) => errors.push(msg + " (line " + line + ")");
      if (opts.now) {
        const fixed = Date.parse(opts.now);
        const RealDate = window.Date;
        window.Date = class extends RealDate {
          constructor(...a) { super(...(a.length ? a : [fixed])); }
          static now() { return fixed; }
        };
      }
    },
  });
  const { window } = dom;
  return { window, document: window.document, errors };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Từ khi thêm popup cảnh báo trước khi xuất (giống tool Báo giá chi tiết), bấm nút xuất PDF có thể
// mở popup xác nhận trước — bấm "Đồng ý" luôn nếu popup xuất hiện, để test không bị treo giữa chừng.
function clickExportAndConfirm(doc) {
  doc.getElementById("sqExportPdfBtn").click();
  const overlay = doc.getElementById("confirmOverlay");
  if (overlay && overlay.classList.contains("open")) {
    doc.getElementById("confirmModalOk").click();
  }
}

// -------------------------------------------------------------------------
// BƯỚC 1 — Tải trang: không có lỗi JS nào khi khởi động
// -------------------------------------------------------------------------
async function checkPageLoads(html) {
  section("Tải trang (không có lỗi JS lúc khởi động)");
  const { errors } = bootPage(html);
  await sleep(1000);
  if (errors.length === 0) ok("trang tải xong, không lỗi JS");
  else errors.forEach((e) => fail("lỗi lúc tải trang", e));
}

// -------------------------------------------------------------------------
// BƯỚC 2 — Báo giá chi tiết: quét mọi tổ hợp ngành × gói × năm
// -------------------------------------------------------------------------
async function sweepQuoteTool(html) {
  section("Báo giá chi tiết — quét toàn bộ ngành × gói × năm");
  const { document: doc, errors } = bootPage(html);
  await sleep(600);

  const industries = [...doc.querySelectorAll("#industryRadioGroup .radio-chip")];
  if (industries.length === 0) return fail("không tìm thấy nút chọn ngành (#industryRadioGroup)");

  let combos = 0;
  industries.forEach((chip) => {
    chip.click();
    const pkgCards = [...doc.querySelectorAll("#pkgOptions .pkg-card")];
    pkgCards.forEach((card) => {
      card.click();
      const pills = [...doc.querySelectorAll("#durationPills .pill")];
      pills.forEach((pill) => {
        const before = errors.length;
        pill.click();
        combos++;
        if (errors.length > before) {
          fail(
            "lỗi khi chọn [" + chip.textContent.trim() + " / " + card.querySelector(".title").textContent.trim() + " / " + pill.textContent.trim() + "]",
            errors[errors.length - 1]
          );
        }
      });
    });
  });
  if (errors.length === 0) ok("quét " + combos + " tổ hợp — không lỗi nào");
}

// -------------------------------------------------------------------------
// BƯỚC 3 — Báo giá tổng: quét ngành × gói × năm, kiểm tra gallery quà tặng có ảnh
// -------------------------------------------------------------------------
async function sweepSummaryTool(html) {
  section("Báo giá tổng — quét ngành × gói × năm + kiểm tra ảnh quà tặng");
  const { document: doc, errors } = bootPage(html);
  await sleep(600);
  doc.getElementById("gotoSummaryBtn").click();

  const industryBtns = [...doc.querySelectorAll("#sqIndustryGrid .sq-industry-btn")];
  if (industryBtns.length === 0) return fail("không tìm thấy nút chọn ngành trong Báo giá tổng");

  industryBtns.forEach((btn) => {
    const before = errors.length;
    btn.click();
    if (errors.length > before) fail("lỗi khi chọn ngành [" + btn.textContent.trim() + "]", errors[errors.length - 1]);
  });
  if (errors.length === 0) ok("quét " + industryBtns.length + " ngành — không lỗi nào");

  const priceInputs = doc.querySelectorAll("#sqTermBlocks .sq-price-input").length;
  if (priceInputs === 12) ok("đủ 12 ô giá (4 mốc năm × 3 gói)");
  else fail("thiếu ô giá", "tìm thấy " + priceInputs + "/12");

  const galleryItems = [...doc.querySelectorAll("#sqGiftGallery .sq-gift-item")];
  const missingImg = galleryItems.filter((el) => !el.querySelector("img"));
  if (galleryItems.length > 0 && missingImg.length === 0) ok("cả " + galleryItems.length + " ảnh quà tặng đều tra ra ảnh");
  else if (galleryItems.length === 0) fail("không tìm thấy mục nào trong gallery quà tặng");
  else missingImg.forEach((el) => fail("thiếu ảnh quà tặng", el.querySelector(".n").textContent));
}

// -------------------------------------------------------------------------
// BƯỚC 4 — Xuất PDF (Báo giá tổng): giả lập html2canvas/jsPDF, kiểm tra cơ chế DÀN TỪNG KHỐI
// (mỗi dòng/khối chụp ảnh riêng rồi tự xếp trang) — không khối nào bị đặt tràn ra ngoài trang,
// và header (dòng tiêu đề gói) tự lặp lại đúng ngay sau mỗi lần sang trang mới.
// -------------------------------------------------------------------------
async function checkPdfExportPagination(html) {
  section("Xuất PDF (Báo giá tổng) — dàn từng khối, không cắt đôi dòng nào");
  const { window, document: doc, errors } = bootPage(html);
  await sleep(600);
  doc.getElementById("gotoSummaryBtn").click();
  await sleep(200); // bảng so sánh tính năng tải xong mới được xuất

  // Chuyển sang ngành có bảng tính năng DÀI NHẤT (Lưu trú, đặt phòng — 22 dòng) để thử tải nặng thật sự.
  const industryBtns = [...doc.querySelectorAll("#sqIndustryGrid .sq-industry-btn")];
  if (industryBtns[3]) industryBtns[3].click();

  const pageW = 595.28,
    pageH = 841.89;
  let addImageCalls = [];
  let addPageCalls = 0;
  let html2canvasCalls = 0;
  // Mỗi khối thật có chiều cao khác nhau (dòng ngắn/dài, khối quà tặng...) — giả lập bằng chiều cao
  // "giả ngẫu nhiên nhưng xác định" theo thứ tự gọi, để kiểm tra thuật toán dàn trang với dữ liệu đa dạng.
  window.html2canvas = () => {
    html2canvasCalls++;
    const h = 60 + ((html2canvasCalls * 37) % 220); // dao động 60–280px, mô phỏng khối cao thấp khác nhau
    return Promise.resolve({ width: 1520, height: h * 2, toDataURL: () => "data:image/png;base64,AAAA" });
  };
  window.jspdf = {
    jsPDF: function () {
      return {
        internal: { pageSize: { getWidth: () => pageW, getHeight: () => pageH } },
        addImage: (data, fmt, x, y, w, h, alias, compression) => addImageCalls.push({ y, h, compression }),
        addPage: () => addPageCalls++,
        save: () => {},
      };
    },
  };

  clickExportAndConfirm(doc);
  await sleep(1500);

  if (html2canvasCalls > 10) ok("đã chụp ảnh riêng lẻ " + html2canvasCalls + " khối (mỗi dòng/khối 1 lần chụp, không gộp thành 1 ảnh dài)");
  else fail("số lần chụp ảnh bất thường", "chỉ " + html2canvasCalls + " lần — có thể đang gộp lại như cơ chế cũ");

  if (addImageCalls.every((c) => c.compression === "FAST")) ok("ảnh trong PDF được nén");
  else fail("ảnh trong PDF không nén — file sẽ nặng hàng chục MB");

  const overflow = addImageCalls.filter((c) => c.y + c.h > pageH + 0.5);
  if (overflow.length === 0) ok("không khối nào bị đặt tràn quá mép trang (không có khối nào bị cắt)");
  else fail("có " + overflow.length + " khối bị đặt tràn quá chiều cao trang", JSON.stringify(overflow[0]));

  if (addPageCalls > 0) ok("có sang trang khi nội dung dài (" + addPageCalls + " lần)");
  else fail("không thấy sang trang nào dù nội dung dài — nghi ngờ thuật toán dàn trang không hoạt động");

  if (errors.length === 0) ok("không có lỗi JS trong lúc xuất PDF");
  else errors.forEach((e) => fail("lỗi lúc xuất PDF", e));
}

// -------------------------------------------------------------------------
// BƯỚC 5 — Chống HTML Injection: gõ thẻ HTML vào ô Tên KH/Sale, kiểm tra đã escape
// -------------------------------------------------------------------------
async function checkXssEscaping(html) {
  section("Chống HTML Injection ở các ô nhập tay");
  const { window, document: doc, errors } = bootPage(html);
  await sleep(600);
  doc.getElementById("gotoSummaryBtn").click();
  await sleep(200); // bảng so sánh tính năng tải xong mới được xuất

  const XSS = "<img src=x onerror=alert(1)>";
  doc.getElementById("sqCustToggle").click();
  const custName = doc.getElementById("sqCustName");
  custName.value = XSS;
  custName.dispatchEvent(new window.Event("input"));
  const saleName = doc.getElementById("sqSaleName");
  saleName.value = XSS;
  saleName.dispatchEvent(new window.Event("input"));

  let captured = null;
  window.html2canvas = (el) => {
    if (!captured) captured = el.cloneNode(true);
    return Promise.resolve({ width: 10, height: 10, toDataURL: () => "data:image/png;base64," });
  };
  window.jspdf = {
    jsPDF: function () {
      return { internal: { pageSize: { getWidth: () => 595, getHeight: () => 841 } }, addImage: () => {}, addPage: () => {}, save: () => {} };
    },
  };
  clickExportAndConfirm(doc);
  await sleep(400);

  const outHtml = captured ? captured.outerHTML : "";
  const logo = /<img src="[^"]*logo[^"]*" class="q-logo-img"/;
  if (logo.test(outHtml) && /logo/.test(doc.getElementById("sqPvLogoImg").getAttribute("src"))) ok("báo giá tổng có logo (xem trước và PDF)");
  else fail("báo giá tổng bị mất logo");
  const stillLive = outHtml.includes("<img src=x onerror");
  const escaped = outHtml.includes("&lt;img");
  if (!stillLive && escaped) ok("nội dung gõ vào ô Tên KH/Sale đã được escape đúng khi xuất PDF");
  else fail("HTML INJECTION — thẻ HTML sống sót vào bản xuất PDF", "outerHTML chứa thẻ chưa escape");
  if (errors.length === 0) ok("không lỗi JS trong lúc test");
}

// -------------------------------------------------------------------------
// BƯỚC 6 — "Tặng tháng" không cho số âm
// -------------------------------------------------------------------------
async function checkNegativeMonthsClamp(html) {
  section('"Tặng tháng" không lưu số âm');
  const { window, document: doc } = bootPage(html);
  await sleep(600);
  doc.getElementById("gotoSummaryBtn").click();

  const monthsInp = doc.querySelector("#sqTermBlocks .sq-months-input");
  monthsInp.value = "-7";
  monthsInp.dispatchEvent(new window.Event("input"));
  doc.getElementById("sqTabPrice").click();
  const bodyText = doc.getElementById("sqPreviewBody").textContent;
  if (!bodyText.includes("Tặng -")) ok('không có "Tặng -X tháng" nào hiện ra trên bản xem trước');
  else fail("số âm bị lọt ra bản xem trước", bodyText.slice(bodyText.indexOf("Tặng -"), bodyText.indexOf("Tặng -") + 20));
}

// -------------------------------------------------------------------------
// BƯỚC 7 — Giá & quà phải đúng theo dữ liệu CMS (data/*.json), không bị sót từ lựa chọn trước
// -------------------------------------------------------------------------
const INDUSTRIES = ["retail", "fnb", "salon", "booking"]; // đúng thứ tự nút chọn ngành trên trang
const CORE_PKGS = ["hotro", "chuyennghiep", "caocap"];

function quotePage(html, opts) {
  const page = bootPage(html, opts);
  const { window, document: doc } = page;
  const digits = (t) => Number(String(t).replace(/[^0-9]/g, ""));
  return Object.assign(page, {
    industry: (k) => doc.querySelectorAll("#industryRadioGroup .radio-chip")[INDUSTRIES.indexOf(k)].click(),
    // chọn gói qua đúng thẻ trên trang (thứ tự thẻ = visiblePackageKeys)
    pkg: (k) => doc.querySelectorAll("#pkgOptions .pkg-card")[window.eval("visiblePackageKeys()").indexOf(k)].click(),
    year: (y) => [...doc.querySelectorAll("#durationPills .pill")].find((p) => p.textContent === y + " năm").click(),
    total: () => digits(doc.getElementById("pv_total").textContent),
    gifts: () => window.eval("JSON.stringify(getContractGiftItems().map(g => g.name))"),
    reset: () => { doc.getElementById("resetQuoteBtn").click(); doc.getElementById("confirmModalOk").click(); },
    dialog: () => (doc.getElementById("confirmOverlay").classList.contains("open") ? doc.getElementById("confirmModalBody").textContent : ""),
  });
}
function expectSame(label, problems, total) {
  if (problems.length === 0) ok(label + " (" + total + " trường hợp)");
  else fail(label, problems.length + "/" + total + " sai, VD: " + problems[0]);
}

async function checkPricesAndGifts(html) {
  section("Giá và quà đúng theo CMS, không sót từ ngành trước");
  const pricing = readData("pricing");
  const p = quotePage(html);
  await sleep(600);

  let bad = [], n = 0;
  const freshGifts = {};
  INDUSTRIES.forEach((ind) => {
    p.industry(ind);
    CORE_PKGS.forEach((pkg) => {
      p.pkg(pkg);
      pricing[ind][pkg].cacMucNam.forEach((m) => {
        p.year(m.soNam);
        const want = m.giaTron !== undefined ? m.giaTron : m.giaChiNhanh1;
        n++;
        if (p.total() !== want) bad.push([ind, pkg, m.soNam + " năm", p.total() + " thay vì " + want].join(" "));
        freshGifts[ind + pkg + m.soNam] = p.gifts(); // vừa chọn lại năm → quà được đề xuất mới
      });
    });
  });
  expectSame("tổng tiền khớp data/pricing.json", bad, n);

  bad = []; n = 0;
  // Một vòng đi qua đủ 12 cặp "ngành này → ngành kia", khỏi phải chọn lại từ đầu cho từng cặp
  const TOUR = [0, 1, 0, 2, 0, 3, 1, 2, 1, 3, 2, 3, 0].map((k) => INDUSTRIES[k]);
  CORE_PKGS.forEach((pkg) => [1, 2, 3, 5].forEach((y) => {
    p.industry(TOUR[0]); p.pkg(pkg); p.year(y);
    for (let k = 1; k < TOUR.length; k++) {
      p.industry(TOUR[k]);
      const want = freshGifts[TOUR[k] + pkg + y];
      n++;
      if (p.gifts() !== want) bad.push([TOUR[k - 1], "→", TOUR[k], pkg, y + " năm:", p.gifts(), "thay vì", want].join(" "));
    }
  }));
  expectSame("đổi ngành thì quà đổi theo", bad, n);

  bad = []; n = 0;
  const retail1 = pricing.retail.chuyennghiep.cacMucNam.find((m) => m.soNam === 1).giaChiNhanh1;
  INDUSTRIES.forEach((ind) => {
    p.industry(ind); p.pkg("caocap"); p.year(3); p.reset();
    n++;
    if (p.total() !== retail1) bad.push("sau ngành " + ind + ": " + p.total() + " thay vì " + retail1);
  });
  expectSame('"Báo giá mới" về đúng giá Bán lẻ', bad, n);
  p.errors.forEach((e) => fail("lỗi JS", e));
}

// -------------------------------------------------------------------------
// BƯỚC 8 — Dữ liệu CMS tải chậm/lỗi: không được âm thầm xuất báo giá bằng giá cũ
// -------------------------------------------------------------------------
async function checkDataFailures(html) {
  section("Dữ liệu giá tải chậm / lỗi");
  const names = ["packages", "pricing", "hardware", "promotions"];
  const pages = names.flatMap((name) => ["fail", "hang"].map((mode) => ({ name, mode, p: quotePage(html, { data: { [name]: mode } }) })));
  const good = quotePage(html);
  const all = quotePage(html, { data: Object.fromEntries(names.map((k) => [k, "fail"])) });
  const bannerOn = (p) => p.document.getElementById("kvDataBanner") && p.document.getElementById("kvDataBanner").style.display !== "none";
  // chờ hết lần thử lại (máy CI chậm thì có thể lâu hơn 1 giây)
  const failPages = pages.filter((x) => x.mode === "fail").map((x) => x.p).concat(all);
  for (let i = 0; i < 40 && !failPages.every(bannerOn); i++) await sleep(250);
  await sleep(100);

  const bad = [];
  pages.concat({ name: "tất cả", mode: "fail", p: all }).forEach(({ name, mode, p }) => {
    let exported = 0;
    p.window.doExportPdf = () => exported++;
    p.document.getElementById("exportPdfBtn").click();
    if (exported) bad.push(name + "/" + mode + ": xuất được mà không cảnh báo");
    if (mode === "fail" && !bannerOn(p)) bad.push(name + ": không hiện cảnh báo");
    if (mode === "fail" && !p.dialog().includes("CHƯA TẢI ĐƯỢC")) bad.push(name + ": không hỏi xác nhận trước khi xuất");
    if (mode === "hang" && p.dialog()) bad.push(name + ": đang tải mà vẫn cho xác nhận xuất");
    p.errors.forEach((e) => bad.push(name + "/" + mode + ": " + e));
  });
  expectSame("chặn hoặc cảnh báo khi thiếu dữ liệu", bad, pages.length + 1);
  if (all.document.getElementById("pv_tableBody").children.length) ok("mọi file lỗi thì trang vẫn hiện báo giá dự phòng");
  else fail("mọi file lỗi thì trang trống");
  if (!bannerOn(good)) ok("dữ liệu tải đủ thì không hiện cảnh báo");
  else fail("hiện cảnh báo dù dữ liệu tải đủ");
}

// -------------------------------------------------------------------------
// BƯỚC 9 — Đổi tên nhóm thiết bị trên CMS + ngày khuyến mãi theo giờ Việt Nam
// -------------------------------------------------------------------------
async function checkCmsEdgeCases(html) {
  section("Nhóm thiết bị trên CMS và ngày khuyến mãi");
  const hardware = readData("hardware");
  const oldName = hardware.danhMuc[0].nhom;
  hardware.danhMuc[0].nhom = "Nhóm đã đổi tên";
  const p = bootPage(html, { data: { hardware } });
  const promotions = Object.assign(readData("promotions"), { active: true, tuNgay: "2026-10-01", denNgay: "2026-12-31" });
  const at = (now) => bootPage(html, { data: { promotions }, now });
  const cases = [
    ["2026-10-01T00:30:00+07:00", true], ["2026-09-30T23:30:00+07:00", false],
    ["2026-12-31T23:30:00+07:00", true], ["2027-01-01T00:30:00+07:00", false],
  ].map(([now, want]) => ({ now, want, page: at(now) }));
  await sleep(600);

  const groups = JSON.parse(p.window.eval("JSON.stringify(Object.keys(HARDWARE))"));
  if (!groups.includes(oldName) && groups.includes("Nhóm đã đổi tên")) ok("đổi tên nhóm thiết bị thì nhóm cũ (giá cũ) biến mất");
  else fail("nhóm thiết bị cũ còn sót", groups.join(", "));

  const bad = cases.filter((c) => c.page.window.eval("isPromoActiveNow()") !== c.want).map((c) => c.now);
  expectSame("khuyến mãi bắt đầu/kết thúc đúng nửa đêm giờ Việt Nam", bad, cases.length);
}

// -------------------------------------------------------------------------
// BƯỚC 10 — Nút xuất không bao giờ bị treo, bấm đúp chỉ chạy 1 lần; file mẫu hợp đồng đủ và nhẹ
// -------------------------------------------------------------------------
async function checkExportButtons(html) {
  section("Nút xuất và file mẫu hợp đồng");
  const p = bootPage(html);
  await sleep(600);
  const btn = p.document.getElementById("exportPdfBtn");
  const label = btn.innerHTML;
  const idle = () => !btn.disabled && btn.innerHTML === label && !p.document.querySelector(".preview-exporting");

  await p.window.doExportPdf(); // chưa có thư viện nào
  if (idle() && p.document.getElementById("kv-toast")) ok("thiếu thư viện: báo lỗi, nút không bị treo");
  else fail("thiếu thư viện: nút bị treo hoặc không báo gì");

  let captures = 0;
  p.window.jspdf = {};
  p.window.html2canvas = () => { captures++; return Promise.reject(new Error("lỗi giả lập")); };
  p.window.console.error = () => {};
  await Promise.all([p.window.doExportPdf(), p.window.doExportPdf(), p.window.doExportPng()]);
  if (idle() && captures === 1) ok("bấm liên tiếp chỉ xuất 1 lần, lỗi xong nút trở lại bình thường");
  else fail("bấm liên tiếp / lỗi khi xuất", "chụp " + captures + " lần, nút " + (idle() ? "bình thường" : "bị treo"));

  const files = Object.values(JSON.parse(/TEMPLATE_URLS = (\{[^}]*\})/.exec(html)[1].replace(/(\w+):\s*'([^']*)',?/g, '"$1":"$2",').replace(/,\s*\}/, "}")));
  const bad = files.filter((f) => !fs.existsSync(path.join(ROOT, f)) || fs.statSync(path.join(ROOT, f)).size > 1024 * 1024);
  expectSame("file mẫu hợp đồng có đủ và dưới 1 MB", bad, files.length);

  const images = html.match(/images\/[\w-]+\.png/g) || [];
  expectSame("ảnh sản phẩm/logo có đủ file", images.filter((f) => !fs.existsSync(path.join(ROOT, f))), images.length);
  const cmsImages = JSON.parse(fs.readFileSync(path.join(ROOT, "data/hardware.json"), "utf8")).danhMuc.flatMap((g) => g.items).map((i) => i.image).filter((u) => /^\//.test(u || ""));
  expectSame("ảnh chọn trong CMS đều còn file", cmsImages.filter((f) => !fs.existsSync(path.join(ROOT, decodeURIComponent(f)))), cmsImages.length);
  if (!/data:image\/\w+;base64,/.test(html)) ok("index.html không nhúng ảnh base64");
  else fail("index.html có ảnh nhúng base64 — hãy để ảnh thành file trong images/");
}

// -------------------------------------------------------------------------
// MAIN
// -------------------------------------------------------------------------
(async () => {
  if (!fs.existsSync(INDEX_PATH)) {
    console.error("Không tìm thấy index.html ở gốc repo — dừng test.");
    process.exit(1);
  }
  const html = fs.readFileSync(INDEX_PATH, "utf8");

  const steps = {
    "cu-phap": () => { checkInlineScriptSyntax(html); checkNoUnsupportedColorFunctions(html); },
    "tai-trang": () => checkPageLoads(html),
    "bao-gia": () => sweepQuoteTool(html),
    "bao-gia-tong": async () => { await sweepSummaryTool(html); await checkNegativeMonthsClamp(html); },
    "xuat-pdf": async () => { await checkPdfExportPagination(html); await checkXssEscaping(html); },
    "gia-qua": () => checkPricesAndGifts(html),
    "tai-loi": () => checkDataFailures(html),
    "cms": () => checkCmsEdgeCases(html),
    "nut-xuat": () => checkExportButtons(html),
  };
  // Chạy lẻ vài phần khi cần: node tests/smoke-test.js gia-qua cms
  const only = process.argv.slice(2);
  const unknown = only.filter((k) => !steps[k]);
  if (unknown.length) {
    console.error("Không có phần test: " + unknown.join(", ") + ". Các phần: " + Object.keys(steps).join(", "));
    process.exit(1);
  }
  for (const k of only.length ? only : Object.keys(steps)) await steps[k]();

  console.log("\n============================================");
  console.log("KẾT QUẢ: " + passCount + " pass, " + failCount + " fail");
  console.log("============================================");
  process.exit(failCount > 0 ? 1 : 0);
})();
