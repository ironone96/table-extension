// Content script для страницы СПИСКА деклараций — keden.kgd.gov.kz
(function () {

const DETAIL_API      = "/api/v1/declaration/declarations/actual-declaration-by-id/";
const PRODUCTS_API    = "/api/v1/declaration/products/declaration/";
const PRODUCT_API     = "/api/v1/declaration/products/";
const LIST_PAGE_PATH  = "/declarations/journal";

// ─── Приём данных от MAIN-world перехватчика ────────────────────────────────

let lastListApiUrl = null;
let lastListHeaders = {};

window.addEventListener("keden-api-call", (e) => {
  lastListApiUrl = e.detail.url;
  lastListHeaders = e.detail.headers;
});

function findBearerToken() {
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i++) {
      const val = store.getItem(store.key(i)) ?? "";
      if (val.startsWith("eyJ") && val.split(".").length === 3) return val;
      try {
        const obj = JSON.parse(val);
        const t = obj?.access_token ?? obj?.token ?? obj?.accessToken ?? "";
        if (t.startsWith("eyJ")) return t;
      } catch { /* not JSON */ }
    }
  }
  return null;
}

function getXsrfToken() {
  const m = document.cookie.match(/XSRF-TOKEN=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function buildHeaders() {
  if (lastListHeaders?.Authorization) return lastListHeaders;
  const headers = { "Accept": "application/json" };
  const bearer = findBearerToken();
  if (bearer) headers["Authorization"] = `Bearer ${bearer}`;
  const xsrf = getXsrfToken();
  if (xsrf) headers["X-XSRF-TOKEN"] = xsrf;
  return headers;
}

// ─── Утилиты ─────────────────────────────────────────────────────────────────

async function apiFetch(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { credentials: "include", headers: buildHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

async function pMap(items, fn, concurrency = 5) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      try { results[i] = await fn(items[i], i); }
      catch { results[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getDate().toString().padStart(2,"0")}.${(d.getMonth()+1).toString().padStart(2,"0")}.${d.getFullYear()} ${d.getHours().toString().padStart(2,"0")}:${d.getMinutes().toString().padStart(2,"0")}`;
}

// ─── Получение товаров декларации ────────────────────────────────────────────

async function fetchProducts(declarationId) {
  // 1. Список порядковых номеров товаров
  const orders = await apiFetch(`${location.origin}${PRODUCTS_API}${declarationId}/index-orders`);
  if (!Array.isArray(orders) || orders.length === 0) return [];

  // 2. Детали каждого товара параллельно
  const products = await pMap(orders, (order) =>
    apiFetch(`${location.origin}${PRODUCT_API}${order.id}`)
  , 5);

  return products.filter(Boolean);
}

// ─── Сборщики строк ──────────────────────────────────────────────────────────

function buildVehicleString(singleDoc) {
  const va = singleDoc?.productsTransportation?.vehicleArrivalCustom;
  if (!va) return "";
  const qty = va.transportMeansQuantity ?? 0;
  const mains = (va.vehicles ?? []).filter(v => !v.mainVehicle);
  const parts = mains.map(v => {
    const nums = [v.vehRegNum, ...(v.trailers ?? []).map(t => t.vehRegNum)];
    return nums.filter(Boolean).join("/");
  });
  return `${qty}:${parts.join("; ")}`;
}

// Имя участника (person / legal / entrepreneur / нерезидент)
function partyName(p) {
  if (!p) return "";
  const person = p.person ?? p.nonResidentPerson ?? p.entrepreneur;
  const personName = person?.fullName
    ?? [person?.lastName, person?.firstName, person?.middleName].filter(Boolean).join(" ");
  const legal = p.legal ?? p.nonResidentLegal;
  const legalName = legal?.nameRu ?? legal?.name ?? legal?.shortNameRu ?? legal?.shortName;
  return (p.counteragentName || personName || legalName || "").trim();
}

// Графа 54: брокер (сотрудник таможенного представителя) или лицо, заполнившее ДТ
function getBroker(singleDoc) {
  if (!singleDoc) return { name: "", company: "" };
  return {
    name: partyName(singleDoc.fillerCustomRepresentative) || partyName(singleDoc.fillerDeclarant),
    company: partyName(singleDoc.customsRepresentativeLegal),
  };
}

function buildRow(item, singleDoc, products) {
  const dep = item.departureCountry;

  const productDesc = (products ?? [])
    .map((p, i) => `${i + 1}. ${p?.basicInformation?.tnvedVerboseDescription ?? ""}`)
    .join("\n");

  const broker = getBroker(singleDoc);

  return {
    "Рег. номер":         item.registrationNumber ?? "",
    "Отправитель":        item.consignorName ?? "",
    "Страна отправления": dep ? `${dep.letterCodeShort} ${dep.shortNameRu}` : "",
    "Получатель":         item.consigneeName ?? "",
    "Статус":             item.status?.nameRu ?? "",
    "Результат СУР":      item.hasSurRisk ? "Выявлен риск" : "Не выявлен риск",
    "Дата выпуска ДТ":    formatDate(item.releaseDateTime),
    "Дата регистрации":   formatDate(item.registeredDate),
    "Процедура":          item.customsProcedure?.code ?? "",
    "Таможенный пост":    item.customsPost?.nameRu ?? "",
    "Брокер (гр. 54)":          broker.name,
    "Таможенный представитель": broker.company,
    "Транспорт":          singleDoc ? buildVehicleString(singleDoc) : "",
    "Товары":             productDesc,
  };
}

// ─── Основная логика экспорта ─────────────────────────────────────────────────

async function exportAll(btn, limit) {
  const setStatus = (text) => { btn.textContent = text; };

  try {
    if (!lastListApiUrl) {
      setStatus("⚠️ Сначала дождитесь загрузки списка");
      setTimeout(() => resetBtn(btn), 3000);
      return;
    }

    const urlObj = new URL(lastListApiUrl, location.origin);
    urlObj.searchParams.delete("page");
    urlObj.searchParams.delete("size");
    if (!urlObj.searchParams.has("type")) urlObj.searchParams.set("type", "DT");
    const apiBase = urlObj.toString();

    // 1. Если лимит задан — берём одну страницу нужного размера
    setStatus("⏳ Получаем список...");
    let allItems;
    if (limit) {
      const page = await apiFetch(`${apiBase}&page=0&size=${limit}`);
      allItems = (page.content ?? []).slice(0, limit);
    } else {
      const firstPage = await apiFetch(`${apiBase}&page=0&size=50`);
      const totalPages = firstPage.totalPages ?? 1;
      allItems = [...(firstPage.content ?? [])];
      if (totalPages > 1) {
        setStatus(`⏳ Загружаем ${firstPage.totalElements} записей...`);
        const pageUrls = Array.from({ length: totalPages - 1 }, (_, i) =>
          `${apiBase}&page=${i + 1}&size=50`
        );
        const pages = await pMap(pageUrls, url => apiFetch(url), 5);
        for (const p of pages) if (p?.content) allItems = allItems.concat(p.content);
      }
    }

    const total = allItems.length;

    // 2. Транспорт (single-doc)
    let done = 0;
    const details = await pMap(allItems, async (item) => {
      const d = await apiFetch(`${location.origin}${DETAIL_API}${item.id}`);
      setStatus(`⏳ Транспорт ${++done}/${total}...`);
      return d;
    }, 5);

    // 3. Товары каждой декларации
    done = 0;
    const productsList = await pMap(allItems, async (item) => {
      const p = await fetchProducts(item.id);
      setStatus(`⏳ Товары ${++done}/${total}...`);
      return p;
    }, 3);

    // 4. Строим Excel — одна строка на товар
    const rows = allItems.map((item, i) => buildRow(item, details[i], productsList[i]));
    const headers = Object.keys(rows[0] ?? {});
    const wsData  = [headers, ...rows.map(r => headers.map(h => r[h] ?? ""))];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    ws["!cols"] = headers.map(h => ({ wch: Math.max(h.length + 2, h === "Товары" ? 60 : 18) }));
    // Включаем перенос строк для колонки "Товары"
    const tovaryColIdx = headers.indexOf("Товары");
    if (tovaryColIdx >= 0) {
      for (let r = 1; r <= rows.length; r++) {
        const cellRef = XLSX.utils.encode_cell({ r, c: tovaryColIdx });
        if (ws[cellRef]) ws[cellRef].s = { alignment: { wrapText: true } };
      }
    }
    XLSX.utils.book_append_sheet(wb, ws, "Декларации");
    XLSX.writeFile(wb, `DT_export_${new Date().toISOString().slice(0,10)}.xlsx`);

    setStatus(`✅ Выгружено ${total} деклараций`);
    setTimeout(() => resetBtn(btn), 3000);

  } catch (e) {
    console.error("[ExcelExporter]", e);
    setStatus("❌ Ошибка — см. консоль");
    setTimeout(() => resetBtn(btn), 3000);
  }
}

// ─── UI ───────────────────────────────────────────────────────────────────────

function resetBtn(btn) { btn.textContent = "⬇ Выгрузить Excel"; }

function createUI() {
  const wrap = document.createElement("div");
  wrap.id = "keden-excel-wrap";
  Object.assign(wrap.style, {
    position: "fixed",
    bottom: "24px",
    left: "24px",
    zIndex: "99999",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
    borderRadius: "6px",
    overflow: "hidden",
  });

  // Поле ввода лимита
  const input = document.createElement("input");
  input.type = "number";
  input.min = "1";
  input.placeholder = "Все";
  input.title = "Количество деклараций (пусто = все)";
  Object.assign(input.style, {
    width: "72px",
    padding: "10px 8px",
    border: "none",
    borderRight: "1px solid #155232",
    fontSize: "13px",
    outline: "none",
    background: "#e8f5e9",
    color: "#1d6f42",
    fontWeight: "600",
  });

  const btn = document.createElement("button");
  btn.id = "keden-list-excel-btn";
  resetBtn(btn);
  Object.assign(btn.style, {
    padding: "10px 18px",
    background: "#1d6f42",
    color: "white",
    border: "none",
    fontSize: "14px",
    fontWeight: "600",
    cursor: "pointer",
    whiteSpace: "nowrap",
  });
  btn.onmouseenter = () => { if (!btn.textContent.includes("⏳")) btn.style.background = "#155232"; };
  btn.onmouseleave = () => { btn.style.background = "#1d6f42"; };
  btn.onclick = () => {
    if (btn.textContent.includes("⏳")) return;
    const limit = parseInt(input.value) || 0;
    exportAll(btn, limit);
  };

  wrap.appendChild(input);
  wrap.appendChild(btn);
  return wrap;
}

function injectUI() {
  if (document.getElementById("keden-excel-wrap")) return;
  document.body.appendChild(createUI());
}

// ─── Инициализация ───────────────────────────────────────────────────────────

function isListPage() {
  return window.location.pathname.startsWith(LIST_PAGE_PATH);
}

function init() {
  if (!isListPage()) return;
  injectUI();
}

init();
let lastUrl = location.href;
new MutationObserver(() => {
  if (location.href !== lastUrl) { lastUrl = location.href; init(); }
}).observe(document.body, { childList: true, subtree: true });
})();
