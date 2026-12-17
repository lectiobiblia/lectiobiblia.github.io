/* Lectio · Bíblia de Estudo — app novo (vanilla JS, sem build).
   Texto: bolls.life ARC09. Estudo: função Supabase study-verse (streaming SSE).
   Tudo pessoal fica em localStorage; sem conta, sem login. */
"use strict";

/* Chave pública anon do projeto Supabase — a mesma já distribuída no app atual.
   É chave de cliente (role anon); a proteção real depende das regras do servidor. */
const SUPABASE_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InV0ZWZrc3J0b2preXRmaWZxeHJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYzNzkwODIsImV4cCI6MjA5MTk1NTA4Mn0.IAJTOzoH2MWN08RWJPO6VVIdLGeDI0-uMhPRCGUVD4c";
const STUDY_URL = "https://utefksrtojkytfifqxrb.supabase.co/functions/v1/study-verse";
const TEXT_URL = (bookNum, chapter) =>
  `https://bolls.life/get-chapter/ARC09/${bookNum}/${chapter}/`;
const TRANSLATION = "ARC";
const STUDY_TIMEOUT_MS = 30000;

const BOOKS = window.BOOKS;
const byAbbrev = Object.fromEntries(BOOKS.map((b) => [b.abbrev, b]));
const byNumber = Object.fromEntries(BOOKS.map((b) => [b.n, b]));

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ---------- armazenamento local ---------- */
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch {
      /* cota cheia: limpa caches de capítulo/estudo (recriáveis) e tenta de novo */
      try {
        Object.keys(localStorage)
          .filter((k) => k.startsWith("lectio_ch_") || k.startsWith("lectio_study_"))
          .forEach((k) => localStorage.removeItem(k));
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch { return false; }
    }
  },
  remove(key) { try { localStorage.removeItem(key); } catch {} },
};

const K = {
  prefs: "lectio_prefs_v1",
  position: "lectio_position_v1",
  recents: "lectio_recents_v1",
  highlights: "lectio_highlights_v1", // "abbrev:cap:ver" -> {color, text, ts}
  favorites: "lectio_favorites_v1",   // "abbrev:cap:ver" -> {text, ts}
  notes: "lectio_notes_v1",           // "abbrev:cap:ver" -> {note, text, ts}
  chapter: (abbrev, ch) => `lectio_ch_${abbrev}_${ch}`,
  study: (abbrev, ch, v, tab) => `lectio_study_${abbrev}_${ch}_${v}_${tab}`,
};

/* ---------- estado ---------- */
const prefs = Object.assign(
  { theme: "claro", fontSize: 19, lineHeight: "1.65", fontFamily: "serif", verseLines: false },
  store.get(K.prefs, {})
);
const state = {
  book: byAbbrev.jo,
  chapter: 3,
  verses: [],           // [{number, text, refs:[{label,book,chapter,verse}]}]
  selected: null,       // número do versículo selecionado
  studyTab: "explicacao",
  studyOpen: false,
  libraryFilter: "todos",
  navTestament: "NT",
  navBook: null,        // livro cuja grade de capítulos está aberta
  imageModel: "papel",
  loadSeq: 0,           // evita corrida entre cargas de capítulo
  studyAbort: null,
};
let highlights = store.get(K.highlights, {});
let favorites = store.get(K.favorites, {});
let notes = store.get(K.notes, {});

const verseKey = (abbrev, ch, v) => `${abbrev}:${ch}:${v}`;
const curKey = (v) => verseKey(state.book.abbrev, state.chapter, v);
const refOf = (book, ch, v) => `${book.name} ${ch}${v ? ":" + v : ""}`;
const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const esc = (s) => (s || "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => { el.hidden = true; }, 320);
  }, 2600);
}
function vibrate(ms = 12) { try { navigator.vibrate && navigator.vibrate(ms); } catch {} }

/* ---------- preferências: tema, fonte, entrelinha ---------- */
const FONT_STEPS = [16, 17, 18, 19, 20, 21.5, 23];
const THEME_COLORS = { claro: "#FAF6EE", leitura: "#F1E4C8", escuro: "#1C1917" };

function applyPrefs() {
  document.documentElement.dataset.theme = prefs.theme;
  const r = document.documentElement.style;
  r.setProperty("--read-size", prefs.fontSize + "px");
  r.setProperty("--read-lh", prefs.lineHeight);
  r.setProperty("--read-font", prefs.fontFamily === "sans"
    ? "'Inter',system-ui,sans-serif"
    : "'Source Serif 4',Georgia,serif");
  document.body.classList.toggle("verse-lines", !!prefs.verseLines);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[prefs.theme] || THEME_COLORS.claro);
  /* reflete nos controles da folha Aa */
  $$("#theme-cards .theme-card").forEach((c) =>
    c.setAttribute("aria-checked", String(c.dataset.themeChoice === prefs.theme)));
  const idx = FONT_STEPS.indexOf(prefs.fontSize);
  $("#font-size-value").textContent = String(prefs.fontSize).replace(".", ",");
  $("#font-size-fill").style.width = ((idx < 0 ? 3 : idx) / (FONT_STEPS.length - 1) * 100) + "%";
  $("#btn-font-minus").disabled = idx <= 0;
  $("#btn-font-plus").disabled = idx >= FONT_STEPS.length - 1;
  $$("#lh-segmented button").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.lh === String(prefs.lineHeight))));
  $$("#font-segmented button").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.font === prefs.fontFamily)));
  $("#toggle-verse-lines").checked = !!prefs.verseLines;
}
function savePrefs() { store.set(K.prefs, prefs); applyPrefs(); }

function wireAa() {
  $$("#theme-cards .theme-card").forEach((card) =>
    card.addEventListener("click", () => {
      prefs.theme = card.dataset.themeChoice;
      savePrefs(); vibrate(8);
    }));
  const stepFont = (dir) => {
    let idx = FONT_STEPS.indexOf(prefs.fontSize);
    if (idx < 0) idx = 3;
    idx = Math.min(FONT_STEPS.length - 1, Math.max(0, idx + dir));
    prefs.fontSize = FONT_STEPS[idx];
    savePrefs(); vibrate(8);
  };
  $("#btn-font-minus").addEventListener("click", () => stepFont(-1));
  $("#btn-font-plus").addEventListener("click", () => stepFont(1));
  $$("#lh-segmented button").forEach((b) =>
    b.addEventListener("click", () => { prefs.lineHeight = b.dataset.lh; savePrefs(); }));
  $$("#font-segmented button").forEach((b) =>
    b.addEventListener("click", () => { prefs.fontFamily = b.dataset.font; savePrefs(); }));
  $("#toggle-verse-lines").addEventListener("change", (e) => {
    prefs.verseLines = e.target.checked; savePrefs();
  });
}

/* ---------- folhas (sheets) ---------- */
let openSheetEl = null;
let lastFocus = null;
function openSheet(id) {
  closeSheets(true);
  const el = document.getElementById(id);
  lastFocus = document.activeElement;
  el.hidden = false;
  const scrim = $("#scrim");
  scrim.hidden = false;
  requestAnimationFrame(() => {
    scrim.classList.add("show");
    el.classList.add("show");
  });
  openSheetEl = el;
  const focusable = el.querySelector("input, textarea, button:not([data-close])");
  if (focusable && id === "sheet-nav") setTimeout(() => $("#nav-search").focus(), 380);
}
function closeSheets(instant = false) {
  const scrim = $("#scrim");
  scrim.classList.remove("show");
  $$(".sheet").forEach((el) => {
    if (el.hidden) return;
    el.classList.remove("show");
    if (instant) el.hidden = true;
    else setTimeout(() => { if (!el.classList.contains("show")) el.hidden = true; }, 400);
  });
  setTimeout(() => { if (!openSheetEl) scrim.hidden = true; }, instant ? 0 : 400);
  if (openSheetEl && !instant) {
    openSheetEl = null;
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  } else if (instant) {
    openSheetEl = null;
  }
  abortStudy();
}
function wireSheets() {
  $("#scrim").addEventListener("click", () => closeSheets());
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => closeSheets()));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openSheetEl) closeSheets();
  });
}

/* ---------- capítulo: carga, cache e render ---------- */
function cleanVerseText(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = (html || "").replace(/<sup>.*?<\/sup>/gi, "");
  return (tmp.textContent || "").replace(/\s+/g, " ").trim();
}
function parseCrossRefs(comment) {
  if (!comment) return [];
  const refs = [];
  const re = /<a[^>]*href=['"]\/ARC09\/(\d+)\/(\d+)\/(\d+)\/?['"][^>]*>(.*?)<\/a>/gi;
  let m;
  while ((m = re.exec(comment)) !== null) {
    const book = byNumber[Number(m[1])];
    if (!book) continue;
    const label = cleanVerseText(m[4]) || refOf(book, m[2], m[3]);
    refs.push({ label, book, chapter: Number(m[2]), verse: Number(m[3]) });
  }
  return refs;
}

async function fetchChapter(book, chapter) {
  const cached = store.get(K.chapter(book.abbrev, chapter), null);
  if (cached && Array.isArray(cached.verses) && cached.verses.length) return cached.verses;
  const res = await fetch(TEXT_URL(book.n, chapter));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) throw new Error("Capítulo vazio");
  const verses = data.map((v) => ({
    number: v.verse,
    text: cleanVerseText(v.text),
    refs: parseCrossRefs(v.comment),
  }));
  store.set(K.chapter(book.abbrev, chapter), { verses, ts: Date.now() });
  return verses;
}

function neighborChapter(book, chapter, dir) {
  const ch = chapter + dir;
  if (ch >= 1 && ch <= book.chapters) return { book, chapter: ch };
  const idx = BOOKS.indexOf(book) + dir;
  if (idx < 0 || idx >= BOOKS.length) return null;
  const b = BOOKS[idx];
  return { book: b, chapter: dir > 0 ? 1 : b.chapters };
}

function renderChapterChrome() {
  $("#ref-pill-main").textContent = refOf(state.book, state.chapter);
  $("#book-kicker").textContent =
    state.book.testament === "AT" ? "Antigo Testamento" : "Novo Testamento";
  $("#book-title").textContent = state.book.name;
  $("#chapter-label").textContent = `Capítulo ${state.chapter}`;
  $("#chapter-pos").textContent = `${state.chapter} / ${state.book.chapters}`;
  const prev = neighborChapter(state.book, state.chapter, -1);
  const next = neighborChapter(state.book, state.chapter, 1);
  $("#btn-prev").disabled = !prev;
  $("#btn-next").disabled = !next;
  $("#prev-label").textContent = prev ? refOf(prev.book, prev.chapter) : "Início";
  $("#next-label").textContent = next ? refOf(next.book, next.chapter) : "Fim";
  document.title = `${refOf(state.book, state.chapter)} · Lectio`;
}

function verseMarksHTML(v) {
  const key = curKey(v);
  let marks = "";
  if (favorites[key]) marks += `<span class="verse-mark" title="Favorito" aria-hidden="true">♥</span>`;
  if (notes[key]) marks += `<span class="verse-mark note-mark" title="Tem anotação" aria-hidden="true">✎</span>`;
  return marks;
}

function renderVerses() {
  const wrap = $("#verses");
  wrap.innerHTML = state.verses.map((v) => {
    const key = curKey(v.number);
    const hl = highlights[key] ? ` data-hl="${highlights[key].color}"` : "";
    const sel = state.selected === v.number ? " selected" : "";
    return `<span class="verse${sel}" data-verse="${v.number}"${hl} role="button" tabindex="0" aria-label="Versículo ${v.number}. Tocar para selecionar e estudar."><span class="verse-num" aria-hidden="true">${v.number}</span>${esc(v.text)}${verseMarksHTML(v.number)}</span> `;
  }).join("");
  wrap.querySelectorAll(".verse").forEach((el) => {
    el.addEventListener("click", () => selectVerse(Number(el.dataset.verse), true));
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectVerse(Number(el.dataset.verse), true);
      }
    });
  });
  $("#chapter-end").hidden = !state.verses.length;
}

async function goTo(book, chapter, verse = null, opts = {}) {
  state.book = book;
  state.chapter = Math.min(Math.max(1, chapter), book.chapters);
  state.selected = null;
  const seq = ++state.loadSeq;
  renderChapterChrome();
  $("#chapter-error").hidden = true;
  const cached = store.get(K.chapter(book.abbrev, state.chapter), null);
  if (!cached) {
    $("#verses").innerHTML = "";
    $("#chapter-end").hidden = true;
    $("#chapter-loading").hidden = false;
  }
  try {
    const verses = await fetchChapter(book, state.chapter);
    if (seq !== state.loadSeq) return;
    state.verses = verses;
    $("#chapter-loading").hidden = true;
    renderVerses();
    store.set(K.position, { abbrev: book.abbrev, chapter: state.chapter });
    pushRecent(book, state.chapter);
    if (verse) {
      selectVerse(verse, !!opts.openSheet);
      requestAnimationFrame(() => scrollToVerse(verse, true));
    } else if (!opts.keepScroll) {
      $("#reading").scrollTo({ top: 0, behavior: "instant" });
      updateProgress();
    }
  } catch (err) {
    if (seq !== state.loadSeq) return;
    $("#chapter-loading").hidden = true;
    $("#verses").innerHTML = "";
    $("#chapter-error").hidden = false;
  }
}

function scrollToVerse(v, flash = false) {
  const el = document.querySelector(`.verse[data-verse="${v}"]`);
  if (!el) return;
  const reading = $("#reading");
  const top = el.getBoundingClientRect().top - reading.getBoundingClientRect().top
    + reading.scrollTop - reading.clientHeight * 0.32;
  reading.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  if (flash) {
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  }
}

function pushRecent(book, chapter) {
  let recents = store.get(K.recents, []);
  recents = recents.filter((r) => !(r.abbrev === book.abbrev && r.chapter === chapter));
  recents.unshift({ abbrev: book.abbrev, chapter });
  store.set(K.recents, recents.slice(0, 8));
}

function updateProgress() {
  const r = $("#reading");
  const max = r.scrollHeight - r.clientHeight;
  const pct = max > 0 ? Math.min(100, (r.scrollTop / max) * 100) : 0;
  $("#progress-bar").style.width = pct + "%";
}

/* ---------- navegação: livros, capítulos, busca ---------- */
function findBook(query) {
  const q = norm(query).replace(/\./g, "").replace(/\s+/g, " ");
  if (!q) return null;
  const compact = q.replace(/\s/g, "");
  /* 1) abreviação exata primeiro ("jo" = João, não Jó), depois nome exato */
  for (const b of BOOKS) if (b.abbrev === compact) return b;
  for (const b of BOOKS) {
    if (norm(b.name) === q || norm(b.name).replace(/\s/g, "") === compact)
      return b;
  }
  /* 2) apelido exato */
  for (const b of BOOKS) {
    const aliases = (window.BOOK_ALIASES[b.abbrev] || []).map((a) => norm(a));
    if (aliases.includes(q) || aliases.map((a) => a.replace(/\s/g, "")).includes(compact))
      return b;
  }
  /* 3) prefixo do nome/apelido (ex.: "sal" → Salmos, "gen" → Gênesis) */
  if (compact.length >= 3) {
    for (const b of BOOKS) {
      const names = [norm(b.name).replace(/\s/g, ""), b.abbrev,
        ...(window.BOOK_ALIASES[b.abbrev] || []).map((a) => norm(a).replace(/\s/g, ""))];
      if (names.some((n) => n.startsWith(compact))) return b;
    }
  }
  return null;
}

/* "João 3:16", "jo 3 16", "Salmos 23", "1co 13", "romanos 8.28" */
function parseReference(input) {
  const raw = norm(input);
  const m = raw.match(/^([1-3]\s*)?([a-z]+)\s*(\d+)?(?:\s*[:.\s]\s*(\d+))?\s*$/);
  if (!m) return null;
  const bookQuery = ((m[1] || "").trim() + m[2]).trim();
  const book = findBook(bookQuery) || findBook(((m[1] || "") + " " + m[2]).trim());
  if (!book) return null;
  const chapter = m[3] ? Math.min(Math.max(1, Number(m[3])), book.chapters) : 1;
  const verse = m[4] ? Number(m[4]) : null;
  return { book, chapter, verse };
}

function renderRecents() {
  const recents = store.get(K.recents, [])
    .filter((r) => byAbbrev[r.abbrev])
    .filter((r) => !(r.abbrev === state.book.abbrev && r.chapter === state.chapter))
    .slice(0, 5);
  $("#nav-recents-wrap").hidden = !recents.length;
  $("#nav-recents").innerHTML = recents.map((r) =>
    `<button class="chip" data-abbrev="${r.abbrev}" data-chapter="${r.chapter}">${esc(refOf(byAbbrev[r.abbrev], r.chapter))}</button>`
  ).join("");
  $$("#nav-recents .chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      closeSheets();
      goTo(byAbbrev[chip.dataset.abbrev], Number(chip.dataset.chapter));
    }));
}

function renderBookGrid() {
  $("#tab-at").setAttribute("aria-selected", String(state.navTestament === "AT"));
  $("#tab-nt").setAttribute("aria-selected", String(state.navTestament === "NT"));
  const books = BOOKS.filter((b) => b.testament === state.navTestament);
  $("#book-grid").innerHTML = books.map((b) =>
    `<button class="book-btn${b.abbrev === state.book.abbrev ? " current" : ""}" data-abbrev="${b.abbrev}">
       <strong>${esc(b.name)}</strong>
       <small>${b.chapters} ${b.chapters === 1 ? "capítulo" : "capítulos"}</small>
     </button>`).join("");
  $$("#book-grid .book-btn").forEach((btn) =>
    btn.addEventListener("click", () => showChapterGrid(byAbbrev[btn.dataset.abbrev])));
}

function showChapterGrid(book) {
  state.navBook = book;
  $("#nav-books-view").hidden = true;
  $("#nav-chapters-view").hidden = false;
  $("#chapters-title").textContent = book.name;
  $("#chapters-count").textContent =
    `${book.chapters} ${book.chapters === 1 ? "capítulo" : "capítulos"} · ${book.testament === "AT" ? "Antigo" : "Novo"} Testamento`;
  $("#chapter-grid").innerHTML = Array.from({ length: book.chapters }, (_, i) => i + 1)
    .map((ch) => `<button class="chapter-btn${book.abbrev === state.book.abbrev && ch === state.chapter ? " current" : ""}" data-chapter="${ch}" aria-label="${esc(book.name)} capítulo ${ch}">${ch}</button>`)
    .join("");
  $$("#chapter-grid .chapter-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      closeSheets();
      goTo(book, Number(btn.dataset.chapter));
    }));
  $("#nav-body").scrollTop = 0;
}

function showBookGrid() {
  state.navBook = null;
  $("#nav-chapters-view").hidden = true;
  $("#nav-books-view").hidden = false;
  renderBookGrid();
}

function searchCachedWord(query) {
  const q = norm(query);
  if (q.length < 3) return [];
  const results = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith("lectio_ch_")) continue;
    const [, , abbrev, ch] = key.split("_");
    const book = byAbbrev[abbrev];
    if (!book) continue;
    const cached = store.get(key, null);
    if (!cached || !cached.verses) continue;
    for (const v of cached.verses) {
      if (norm(v.text).includes(q)) {
        results.push({ book, chapter: Number(ch), verse: v.number, text: v.text });
        if (results.length >= 40) return results;
      }
    }
  }
  return results.sort((a, b) => a.book.n - b.book.n || a.chapter - b.chapter || a.verse - b.verse);
}

function highlightTerm(text, query) {
  const q = norm(query);
  const idx = norm(text).indexOf(q);
  if (idx < 0) return esc(text);
  return esc(text.slice(0, idx)) + "<mark>" + esc(text.slice(idx, idx + q.length)) + "</mark>"
    + esc(text.slice(idx + q.length));
}

let searchTimer = null;
function runNavSearch() {
  const input = $("#nav-search").value.trim();
  $("#nav-search-clear").hidden = !input;
  const resultsEl = $("#nav-search-results");
  const browseEl = $("#nav-browse");
  if (!input) {
    resultsEl.hidden = true;
    browseEl.hidden = false;
    return;
  }
  browseEl.hidden = true;
  resultsEl.hidden = false;
  const ref = parseReference(input);
  let html = "";
  if (ref) {
    const label = refOf(ref.book, ref.chapter, ref.verse);
    html += `<button class="result-card goto" id="search-goto">
      <span class="result-ref">Ir para ${esc(label)}</span>
      <span class="result-text">${ref.verse ? "Abre o capítulo e destaca o versículo." : "Abre o capítulo."} (${TRANSLATION})</span>
    </button>`;
  }
  const wordResults = ref && /\d/.test(input) ? [] : searchCachedWord(input);
  if (wordResults.length) {
    html += `<h3 class="sheet-subtitle">Nos capítulos já lidos</h3>` + wordResults.map((r, i) =>
      `<button class="result-card" data-result="${i}">
         <span class="result-ref">${esc(refOf(r.book, r.chapter, r.verse))}</span>
         <span class="result-text">${highlightTerm(r.text, input)}</span>
       </button>`).join("");
  }
  if (!html) {
    html = `<div class="search-empty"><strong>Nada encontrado por aqui</strong>
      Tente uma referência como “João 3:16” ou “Salmos 23”.<br>
      A busca por palavra cobre os capítulos já lidos neste aparelho.</div>`;
  }
  resultsEl.innerHTML = html;
  const gotoBtn = $("#search-goto");
  if (gotoBtn) gotoBtn.addEventListener("click", () => {
    closeSheets();
    goTo(ref.book, ref.chapter, ref.verse);
  });
  resultsEl.querySelectorAll("[data-result]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const r = wordResults[Number(btn.dataset.result)];
      closeSheets();
      goTo(r.book, r.chapter, r.verse);
    }));
}

function wireNav() {
  $("#btn-nav").addEventListener("click", () => {
    state.navTestament = state.book.testament;
    $("#nav-search").value = "";
    $("#nav-search-clear").hidden = true;
    $("#nav-search-results").hidden = true;
    $("#nav-browse").hidden = false;
    renderRecents();
    showChapterGrid(state.book); /* abre nos capítulos do livro atual… */
    $("#nav-books-view").hidden = false; /* …mas com a lista a um toque, sem passo escondido */
    $("#nav-chapters-view").hidden = true;
    state.navBook = null;
    renderBookGrid();
    openSheet("sheet-nav");
  });
  $("#tab-at").addEventListener("click", () => { state.navTestament = "AT"; renderBookGrid(); });
  $("#tab-nt").addEventListener("click", () => { state.navTestament = "NT"; renderBookGrid(); });
  $("#btn-back-books").addEventListener("click", showBookGrid);
  $("#nav-search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runNavSearch, 180);
  });
  $("#nav-search").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const ref = parseReference($("#nav-search").value.trim());
    if (ref) { closeSheets(); goTo(ref.book, ref.chapter, ref.verse); }
  });
  $("#nav-search-clear").addEventListener("click", () => {
    $("#nav-search").value = "";
    runNavSearch();
    $("#nav-search").focus();
  });
  const goNeighbor = (dir) => {
    const target = neighborChapter(state.book, state.chapter, dir);
    if (target) { vibrate(8); goTo(target.book, target.chapter); }
  };
  $("#btn-prev").addEventListener("click", () => goNeighbor(-1));
  $("#btn-next").addEventListener("click", () => goNeighbor(1));
  $("#btn-chapter-retry").addEventListener("click", () => goTo(state.book, state.chapter));
  $("#reading").addEventListener("scroll", () => requestAnimationFrame(updateProgress), { passive: true });
  document.addEventListener("keydown", (e) => {
    if (openSheetEl || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === "ArrowLeft") goNeighbor(-1);
    if (e.key === "ArrowRight") goNeighbor(1);
  });
}

/* ---------- versículo: seleção, ações e estudo ---------- */
const HL_COLORS = [
  { id: "amarelo", label: "Amarelo" },
  { id: "verde", label: "Verde" },
  { id: "azul", label: "Azul" },
  { id: "rosa", label: "Rosa" },
  { id: "areia", label: "Areia" },
];

/* Abas do estudo → modo da função study-verse.
   A função só aceita 6 modos (word-study/etymology retornam 400 "Modo inválido",
   testado em 16/12/2026). Palavra/Etimologia e Contexto geral+imediato são
   direcionados pela referência enviada — também testado ao vivo. */
const STUDY_TABS = [
  { id: "explicacao", label: "Explicação", mode: "explanation" },
  { id: "contexto", label: "Contexto", mode: "context",
    refSuffix: " (contexto em duas partes: 1. contexto geral do livro — autor, data, destinatários e propósito; 2. contexto imediato — o que acontece nos versículos ao redor)" },
  { id: "palavra", label: "Palavra · Etimologia", mode: "dictionary",
    refSuffix: " (estudo das palavras-chave no original: termo, transliteração, etimologia e significado)" },
  { id: "dicionario", label: "Dicionário", mode: "dictionary" },
  { id: "referencias", label: "Referências", mode: "cross_refs" },
  { id: "aplicacao", label: "Aplicação", mode: "application" },
  { id: "curiosidades", label: "Curiosidades", mode: "curiosities" },
  { id: "anotacao", label: "Anotação", mode: null },
];

function currentVerse() {
  return state.verses.find((v) => v.number === state.selected) || null;
}

function selectVerse(v, openSheetNow = false) {
  if (!state.verses.some((x) => x.number === v)) return;
  state.selected = v;
  $$("#verses .verse").forEach((el) =>
    el.classList.toggle("selected", Number(el.dataset.verse) === v));
  renderVerseSheet();
  if (openSheetNow) {
    vibrate(10);
    const sheet = $("#sheet-verse");
    if (!state.studyOpen) { sheet.style.height = ""; sheet.classList.remove("study-open"); }
    openSheet("sheet-verse");
    if (state.studyOpen) loadStudyTab(state.studyTab);
  }
}

function renderVerseSheet() {
  const v = currentVerse();
  if (!v) return;
  $("#verse-ref").textContent = refOf(state.book, state.chapter, v.number);
  $("#verse-text").textContent = v.text;
  $("#btn-verse-prev").disabled = v.number <= state.verses[0].number;
  $("#btn-verse-next").disabled = v.number >= state.verses[state.verses.length - 1].number;
  const key = curKey(v.number);
  const activeColor = highlights[key] ? highlights[key].color : null;
  $("#highlight-colors").innerHTML = HL_COLORS.map((c) =>
    `<button class="hl-dot" data-color="${c.id}" role="radio" aria-checked="${activeColor === c.id}"
       aria-label="Destacar em ${c.label.toLowerCase()}" title="${c.label}"></button>`).join("");
  $$("#highlight-colors .hl-dot").forEach((dot) =>
    dot.addEventListener("click", () => setHighlight(dot.dataset.color)));
  $("#btn-highlight-clear").hidden = !activeColor;
  const fav = !!favorites[key];
  $("#act-favorite").setAttribute("aria-pressed", String(fav));
  $("#act-favorite").querySelector("span").textContent = fav ? "Favorito" : "Favoritar";
  renderStudyTabs();
}

function refreshVerseInText(v) {
  const el = document.querySelector(`.verse[data-verse="${v}"]`);
  const verse = state.verses.find((x) => x.number === v);
  if (!el || !verse) return;
  const key = curKey(v);
  if (highlights[key]) el.dataset.hl = highlights[key].color;
  else el.removeAttribute("data-hl");
  el.innerHTML = `<span class="verse-num" aria-hidden="true">${v}</span>${esc(verse.text)}${verseMarksHTML(v)}`;
}

function setHighlight(color) {
  const v = currentVerse();
  if (!v) return;
  const key = curKey(v.number);
  if (highlights[key] && highlights[key].color === color) delete highlights[key];
  else highlights[key] = { color, text: v.text, ts: Date.now() };
  store.set(K.highlights, highlights);
  refreshVerseInText(v.number);
  renderVerseSheet();
  vibrate(8);
}

function toggleFavorite() {
  const v = currentVerse();
  if (!v) return;
  const key = curKey(v.number);
  if (favorites[key]) { delete favorites[key]; toast("Removido dos favoritos"); }
  else { favorites[key] = { text: v.text, ts: Date.now() }; toast("Adicionado aos favoritos ♥"); }
  store.set(K.favorites, favorites);
  refreshVerseInText(v.number);
  renderVerseSheet();
  vibrate(8);
}

function formattedVerse() {
  const v = currentVerse();
  return `“${v.text}” — ${refOf(state.book, state.chapter, v.number)} (${TRANSLATION})`;
}

async function copyText(text, successMsg) {
  /* No APK (WebView), a ponte nativa copia de verdade; na web, clipboard API. */
  if (window.AndroidShare && AndroidShare.copy) {
    try { if (AndroidShare.copy(text)) { toast(successMsg); return true; } } catch {}
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(successMsg);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    ta.remove();
    toast(ok ? successMsg : "Não foi possível copiar neste aparelho");
    return ok;
  }
}

async function shareVerse() {
  const text = formattedVerse();
  /* No APK, abre o compartilhamento nativo do Android (WhatsApp etc.). */
  if (window.AndroidShare && AndroidShare.share) {
    try { if (AndroidShare.share(text)) return; } catch {}
  }
  if (navigator.share) {
    try {
      await navigator.share({ title: refOf(state.book, state.chapter, state.selected), text });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  await copyText(text, "Versículo copiado — é só colar onde quiser");
}

/* ----- imagem do versículo (canvas 1080×1350) ----- */
const IMAGE_MODELS = {
  papel: { bg: ["#FAF6EE", "#F0E4C9"], ink: "#2A241C", soft: "#6E6455", accent: "#5B6236", gold: "#A8843F" },
  oliva: { bg: ["#687145", "#454D2C"], ink: "#FBF8EF", soft: "#D9DCC4", accent: "#E7D9AE", gold: "#C9A86A" },
  noite: { bg: ["#2B2521", "#171412"], ink: "#EDE6DA", soft: "#B0A28C", accent: "#A9B47C", gold: "#C9A86A" },
};

function drawVerseImage() {
  const v = currentVerse();
  if (!v) return;
  const canvas = $("#verse-canvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  const m = IMAGE_MODELS[state.imageModel];
  const grad = ctx.createLinearGradient(0, 0, W * 0.3, H);
  grad.addColorStop(0, m.bg[0]); grad.addColorStop(1, m.bg[1]);
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
  /* moldura fina dourada */
  ctx.strokeStyle = m.gold; ctx.globalAlpha = 0.55; ctx.lineWidth = 2;
  ctx.strokeRect(54, 54, W - 108, H - 108);
  ctx.globalAlpha = 1;
  /* ornamento */
  ctx.fillStyle = m.gold;
  ctx.font = "44px 'Source Serif 4', Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText("✦", W / 2, 215);
  /* texto com ajuste automático de tamanho */
  const maxWidth = W - 260;
  let fontSize = 64;
  let lines = [];
  const wrap = (size) => {
    ctx.font = `500 ${size}px 'Source Serif 4', Georgia, serif`;
    const words = v.text.split(/\s+/);
    const out = [];
    let line = "";
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (ctx.measureText(test).width > maxWidth && line) { out.push(line); line = word; }
      else line = test;
    }
    if (line) out.push(line);
    return out;
  };
  lines = wrap(fontSize);
  while (lines.length * fontSize * 1.42 > 640 && fontSize > 34) {
    fontSize -= 4;
    lines = wrap(fontSize);
  }
  ctx.fillStyle = m.ink;
  ctx.font = `500 ${fontSize}px 'Source Serif 4', Georgia, serif`;
  const lineH = fontSize * 1.42;
  let y = H / 2 - (lines.length * lineH) / 2 + fontSize * 0.35;
  for (const line of lines) { ctx.fillText(line, W / 2, y); y += lineH; }
  /* filete + referência */
  const refY = Math.max(y + 66, H - 330);
  ctx.strokeStyle = m.gold; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(W / 2 - 70, refY - 58); ctx.lineTo(W / 2 + 70, refY - 58); ctx.stroke();
  ctx.fillStyle = m.accent;
  ctx.font = "600 46px 'Source Serif 4', Georgia, serif";
  ctx.fillText(refOf(state.book, state.chapter, v.number), W / 2, refY);
  ctx.fillStyle = m.soft;
  ctx.font = "500 29px 'Inter', system-ui, sans-serif";
  ctx.fillText("Almeida Revista e Corrigida", W / 2, refY + 52);
  ctx.globalAlpha = 0.75;
  ctx.font = "600 27px 'Inter', system-ui, sans-serif";
  ctx.fillText("L E C T I O", W / 2, H - 118);
  ctx.globalAlpha = 1;
}

function canvasBlob() {
  return new Promise((resolve) => $("#verse-canvas").toBlob(resolve, "image/png"));
}
async function shareImage() {
  const blob = await canvasBlob();
  if (!blob) { toast("Não foi possível gerar a imagem"); return; }
  if (window.AndroidShare && AndroidShare.shareImage) {
    try {
      const b64 = await blobToBase64(blob);
      if (AndroidShare.shareImage(b64, formattedVerse())) return;
    } catch {}
  }
  const file = new File([blob], `versiculo-${state.book.abbrev}-${state.chapter}-${state.selected}.png`,
    { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: refOf(state.book, state.chapter, state.selected), text: formattedVerse() });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  downloadImage(blob);
  toast("Imagem salva — compartilhe da galeria/downloads");
}
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
async function downloadImage(existingBlob) {
  const blob = existingBlob || await canvasBlob();
  if (!blob) return;
  if (window.AndroidShare && AndroidShare.saveImage) {
    try {
      const b64 = await blobToBase64(blob);
      if (AndroidShare.saveImage(b64)) return;
    } catch {}
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `versiculo-${state.book.abbrev}-${state.chapter}-${state.selected}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ----- estudo por IA ----- */
function renderStudyTabs() {
  $("#study-tabs").innerHTML = STUDY_TABS.map((t) =>
    `<button class="study-tab" role="tab" data-tab="${t.id}"
       aria-selected="${state.studyTab === t.id}">${t.label}</button>`).join("");
  $$("#study-tabs .study-tab").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.studyTab = btn.dataset.tab;
      renderStudyTabs();
      loadStudyTab(state.studyTab);
      btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }));
}

function openStudy(tabId) {
  state.studyOpen = true;
  if (tabId) state.studyTab = tabId;
  $("#study-wrap").hidden = false;
  $("#sheet-verse").style.height = "92dvh";
  $("#sheet-verse").classList.add("study-open");
  renderStudyTabs();
  loadStudyTab(state.studyTab);
}

function closeStudy() {
  state.studyOpen = false;
  abortStudy();
  $("#study-wrap").hidden = true;
  const sheet = $("#sheet-verse");
  sheet.style.height = "";
  sheet.classList.remove("study-open");
}

function abortStudy() {
  if (state.studyAbort) { state.studyAbort.abort(); state.studyAbort = null; }
}

/* Markdown seguro e enxuto: escapa tudo, depois aplica títulos, negrito,
   itálico, listas e citações — o formato que a função devolve. */
function renderMarkdown(md) {
  const inline = (s) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/_([^_\n]+)_/g, "<em>$1</em>");
  const lines = (md || "").split(/\n/);
  let html = "", listType = null;
  const closeList = () => { if (listType) { html += `</${listType}>`; listType = null; } };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    const quote = line.match(/^>\s*(.*)$/);
    if (heading) { closeList(); html += `<h3>${inline(heading[1].replace(/\*\*/g, ""))}</h3>`; }
    else if (bullet) {
      if (listType !== "ul") { closeList(); html += "<ul>"; listType = "ul"; }
      html += `<li>${inline(bullet[1])}</li>`;
    } else if (numbered) {
      if (listType !== "ol") { closeList(); html += "<ol>"; listType = "ol"; }
      html += `<li>${inline(numbered[1])}</li>`;
    } else if (quote) { closeList(); html += `<blockquote>${inline(quote[1])}</blockquote>`; }
    else { closeList(); html += `<p>${inline(line)}</p>`; }
  }
  closeList();
  return html;
}

function studyFootHTML(fromCache) {
  return `<div class="study-foot">
    <small>${fromCache ? "Salvo neste aparelho." : "Gerado agora."} Conteúdo de estudo por IA — confira sempre no texto bíblico.</small>
    <button class="text-link" id="btn-study-regen">Gerar novamente</button>
  </div>`;
}

function loadStudyTab(tabId, forceRegen = false) {
  const v = currentVerse();
  if (!v || !state.studyOpen) return;
  const tab = STUDY_TABS.find((t) => t.id === tabId);
  const body = $("#study-body");
  abortStudy();
  body.scrollTop = 0;

  if (tab.id === "anotacao") { renderNoteTab(v); return; }

  const cacheKey = K.study(state.book.abbrev, state.chapter, v.number, tab.id);
  const cached = forceRegen ? null : store.get(cacheKey, null);
  const refsHTML = tab.id === "referencias" ? realRefsHTML(v) : "";

  if (cached && cached.text) {
    body.innerHTML = refsHTML
      + `<div class="study-content">${renderMarkdown(cached.text)}</div>`
      + studyFootHTML(true);
    wireStudyFoot(tabId);
    wireRealRefs();
    return;
  }
  streamStudy(tab, v, cacheKey, refsHTML);
}

function realRefsHTML(v) {
  if (!v.refs || !v.refs.length) return "";
  return `<div class="refs-real"><h4>Referências cruzadas do texto</h4>
    <div class="refs-chips">${v.refs.map((r, i) =>
      `<button class="ref-chip" data-ref="${i}" title="Ir para ${esc(refOf(r.book, r.chapter, r.verse))}">${esc(r.label)}</button>`
    ).join("")}</div></div>`;
}
function wireRealRefs() {
  const v = currentVerse();
  $$("#study-body .ref-chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      const r = v.refs[Number(chip.dataset.ref)];
      if (!r) return;
      closeSheets();
      goTo(r.book, r.chapter, r.verse);
    }));
}
function wireStudyFoot(tabId) {
  const btn = $("#btn-study-regen");
  if (btn) btn.addEventListener("click", () => loadStudyTab(tabId, true));
}

async function streamStudy(tab, v, cacheKey, refsHTML) {
  const body = $("#study-body");
  const reference = refOf(state.book, state.chapter, v.number) + (tab.refSuffix || "");
  body.innerHTML = refsHTML + `<div class="study-loading">
      <div class="skeleton" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
      <p>Preparando o estudo de ${esc(refOf(state.book, state.chapter, v.number))}…</p>
    </div>`;
  wireRealRefs();

  const controller = new AbortController();
  state.studyAbort = controller;
  const timeout = setTimeout(() => controller.abort(), STUDY_TIMEOUT_MS);
  let text = "";
  let renderQueued = false;
  const renderProgressive = () => {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (state.studyAbort !== controller) return;
      body.innerHTML = refsHTML
        + `<div class="study-content study-cursor">${renderMarkdown(text)}</div>`;
      wireRealRefs();
    });
  };

  try {
    const res = await fetch(STUDY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${SUPABASE_ANON}`,
      },
      body: JSON.stringify({ reference, text: v.text, mode: tab.mode }),
      signal: controller.signal,
    });
    if (!res.ok) {
      let msg = `Erro ${res.status}`;
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch {}
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const json = JSON.parse(payload);
          const delta = json.choices && json.choices[0] && json.choices[0].delta
            ? json.choices[0].delta.content : "";
          if (delta) { text += delta; renderProgressive(); }
        } catch { /* chunk parcial: ignora */ }
      }
    }
    clearTimeout(timeout);
    if (state.studyAbort !== controller) return;
    state.studyAbort = null;
    if (!text.trim()) throw new Error("A resposta veio vazia.");
    store.set(cacheKey, { text, ts: Date.now() });
    body.innerHTML = refsHTML
      + `<div class="study-content">${renderMarkdown(text)}</div>`
      + studyFootHTML(false);
    wireStudyFoot(tab.id);
    wireRealRefs();
  } catch (err) {
    clearTimeout(timeout);
    if (state.studyAbort !== controller) return; /* trocou de aba/versículo */
    state.studyAbort = null;
    const timedOut = err && err.name === "AbortError";
    body.innerHTML = refsHTML + `<div class="study-error" role="alert">
        <p class="state-title">${timedOut ? "O estudo demorou demais" : "Não foi possível gerar o estudo"}</p>
        <p class="state-text">${timedOut
          ? "Passaram 30 segundos sem resposta completa. Isso acontece às vezes — tentar de novo costuma resolver."
          : esc(err.message || "Verifique sua conexão e tente novamente.")}</p>
        <button class="btn btn-primary" id="btn-study-retry">Tentar novamente</button>
      </div>`;
    wireRealRefs();
    $("#btn-study-retry").addEventListener("click", () => loadStudyTab(tab.id, true));
  }
}

function renderNoteTab(v) {
  const key = curKey(v.number);
  const existing = notes[key] ? notes[key].note : "";
  $("#study-body").innerHTML = `
    <label class="sheet-subtitle" for="note-text" style="margin-top:4px">Minha anotação — ${esc(refOf(state.book, state.chapter, v.number))}</label>
    <textarea class="note-area" id="note-text" placeholder="Escreva sua reflexão sobre este versículo…">${esc(existing)}</textarea>
    <div class="note-actions">
      ${existing ? `<button class="btn btn-soft" id="btn-note-delete">Apagar</button>` : ""}
      <button class="btn btn-primary" id="btn-note-save">Salvar anotação</button>
    </div>`;
  $("#btn-note-save").addEventListener("click", () => {
    const note = $("#note-text").value.trim();
    if (note) notes[key] = { note, text: v.text, ts: Date.now() };
    else delete notes[key];
    store.set(K.notes, notes);
    refreshVerseInText(v.number);
    toast(note ? "Anotação salva ✎" : "Anotação removida");
    renderNoteTab(v);
  });
  const del = $("#btn-note-delete");
  if (del) del.addEventListener("click", () => {
    delete notes[key];
    store.set(K.notes, notes);
    refreshVerseInText(v.number);
    toast("Anotação apagada");
    renderNoteTab(v);
  });
}

/* arrastar a folha do versículo (alça) */
function wireVerseDrag() {
  const handle = $("#verse-drag");
  const sheet = $("#sheet-verse");
  let startY = null, startH = 0;
  handle.addEventListener("pointerdown", (e) => {
    startY = e.clientY;
    startH = sheet.getBoundingClientRect().height;
    sheet.style.transition = "none";
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (startY == null) return;
    const h = startH + (startY - e.clientY);
    const max = window.innerHeight * 0.94;
    sheet.style.height = Math.min(max, Math.max(180, h)) + "px";
  });
  const end = (e) => {
    if (startY == null) return;
    const h = sheet.getBoundingClientRect().height;
    const vh = window.innerHeight;
    sheet.style.transition = "";
    startY = null;
    if (h < vh * 0.30) { closeSheets(); sheet.style.height = ""; return; }
    const snaps = state.studyOpen ? [0.64, 0.92] : [0.52, 0.92];
    const snap = snaps.reduce((a, b) => Math.abs(b * vh - h) < Math.abs(a * vh - h) ? b : a);
    sheet.style.height = (!state.studyOpen && snap < 0.8) ? "" : (snap * 100) + "dvh";
    if (snap > 0.8 && !state.studyOpen) openStudy(state.studyTab);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

function wireVerseSheet() {
  $("#btn-highlight-clear").addEventListener("click", () => {
    const v = currentVerse();
    if (!v) return;
    delete highlights[curKey(v.number)];
    store.set(K.highlights, highlights);
    refreshVerseInText(v.number);
    renderVerseSheet();
  });
  $("#act-favorite").addEventListener("click", toggleFavorite);
  $("#act-copy").addEventListener("click", () => copyText(formattedVerse(), "Versículo copiado"));
  $("#act-share").addEventListener("click", shareVerse);
  $("#act-image").addEventListener("click", () => {
    drawVerseImage();
    openSheet("sheet-image");
    /* fontes podem terminar de carregar depois: redesenha */
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawVerseImage);
  });
  $("#act-note").addEventListener("click", () => openStudy("anotacao"));
  $("#act-study").addEventListener("click", () => {
    if (state.studyOpen && state.studyTab !== "anotacao") closeStudy();
    else openStudy(state.studyTab === "anotacao" ? "explicacao" : state.studyTab);
  });
  const stepVerse = (dir) => {
    const target = state.selected + dir;
    if (state.verses.some((v) => v.number === target)) {
      selectVerse(target, false);
      scrollToVerse(target);
      if (state.studyOpen) loadStudyTab(state.studyTab);
      vibrate(8);
    }
  };
  $("#btn-verse-prev").addEventListener("click", () => stepVerse(-1));
  $("#btn-verse-next").addEventListener("click", () => stepVerse(1));
  $$("#image-models button").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.imageModel = btn.dataset.model;
      $$("#image-models button").forEach((b) =>
        b.setAttribute("aria-checked", String(b === btn)));
      drawVerseImage();
    }));
  $("#btn-image-share").addEventListener("click", shareImage);
  $("#btn-image-download").addEventListener("click", async () => {
    await downloadImage();
    toast("Imagem salva");
  });
  wireVerseDrag();
}

/* ---------- biblioteca pessoal ---------- */
function libraryEntries() {
  const entries = [];
  const push = (map, kind, extra) => {
    for (const [key, val] of Object.entries(map)) {
      const [abbrev, ch, v] = key.split(":");
      const book = byAbbrev[abbrev];
      if (!book) continue;
      entries.push({
        key, kind, book, chapter: Number(ch), verse: Number(v),
        text: val.text || "", note: val.note || "",
        color: val.color || null, ts: val.ts || 0, ...extra,
      });
    }
  };
  push(favorites, "favoritos");
  push(highlights, "destaques");
  push(notes, "anotacoes");
  return entries.sort((a, b) => b.ts - a.ts);
}

const LIBRARY_KIND_LABEL = { favoritos: "Favorito", destaques: "Destaque", anotacoes: "Anotação" };
const LIBRARY_EMPTY = {
  todos: ["Sua biblioteca está vazia", "Toque num versículo para favoritar, destacar com uma cor ou escrever uma anotação. Tudo fica salvo aqui, neste aparelho."],
  favoritos: ["Nenhum favorito ainda", "Toque num versículo e depois em “Favoritar” para guardá-lo aqui."],
  destaques: ["Nenhum destaque ainda", "Toque num versículo e escolha uma cor para destacá-lo."],
  anotacoes: ["Nenhuma anotação ainda", "Toque num versículo, abra “Anotar” e escreva sua reflexão."],
};

function renderLibrary() {
  $$("#library-filters button").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.filter === state.libraryFilter)));
  const all = libraryEntries();
  const entries = state.libraryFilter === "todos"
    ? all
    : all.filter((e) => e.kind === state.libraryFilter);
  const body = $("#library-body");
  if (!entries.length) {
    const [title, text] = LIBRARY_EMPTY[state.libraryFilter];
    body.innerHTML = `<div class="library-empty"><strong>${title}</strong>${text}</div>`;
    return;
  }
  body.innerHTML = entries.map((e, i) => {
    const dotClass = e.kind === "favoritos" ? "fav" : e.kind === "anotacoes" ? "note" : "";
    const dotStyle = e.color ? ` style="background:var(--hl-${e.color})"` : "";
    return `<div class="library-item" data-entry="${i}" role="button" tabindex="0"
        aria-label="Ir para ${esc(refOf(e.book, e.chapter, e.verse))}">
      <span class="library-dot ${dotClass}"${dotStyle} aria-hidden="true"></span>
      <span class="library-main">
        <span class="library-ref">${esc(refOf(e.book, e.chapter, e.verse))}</span><span class="library-kind">${LIBRARY_KIND_LABEL[e.kind]}</span>
        ${e.text ? `<span class="library-text">${esc(e.text)}</span>` : ""}
        ${e.note ? `<span class="library-note">“${esc(e.note)}”</span>` : ""}
      </span>
      <button class="library-remove" data-remove="${i}" aria-label="Remover ${LIBRARY_KIND_LABEL[e.kind].toLowerCase()} de ${esc(refOf(e.book, e.chapter, e.verse))}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9.5 7V4.5h5V7m-7 0 1 13h7l1-13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>`;
  }).join("");
  body.querySelectorAll(".library-item").forEach((item) => {
    const go = () => {
      const e = entries[Number(item.dataset.entry)];
      closeSheets();
      goTo(e.book, e.chapter, e.verse);
    };
    item.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-remove]")) return;
      go();
    });
    item.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(); }
    });
  });
  body.querySelectorAll("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.remove)];
      if (e.kind === "favoritos") { delete favorites[e.key]; store.set(K.favorites, favorites); }
      if (e.kind === "destaques") { delete highlights[e.key]; store.set(K.highlights, highlights); }
      if (e.kind === "anotacoes") { delete notes[e.key]; store.set(K.notes, notes); }
      if (e.book.abbrev === state.book.abbrev && e.chapter === state.chapter)
        refreshVerseInText(e.verse);
      toast("Removido da biblioteca");
      renderLibrary();
    }));
}

function wireLibrary() {
  $("#btn-library").addEventListener("click", () => {
    renderLibrary();
    openSheet("sheet-library");
  });
  $$("#library-filters button").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.libraryFilter = btn.dataset.filter;
      renderLibrary();
    }));
}

/* ---------- início ---------- */
function init() {
  applyPrefs();
  wireSheets();
  wireAa();
  wireNav();
  wireVerseSheet();
  wireLibrary();
  $("#btn-aa").addEventListener("click", () => openSheet("sheet-aa"));

  const saved = store.get(K.position, null);
  const book = saved && byAbbrev[saved.abbrev] ? byAbbrev[saved.abbrev] : byAbbrev.jo;
  const chapter = saved && saved.chapter ? saved.chapter : 3;
  goTo(book, chapter);
}

document.addEventListener("DOMContentLoaded", init);
