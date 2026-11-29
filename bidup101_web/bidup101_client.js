(() => {
"use strict";
const API = "/api/bidup101";
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = n => "₹" + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const pct = (n, d = 1) => (n == null ? "–" : (n >= 0 ? "+" : "") + n.toFixed(d) + "%");
const cls = n => (n >= 0 ? "pos" : "neg");
const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

const S = { portfolios: load("bidup101_portfolios", {}), active: load("bidup101_active", null),
  chat: [], alerts: load("bidup101_alerts", []), seen: new Set(load("bidup101_seen", [])), notifyOn: load("bidup101_notify", true),
  universe: null, chart: null };
const holdings = () => (S.portfolios[S.active] || []);
const persist = () => { save("bidup101_portfolios", S.portfolios); save("bidup101_active", S.active); };

async function api(path, body) {
  const res = await fetch(API + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  let data = null; try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error((data && data.detail) || `Request failed (${res.status})`);
  return data;
}
function ago(iso) {
  if (!iso) return "Recently";
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (isNaN(m)) return "Recently";
  if (m < 1) return "just now"; if (m < 60) return m + "m ago"; if (m < 1440) return Math.round(m / 60) + "h ago";
  return Math.round(m / 1440) + "d ago";
}
const priceLabel = iso => iso ? `Prices as of ${new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (${ago(iso)}) · delayed ~15 min, not real-time` : "Price time unavailable";
const spin = t => `<div class="card small">${t || "Loading…"}</div>`;
const errBox = e => `<div class="err">${esc(e.message || e)}</div>`;
const bars = w => Object.entries(w).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
  `<div class="bar-row"><span>${esc(k)}</span><div class="bar"><i style="width:${(v * 100).toFixed(1)}%"></i></div><b>${(v * 100).toFixed(1)}%</b></div>`).join("");
/* Sector bars that expand on click to list which stocks sit in that sector. */
const clickableBars = (w, holdingsRows) => {
  const bySec = {}; (holdingsRows || []).forEach(h => (bySec[h.sector] = bySec[h.sector] || []).push(h));
  return Object.entries(w).sort((a, b) => b[1] - a[1]).map(([k, v], i) => {
    const stocks = (bySec[k] || []).sort((a, b) => b.weight - a.weight);
    return `<div class="bar-row sector-row" data-sec="sec-${i}" style="cursor:pointer"><span>${esc(k)}</span><div class="bar"><i style="width:${(v * 100).toFixed(1)}%"></i></div><b>${(v * 100).toFixed(1)}%</b></div>
    <div class="sector-detail" id="sec-${i}" hidden>${stocks.map(s => `<span class="chip" style="cursor:default">${esc(s.ticker)} · ${(s.weight * 100).toFixed(1)}%</span>`).join("")}</div>`;
  }).join("");
};
function bindSectorBars(root) {
  root.querySelectorAll(".sector-row").forEach(row => row.onclick = () => {
    const d = document.getElementById(row.dataset.sec); if (d) d.hidden = !d.hidden;
  });
}
/* Simple HHI gauge: a 3-zone bar with a marker at the portfolio's position. */
function hhiGauge(hhi) {
  const pos = Math.min(100, (hhi / 6000) * 100);
  return `<div class="hhi-gauge"><div class="hhi-zones"><i class="z good"></i><i class="z amber"></i><i class="z red"></i></div>
  <div class="hhi-marker" style="left:${pos}%"></div></div>
  <div class="hhi-labels"><span>Spread out</span><span>Moderate</span><span>Concentrated</span></div>`;
}
/* Theme-aware chart colours: always read from the live CSS variables, re-applied on every palette change. */
const cv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const DONUT_VARS = ["--s1", "--s2", "--s3", "--s4", "--s5", "--grn", "--amb", "--red", "--mute"];
function drawDonut(canvasId, weights) {
  const c = Chart.getChart(canvasId); if (c) c.destroy();
  const entries = Object.entries(weights).sort((a, b) => b[1] - a[1]);
  new Chart($("#" + canvasId), { type: "doughnut",
    data: { labels: entries.map(e => e[0]), datasets: [{ data: entries.map(e => +(e[1] * 100).toFixed(1)), backgroundColor: entries.map((_, i) => cv(DONUT_VARS[i % DONUT_VARS.length])), borderWidth: 2, borderColor: cv("--bg") }] },
    options: { plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 }, color: cv("--ink") } } }, cutout: "62%" } });
}
const alertsHtml = r => {
  if ((r.alerts || []).length) return r.alerts.map(a => `<div class="alert ${a.level}"><b>${a.level}</b> · ${esc(a.text)}</div>`).join("");
  if (r.coverage_status === "no_coverage") return `<div class="warn">Not assessed — none of your holdings' sectors are covered by the risk model yet.</div>`;
  if (r.coverage_status === "partial") return `<div class="warn">Partially assessed — ${Math.round((r.uncovered_weight || 0) * 100)}% of your portfolio sits outside sectors the model covers.</div>`;
  return `<div class="ok">No elevated cross-sector risk signals right now.</div>`;
};
const disclosure = r => `<p class="small">${r.trained ? "Signals come from a trained model. For learning, not advice." : "Experimental model: these signals come from a simple, untrained model. For learning, not advice."}</p>`;
const tkShort = t => String(t).replace(/\.(NS|BO)$/, "");
const alertWhy = a => { const fall = /decline/.test(a.text || ""); return a.origin === a.sector ? (fall ? "Falling sharply lately" : "Swinging more than usual") : `Linked to ${a.origin}, which is ${fall ? "falling sharply" : "swinging a lot"}`; };
const alertCards = (r, p) => (r.alerts || []).length
  ? `<div class="al-list">${r.alerts.slice(0, 4).map(a => `<div class="al-card ${a.level}"><span class="al-pill">${a.level === "Elevated" ? "High" : "Watch"}</span><div><b>${esc(a.sector)}</b>${p ? `<span class="al-sub"> · ${Math.round((p.sector_weights[a.sector] || 0) * 100)}% of your money</span>` : ""}<small>${esc(alertWhy(a))}</small></div></div>`).join("")}</div>`
  : alertsHtml(r);


/* ---------- searchable stock picker (type-to-search, shared everywhere) ---------- */
function ensureTickerDatalist() {
  if (!S.universe || document.getElementById("bidup101-tickerlist")) return;
  const dl = document.createElement("datalist"); dl.id = "bidup101-tickerlist";
  dl.innerHTML = S.universe.map(u => `<option value="${esc(u.ticker)} — ${esc(u.name)}">`).join("");
  document.body.appendChild(dl);
}
const tickerPickerHtml = (id, prefillTicker) => {
  const u = prefillTicker && S.universe ? S.universe.find(x => x.ticker === prefillTicker) : null;
  return `<input id="${id}" list="bidup101-tickerlist" placeholder="Type a stock name or ticker…" value="${u ? esc(u.ticker + ' — ' + u.name) : ''}" autocomplete="off">`;
};
function resolveTickerInput(text) {
  text = (text || "").trim();
  if (!text) return null;
  const t = text.split(" — ")[0].trim().toUpperCase();
  if (S.universe && S.universe.some(u => u.ticker === t)) return t;
  const hit = S.universe && S.universe.find(u => u.name.toLowerCase() === text.toLowerCase());
  return hit ? hit.ticker : null;
}

function reveal() {
  const els = document.querySelectorAll(".reveal:not(.in)");
  if (!("IntersectionObserver" in window)) return els.forEach(e => e.classList.add("in"));
  const io = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } }), { threshold: .08 });
  els.forEach(e => io.observe(e));
}
function toast(t) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; $("#bidup101-toasts").append(d); setTimeout(() => d.remove(), 6000); }

/* ---------- chat ---------- */
const chips = ["Explain my portfolio health", "Which sector am I most exposed to?", "What does HHI mean?", "Should I buy TCS right now?"];
function chatBox(id, big) {
  return `<div class="card"><div id="${id}-log" class="chat ${big ? "big" : ""}"></div>
  <div class="chips">${chips.map(c => `<button class="chip" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}</div>
  <div class="row"><input id="${id}-in" placeholder="Ask about your portfolio, indicators or risk signals…" maxlength="1500"><button class="btn" id="${id}-send">Send</button></div>
  <p class="small">Educational assistant — describes data, never tells you what to buy or sell.</p></div>`;
}
function bindChat(id) {
  const log = $(`#${id}-log`), inp = $(`#${id}-in`);
  const draw = () => { log.innerHTML = S.chat.length ? S.chat.map(m => `<div class="msg ${m.role === "user" ? "user" : m.err ? "err" : "bot"}">${esc(m.content)}</div>`).join("")
    : `<div class="msg bot">Hi! Ask me about your portfolio's spread, sector exposure, indicators or risk signals.</div>`; log.scrollTop = log.scrollHeight; };
  const send = async text => {
    text = (text || "").trim(); if (!text) return; inp.value = "";
    const hist = S.chat.filter(m => !m.err).slice(-8).map(m => ({ role: m.role, content: m.content }));
    S.chat.push({ role: "user", content: text }); S.chat.push({ role: "assistant", content: "Thinking…" }); draw();
    try {
      const r = await api("/chat", { holdings: holdings(), message: text, history: hist });
      S.chat.pop();
      S.chat.push(r.ok ? { role: "assistant", content: r.reply } : { role: "assistant", content: r.error + (r.hint ? "\n" + r.hint : ""), err: true });
    } catch (e) { S.chat.pop(); S.chat.push({ role: "assistant", content: "AI temporarily unavailable — please retry", err: true }); }
    draw();
  };
  $(`#${id}-send`).onclick = () => send(inp.value);
  inp.onkeydown = e => { if (e.key === "Enter") send(inp.value); };
  document.querySelectorAll(`#${id}-log ~ .chips .chip`).forEach(b => b.onclick = () => send(b.dataset.chip));
  draw();
}

/* ---------- news ---------- */
function newsHtml(n) {
  const errs = (n.errors || []).length ? `<p class="small warn">${esc(n.errors.join(" · "))}</p>` : "";
  if (!n.items.length) return `<p>No articles available right now.</p>${errs}`;
  return `${n.note ? `<p class="small warn">${esc(n.note)}</p>` : ""}${errs}` + n.items.map(i => `<div class="news">
    ${i.link ? `<a href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : `<b>${esc(i.title)}</b>`}
    <div class="small"><span class="tag ${i.sentiment}">${i.sentiment}</span> ${i.ticker ? esc(i.ticker) + " · " : ""}${esc(i.source || "Unknown source")} · ${ago(i.published_at)}</div></div>`).join("");
}

/* ---------- views ---------- */
const V = {};
V.import = async m => {
  let draft = [], tab = "file";
  const names = Object.keys(S.portfolios);
  m.onclick = e => { const b = e.target.closest("[data-open]"); if (b && S.portfolios[b.dataset.open]) { S.active = b.dataset.open; persist(); location.hash = "#/home"; } };
  m.innerHTML = `${names.length ? `<section class="reveal"><div class="card"><h3>Continue with a saved portfolio</h3><div class="chips">${names.map(n => `<button class="chip" data-open="${esc(n)}" type="button">${esc(n)} · ${S.portfolios[n].length} stocks</button>`).join("")}</div></div></section>` : ""}<section class="reveal"><h1>Add your portfolio</h1>
  <p>Upload a broker statement (CSV or PDF), paste your holdings as text, or add stocks one by one. You review and edit everything before saving. Your data stays in this browser.</p>
  <div class="card"><div class="tabs"><button class="chip on" data-t="file">Upload CSV / PDF</button><button class="chip" data-t="text">Paste text</button><button class="chip" data-t="manual">Add manually</button></div>
  <div id="bidup101-tab"></div><div id="bidup101-imsg" style="margin-top:1rem"></div></div></section>
  <section class="reveal" id="bidup101-review"></section>
  <section class="reveal"><div class="card"><h3>Broker sync</h3><p>Live sync with Zerodha / Upstox is <b>Coming Soon</b>. File upload, pasted text and manual entry are supported for now.</p>
  <button class="btn ghost" id="bidup101-demo">Load demo portfolio</button> <span class="small">optional shortcut</span></div></section>`;
  const msg = $("#bidup101-imsg");
  const say = (h) => { msg.innerHTML = h; };
  const tabHtml = {
    file: `<input type="file" id="bidup101-file" accept=".csv,.pdf,.txt,text/csv,application/pdf,text/plain"><p class="small">CSV works best. PDFs must contain selectable text (not a scan) and not be password-locked. Max 8 MB.</p>`,
    text: `<textarea id="bidup101-paste" placeholder="Examples:&#10;TCS 10 3500&#10;Infosys, 25, 1500&#10;10 shares of ITC at 400"></textarea><p><button class="btn" id="bidup101-read">Read holdings</button></p>`,
    manual: `<p class="small">Use the "Add a stock" box below.</p>`};
  const showTab = () => {
    m.querySelectorAll(".tabs .chip").forEach(c => c.classList.toggle("on", c.dataset.t === tab));
    $("#bidup101-tab").innerHTML = tabHtml[tab];
    const f = $("#bidup101-file"); if (f) f.onchange = onFile;
    const r = $("#bidup101-read"); if (r) r.onclick = () => submit({ csv: $("#bidup101-paste").value });
  };
  m.querySelectorAll(".tabs .chip").forEach(c => c.onclick = () => { tab = c.dataset.t; showTab(); });

  async function submit(body) {
    say(`<div class="small">Reading your file and matching stocks… names outside the top-38 list are looked up online, so this can take up to a minute.</div>`);
    try {
      const r = await api("/portfolio/import", body);
      if (!r.ok) { say(`<div class="err">${esc(r.error)}</div><p class="small">You can still add stocks one by one below.</p>`); return; }
      draft = r.holdings.map(h => ({ ticker: h.ticker, name: h.name, sector: h.sector, extra: !!h.symbol, quantity: h.quantity, avg_buy_price: h.avg_buy_price }))
        .concat(r.unresolved.map(u => ({ ticker: "", srcName: u.name, quantity: u.quantity, avg_buy_price: u.avg_buy_price })));
      say(`<div class="ok">${esc(r.message)}</div>${(r.warnings || []).map(w => `<div class="warn" style="margin-top:.5rem">${esc(w)}</div>`).join("")}`);
      review();
    } catch (e) { say(errBox(e)); }
  }
  function onFile(e) {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 8 * 1024 * 1024) { say(`<div class="err">File is larger than 8 MB.</div>`); return; }
    const pdf = /\.pdf$/i.test(f.name) || f.type === "application/pdf", rd = new FileReader();
    rd.onload = () => submit(pdf ? { pdf_base64: String(rd.result).split(",")[1] } : { csv: String(rd.result) });
    pdf ? rd.readAsDataURL(f) : rd.readAsText(f);
  }

  function review() {
    const box = $("#bidup101-review");
    box.innerHTML = `<h2>Review your holdings</h2><div class="card">
    ${draft.length ? `<div class="wrap"><table><tr><th>Stock</th><th>Sector</th><th>Quantity</th><th>Avg buy price (₹)</th><th></th></tr>
    ${draft.map((d, i) => `<tr class="${d.ticker ? "" : "rowbad"}"><td>${d.ticker ? `<b>${esc(d.ticker.replace(/\.(NS|BO)$/, ""))}</b><div class="small">${esc(d.name || "")}</div>`
      : `<div class="small">Couldn't match: <b>${esc(d.srcName)}</b></div><div class="row"><input data-q="${i}" placeholder="Company name or ticker"><button class="btn ghost" data-fix="${i}">Find</button></div>`}</td>
    <td>${esc(d.sector || (d.ticker ? "" : "–"))}</td><td><input class="num" type="number" min="0" step="any" data-i="${i}" data-k="quantity" value="${d.quantity}"></td>
    <td><input class="num" type="number" min="0" step="any" data-i="${i}" data-k="avg_buy_price" value="${d.avg_buy_price}"></td><td><button class="link" data-rm="${i}">Remove</button></td></tr>`).join("")}</table></div>` : `<p class="small">No holdings yet. Upload a file above or add a stock below.</p>`}
    <h3 style="margin-top:1.2rem">Add a stock</h3>
    <div class="row"><input id="bidup101-aq" placeholder="Company name or ticker, e.g. Infosys or RBA"><input class="num" id="bidup101-aqty" type="number" min="0" step="any" placeholder="Qty"><input class="num" id="bidup101-apx" type="number" min="0" step="any" placeholder="Avg price ₹"><button class="btn ghost" id="bidup101-add">Add</button></div>
    <div id="bidup101-addmsg" class="small" style="margin-top:.5rem"></div>
    <hr style="border:0;border-top:1px solid var(--line);margin:1.2rem 0">
    <p class="small">Saving uses this name. Leave it as the suggestion to add a new portfolio, or type an existing name to update it instead.</p>
    <div class="row"><input id="bidup101-pname" value="Portfolio ${Object.keys(S.portfolios).length + 1}" style="max-width:260px"><button class="btn" id="bidup101-save">Save portfolio</button></div><div id="bidup101-savemsg" style="margin-top:.7rem"></div></div>`;
    box.querySelectorAll("input[data-i]").forEach(inp => inp.onchange = () => { draft[+inp.dataset.i][inp.dataset.k] = parseFloat(inp.value) || 0; });
    box.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { draft.splice(+b.dataset.rm, 1); review(); });
    box.querySelectorAll("[data-fix]").forEach(b => b.onclick = async () => {
      const i = +b.dataset.fix, q = box.querySelector(`[data-q="${i}"]`).value; if (!q.trim()) return;
      b.textContent = "…";
      try { const r = await api("/portfolio/resolve", { query: q }); if (r.ok) { Object.assign(draft[i], { ticker: r.ticker, name: r.name, sector: r.sector, extra: !r.curated }); review(); } else { b.textContent = "Find"; alert(r.error); } }
      catch (e) { b.textContent = "Find"; alert(e.message); }
    });
    $("#bidup101-add").onclick = async () => {
      const q = $("#bidup101-aq").value, qty = parseFloat($("#bidup101-aqty").value), px = parseFloat($("#bidup101-apx").value), am = $("#bidup101-addmsg");
      if (!q.trim() || !(qty > 0) || !(px >= 0)) { am.innerHTML = `<span class="neg">Enter a company or ticker, a quantity above 0, and your average buy price.</span>`; return; }
      am.textContent = "Looking it up…";
      try {
        const r = await api("/portfolio/resolve", { query: q });
        if (!r.ok) { am.innerHTML = `<span class="neg">${esc(r.error)}</span>`; return; }
        const ex = draft.find(d => d.ticker === r.ticker);
        if (ex) { ex.avg_buy_price = (ex.quantity * ex.avg_buy_price + qty * px) / (ex.quantity + qty); ex.quantity += qty; }
        else draft.push({ ticker: r.ticker, name: r.name, sector: r.sector, extra: !r.curated, quantity: qty, avg_buy_price: px });
        review();
      } catch (e) { am.innerHTML = `<span class="neg">${esc(e.message)}</span>`; }
    };
    $("#bidup101-save").onclick = () => {
      const ok = draft.filter(d => d.ticker && d.quantity > 0 && d.avg_buy_price >= 0), dropped = draft.length - ok.length, sm = $("#bidup101-savemsg");
      if (!ok.length) { sm.innerHTML = `<div class="err">Add at least one matched holding with a quantity above 0.</div>`; return; }
      const hs = ok.map(d => ({ ticker: d.ticker, quantity: d.quantity, avg_buy_price: d.avg_buy_price, ...(d.extra ? { name: d.name, sector: d.sector } : {}) }));
      let typed = $("#bidup101-pname").value.trim(), n, i;
      if (typed) {
        n = typed;  // typing an existing name on purpose = intentional update of that portfolio
      } else {
        i = Object.keys(S.portfolios).length + 1; n = `Portfolio ${i}`;
        while (S.portfolios[n]) n = `Portfolio ${++i}`;  // blank name -> always a NEW portfolio, never a silent overwrite
      }
      S.portfolios[n] = hs; S.active = n; persist();
      sm.innerHTML = `<div class="ok">Saved ${hs.length} holding${hs.length === 1 ? "" : "s"}${dropped ? ` (${dropped} unmatched row${dropped === 1 ? "" : "s"} left out)` : ""}.</div><p><a class="btn" href="#/home">Open dashboard</a></p>`;
    };
  }
  $("#bidup101-demo").onclick = async () => { try { S.portfolios["Demo portfolio"] = await api("/demo"); S.active = "Demo portfolio"; persist(); location.hash = "#/home"; } catch (e) { say(errBox(e)); } };
  showTab(); review();
};

const FEATURES = [
  { r: "portfolio", ic: "📊", title: "Portfolio", desc: "Track value, P&L and sector exposure for every holding." },
  { r: "simulator", ic: "🧪", title: "Simulator", desc: "Add hypothetical stocks and see how they'd have performed." },
  { r: "screener", ic: "🔎", title: "Screener", desc: "Describe what you want in plain English, we filter the data." },
  { r: "stock", ic: "📈", title: "Stock Detail", desc: "Chart, indicators and news for any supported stock." },
  { r: "gat", ic: "🕸️", title: "Risk Analytics", desc: "Cross-sector risk signals from the GAT model." },
  { r: "compare", ic: "⚖️", title: "Compare", desc: "Put two or more saved portfolios side by side." },
];
function featureGrid() {
  return `<div class="feature-grid">${FEATURES.map(f => `<a class="feature-card" href="#/${f.r}"><span class="ic">${f.ic}</span><h3>${f.title}</h3><p>${f.desc}</p></a>`).join("")}</div>`;
}

V.home = async m => {
  m.innerHTML = `<section class="hero-main reveal">
    <h1>All your investments.<br><span class="tag-accent">One intelligent dashboard.</span></h1>
    <p>Track your portfolio, understand your risk, screen new ideas and ask questions in plain language — all in one place.</p>
    <div class="hero-stats"><div><b>38+</b>stocks covered</div><div><b>9</b>sectors tracked</div><div><b>Free</b>&amp; educational</div></div>
    ${featureGrid()}</section>
  <section class="reveal"><h2>Ask the assistant</h2>${chatBox("bidup101-hc")}</section>
  <section class="card ph reveal" id="bidup101-health">${spin("Analysing your portfolio…")}</section>
  <section class="reveal"><h2 id="bidup101-nl">News for your holdings</h2><div class="card" id="bidup101-news">${spin("Loading news…")}</div></section>`;
  bindChat("bidup101-hc");
  api("/news", { holdings: holdings() }).then(n => { $("#bidup101-nl").textContent = n.label === "Portfolio News" ? "News for your holdings" : "Market News"; $("#bidup101-news").innerHTML = newsHtml(n); })
    .catch(e => $("#bidup101-news").innerHTML = errBox(e));
  try {
    if (!S.universe) S.universe = await api("/universe");
    const o = await api("/overview", { holdings: holdings() }); const p = o.portfolio;
    ingestAlerts(o.risk);
    const sw = p.sector_weights, held = new Set(Object.keys(sw));
    const missingSector = [...new Set(S.universe.map(u => u.sector))].find(s => !held.has(s));
    const suggestion = p.band.level !== "good" && missingSector ? `Adding a stock from ${missingSector} would spread your money out more.` : null;
    const spread = { good: "Your money is spread nicely across sectors.", amber: "A few sectors hold most of your money. If one has a bad stretch, you will feel it.", red: "Most of your money sits in very few sectors, so one bad sector can hurt a lot." }[p.band.level];
    const topW = Math.round(p.top_holding.weight * 100);
    const pts = [["🧭", spread], ["🎯", `Your biggest holding, <b>${esc(tkShort(p.top_holding.ticker))}</b>, is <b>${topW}%</b> of your money.${topW >= 30 ? " That is a lot in one stock." : ""}`]];
    if (p.penny_weight > 0) pts.push(["🪙", `${Math.round(p.penny_weight * 100)}% is in stocks priced under ₹10 (${esc(p.penny_tickers.map(tkShort).join(", "))}). These can be hard to sell quickly.`]);
    if (suggestion) pts.push(["💡", esc(suggestion)]);
    $("#bidup101-health").innerHTML = `<div class="ph-head"><h2>Portfolio Health</h2><span class="ph-asof">${priceLabel(p.prices_as_of)}</span></div>
    <div class="ph-tiles">
      <div class="ph-tile"><span class="ph-lab">Total value</span><b class="ph-num">${inr(p.total_value)}</b><span class="ph-sub ${cls(p.pnl)}">${pct(p.pnl_pct)} (${inr(p.pnl)}) vs what you paid</span></div>
      <div class="ph-tile"><span class="ph-lab">Stocks you hold</span><b class="ph-num">${p.num_holdings}</b><span class="ph-sub">across ${p.num_sectors} sector${p.num_sectors === 1 ? "" : "s"}</span></div>
      <div class="ph-tile ph-wide"><span class="ph-lab">How spread out is your money? <i class="ph-i" tabindex="0" title="HHI is a 0 to 10,000 score. The lower it is, the more evenly your money is spread across sectors.">ⓘ</i></span>
        <span class="band ${p.band.level}">${esc(p.band.label)}</span>${hhiGauge(p.hhi)}<span class="ph-sub">Score ${p.hhi} · lower means more spread out</span></div>
    </div>
    <div class="ph-means"><h3>What this means for you</h3><ul class="ph-points">${pts.map(([ic, t]) => `<li><i>${ic}</i><span>${t}</span></li>`).join("")}</ul>
      <details class="ph-gloss"><summary>New to investing? Quick glossary</summary><dl>
        <dt>Sector</dt><dd>A group of similar companies, like banks or IT firms.</dd>
        <dt>Concentration</dt><dd>How bunched up your money is. Less bunched up usually means less risk.</dd>
        <dt>Profit / loss</dt><dd>How much you have gained or lost compared with what you paid.</dd>
        <dt>Volatility</dt><dd>How much a price jumps around. More jumping means more risk.</dd></dl></details></div>
    <div class="ph-split"><div class="ph-sectors"><h3>Where your money sits <small>tap a sector to see its stocks</small></h3>${clickableBars(sw, p.holdings)}</div>
      <div class="ph-donut"><canvas id="bidup101-donut"></canvas></div></div>
    <div class="ph-risk"><h3>Risk check</h3>${alertCards(o.risk, p)}<a class="ph-link" href="#/gat">Open the risk map →</a></div>`;
    bindSectorBars($("#bidup101-health")); drawDonut("bidup101-donut", sw);
  } catch (e) { $("#bidup101-health").innerHTML = `<h2>Portfolio Health</h2>${errBox(e)}`; }
};

V.portfolio = async m => {
  m.innerHTML = `<section class="reveal"><h1>Portfolio · ${esc(S.active)}</h1><div id="bidup101-pt">${spin()}</div></section>
  <section class="reveal"><div class="card"><h3>Broker sync</h3><p>Live broker sync is <b>Coming Soon</b>. Use <a href="#/import">CSV import</a> for now.</p></div></section>`;
  try {
    const o = await api("/overview", { holdings: holdings() }); const p = o.portfolio;
    $("#bidup101-pt").innerHTML = `<div class="card"><div class="grid g3"><div><div class="small">Value</div><h2>${inr(p.total_value)}</h2></div>
    <div><div class="small">Invested</div><h2>${inr(p.total_cost)}</h2></div><div><div class="small">P&amp;L</div><h2 class="${cls(p.pnl)}">${inr(p.pnl)} (${pct(p.pnl_pct)})</h2></div></div>
    <p class="small">${priceLabel(p.prices_as_of)}${o.market.quote_error ? " · Refresh issue, showing last known prices." : ""}</p>
    <div class="wrap"><table><tr><th>Stock</th><th>Sector</th><th>Qty</th><th>Avg cost</th><th>Price</th><th>Day</th><th>P&amp;L</th><th>Weight</th></tr>
    ${p.holdings.map(h => `<tr><td><a href="#/stock/${h.ticker}"><b>${h.ticker}</b></a>${h.penny ? ' <span class="sub-flag" title="Price under ₹10">🪙</span>' : ""}<div class="small">${esc(h.name)}</div></td><td>${h.sector}</td><td>${h.quantity}</td><td>${inr(h.avg_buy_price)}</td>
    <td>${inr(h.price)}${!h.price_found ? ' <span class="small" title="No live price found, cost price shown">(cost)</span>' : h.stale ? ' <span class="small" title="Last known price">*</span>' : ""}</td><td class="${cls(h.day_change_pct || 0)}">${pct(h.day_change_pct)}</td><td class="${cls(h.pnl)}">${pct(h.pnl_pct)}</td><td>${(h.weight * 100).toFixed(1)}%</td></tr>`).join("")}</table></div></div>
    <div class="card" style="margin-top:1rem"><h3>Sector exposure</h3>${bars(p.sector_weights)}</div>`;
  } catch (e) { $("#bidup101-pt").innerHTML = errBox(e); }
};

V.chat = async m => { m.innerHTML = `<section class="reveal"><h1>Chat</h1>${chatBox("bidup101-cc", true)}</section>`; bindChat("bidup101-cc"); };

V.screener = async m => {
  const ex = ["IT and banking stocks with RSI below 40", "Low risk pharma or FMCG", "Oversold stocks excluding metals", "High risk energy stocks"];
  m.innerHTML = `<section class="reveal"><h1>Stock Screener</h1><p>Describe what you're looking for in plain English.</p><div class="card">
  <div class="row"><input id="bidup101-sq" placeholder="e.g. low risk IT stocks with RSI below 45"><button class="btn" id="bidup101-sgo">Screen</button></div>
  <div class="chips">${ex.map(x => `<button class="chip">${esc(x)}</button>`).join("")}</div></div><div id="bidup101-sres" style="margin-top:1rem"></div></section>`;
  const run = async q => {
    if (!q.trim()) return; $("#bidup101-sres").innerHTML = spin("Screening…");
    try {
      const r = await api("/screener", { query: q });
      $("#bidup101-sres").innerHTML = `<div class="card"><p class="small">Understood as: <b>${esc(r.interpreted_as)}</b> (parsed by ${r.parser}) · ${r.count} match${r.count === 1 ? "" : "es"}</p>
      <div class="wrap"><table><tr><th>Stock</th><th>Sector</th><th>Price</th><th>RSI</th><th>1M</th><th>Volatility</th><th>Risk</th></tr>${r.results.map(x => `<tr><td><a href="#/stock/${x.ticker}"><b>${x.ticker}</b></a><div class="small">${esc(x.name)}</div></td><td>${x.sector}</td><td>${inr(x.price)}</td><td>${x.rsi ?? "–"}</td><td class="${cls(x.return_1m_pct)}">${pct(x.return_1m_pct)}</td><td>${x.volatility_pct}%</td><td>${x.risk}</td></tr>`).join("")}</table></div>
      <p class="small">${esc(r.note)}</p></div>`;
    } catch (e) { $("#bidup101-sres").innerHTML = errBox(e); }
  };
  $("#bidup101-sgo").onclick = () => run($("#bidup101-sq").value);
  $("#bidup101-sq").onkeydown = e => { if (e.key === "Enter") run(e.target.value); };
  m.querySelectorAll(".chip").forEach(c => c.onclick = () => { $("#bidup101-sq").value = c.textContent; run(c.textContent); });
};

V.stock = async (m, arg) => {
  if (!S.universe) { try { S.universe = await api("/universe"); } catch (e) { m.innerHTML = errBox(e); return; } }
  ensureTickerDatalist();
  const t = (arg || "").toUpperCase();
  m.innerHTML = `<section class="reveal"><h1>Stock Detail</h1><div class="row">${tickerPickerHtml("bidup101-ssel", t)}</div></section><div id="bidup101-sd"></div>`;
  const go = () => { const r = resolveTickerInput($("#bidup101-ssel").value); if (r) location.hash = "#/stock/" + r; };
  $("#bidup101-ssel").onchange = go;
  $("#bidup101-ssel").onkeydown = e => { if (e.key === "Enter") go(); };
  if (!t) { $("#bidup101-sd").innerHTML = `<p>Pick a stock to see its chart, indicators, news and a portfolio what-if.</p>`; return; }
  $("#bidup101-sd").innerHTML = spin();
  const load = async amount => {
    try {
      const d = await api("/stock/" + t, { holdings: holdings(), amount });
      const i = d.indicators, q = d.quote;
      $("#bidup101-sd").innerHTML = `<section class="reveal card"><div class="row" style="justify-content:space-between"><div><h2>${d.ticker} · ${esc(d.name)}</h2><span class="small">${d.sector}</span></div>
      <div><h2>${inr(q ? q.price : i.price)} <span class="${cls(q ? q.change_pct : 0)}">${q ? pct(q.change_pct, 2) : ""}</span></h2><span class="small">${q ? priceLabel(q.as_of) : ""}${q && q.stale ? " · last known price" : ""}</span></div></div>
      <div style="height:320px"><canvas id="bidup101-ch"></canvas></div></section>
      <section class="reveal"><h2>Indicators in plain language</h2><div class="grid g3">${Object.entries(i.explanations).map(([k, v]) => `<div class="card"><h3 style="font-size:1rem">${esc(k)}</h3><p>${esc(v)}</p></div>`).join("")}</div>
      <p class="small">Indicators describe past price behaviour. They are not predictions or recommendations.</p></section>
      <section class="reveal"><h2>What if this stock were added to my portfolio?</h2><div class="card"><div class="row"><input id="bidup101-amt" type="number" min="0" placeholder="Amount in ₹, e.g. 50000" value="${amount || ""}"><button class="btn" id="bidup101-sim">Simulate</button></div>
      <p id="bidup101-simout">${d.impact ? esc(d.impact.text) : '<span class="small">Enter an amount to see how your sector exposure and concentration would change (illustration only).</span>'}</p></div></section>
      <section class="reveal"><h2>News</h2><div class="card">${newsHtml({ items: d.news.items, errors: d.news.error ? [d.news.error] : [] })}</div></section>`;
      $("#bidup101-sim").onclick = () => load(parseFloat($("#bidup101-amt").value) || 0);
      const c = i.chart; if (S.chart) S.chart.destroy();
      S.chart = new Chart($("#bidup101-ch"), { type: "line", data: { labels: c.dates, datasets: [
        { label: "Close", data: c.close, borderColor: cv("--pri"), borderWidth: 2, pointRadius: 0, tension: .1 },
        { label: "20d avg", data: c.sma, borderColor: cv("--ink"), borderWidth: 1, pointRadius: 0, borderDash: [4, 4] },
        { label: "Upper band", data: c.upper, borderColor: cv("--mute"), borderWidth: 1, pointRadius: 0 },
        { label: "Lower band", data: c.lower, borderColor: cv("--mute"), borderWidth: 1, pointRadius: 0, fill: "-1", backgroundColor: cv("--line") }] },
        options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false }, scales: { x: { ticks: { maxTicksLimit: 8, color: cv("--mute") }, grid: { color: cv("--line") } }, y: { ticks: { color: cv("--mute") }, grid: { color: cv("--line") } } }, plugins: { legend: { labels: { color: cv("--ink") } } } } });
      reveal();
    } catch (e) { $("#bidup101-sd").innerHTML = errBox(e); }
  };
  load(0);
};

/* ---------- Cross-Sector map (csm-): approved design, data wired to /overview ---------- */
const CSM_LAYOUT = { "Crude Oil": [90, 60], "Energy": [90, 175], "Metals": [90, 290], "Infra": [90, 405],
  "Banking": [400, 70], "IT": [400, 185], "Pharma": [400, 300], "Telecom": [400, 415], "Auto": [710, 70], "FMCG": [710, 185] };
const CSM_EXTRA_POS = [[710, 300], [710, 415]];   // sectors missing from the layout go in the right column
const CSM_MIN_CORR = 0.4, CSM_MAX_LINKS = 8;      // evidence rule: only links with real co-movement that end in money you hold
const CSM_COL = { decline: "var(--csm-red)", exposed: "var(--csm-amb)", calm: "var(--csm-grn)" };
const CSM_TXT = { decline: "Sharp recent decline", exposed: "Exposed through this link", calm: "Calm" };
const CSM_WHY = {   // short plain-language "why", keyed "from->to"; pairs not listed use a generic line
  "Crude Oil->Energy": ["Oil price sets energy firms' revenue per barrel", "Price swings hit their earnings fast"],
  "Energy->Banking": ["Energy firms owe banks large loans", "Lower profits make repaying harder", "Banks set aside more for bad loans"],
  "Infra->Energy": ["Infra firms build pipelines and power plants", "Slower spending delays new energy projects", "Energy firms get fewer orders"],
  "Infra->Metals": ["Construction is a top buyer of steel", "Fewer projects mean weaker metal demand", "Metal earnings come under pressure"],
  "Auto->FMCG": ["The same households buy cars and daily goods", "Tight budgets cut both", "A weak auto mood spreads to FMCG"],
  "Banking->IT": ["Banks are big clients of IT firms", "Tighter bank budgets slow new IT deals"],
  "Banking->Auto": ["Most vehicles are bought on loans", "Less lending means fewer buyers", "Auto sales slow down"],
  "Banking->Infra": ["Infra projects rely on bank funding", "When banks pull back, projects stall"],
  "Energy->Auto": ["Fuel prices set the cost of owning a vehicle", "Big swings change what people buy"],
  "Crude Oil->Auto": ["Petrol and diesel prices change running costs", "That can shift demand for new vehicles"],
  "Metals->Auto": ["Steel is a major input cost for carmakers", "Metal price swings squeeze auto margins"],
  "Metals->Infra": ["Metals are a big part of construction cost", "Price swings change project budgets"],
  "Energy->Metals": ["Making steel and aluminium needs lots of energy", "Energy price moves change metal costs"],
  "Infra->Banking": ["Banks lend heavily to infra projects", "Stalled projects make loans harder to repay"],
  "Metals->Banking": ["Metal firms borrow heavily from banks", "Falling earnings make repayment harder"]
};
function csmBuild(risk, p) {
  const sw = p.sector_weights || {}, nodeBy = {}, tickers = {};
  (risk.nodes || []).forEach(n => nodeBy[n.node] = n);
  (p.holdings || []).forEach(h => (tickers[h.sector] = tickers[h.sector] || []).push(String(h.ticker).replace(/\.(NS|BO)$/, "")));
  const S = {};
  const mk = (name, x, y) => { S[name] = { n: name, x, y, w: +((sw[name] || 0) * 100).toFixed(1), st: "calm", h: tickers[name] || [] }; };
  Object.keys(CSM_LAYOUT).forEach(nm => { if (nodeBy[nm]) mk(nm, CSM_LAYOUT[nm][0], CSM_LAYOUT[nm][1]); });
  const extras = [...Object.keys(nodeBy).filter(n => !S[n]), ...Object.keys(sw).filter(n => !nodeBy[n] && !S[n])];
  extras.slice(0, CSM_EXTRA_POS.length).forEach((nm, i) => mk(nm, CSM_EXTRA_POS[i][0], CSM_EXTRA_POS[i][1]));
  const hidden = Math.max(0, extras.length - CSM_EXTRA_POS.length);
  Object.values(S).forEach(s => { const n = nodeBy[s.n]; if (n && n.z5 <= -1 && n.stress >= 0.5) s.st = "decline"; });
  // keep one direction per pair (the more stressed source), then only links that end in a sector you hold
  const best = {};
  (risk.edges || []).forEach(e => {
    if (!S[e.source] || !S[e.target] || !nodeBy[e.source] || e.correlation < CSM_MIN_CORR) return;
    const key = [e.source, e.target].sort().join("|");
    const sc = (S[e.source].st === "decline" ? 10 : 0) + nodeBy[e.source].stress + e.attention / 10;
    if (!best[key] || sc > best[key].sc) best[key] = { e, sc };
  });
  const L = Object.values(best).map(x => x.e).filter(e => S[e.target].w > 0)
    .map(e => ({ a: e.source, b: e.target, s: Math.min(1, e.correlation), act: S[e.source].st === "decline", corr: e.correlation, z5: nodeBy[e.source].z5 }))
    .sort((x, y) => (y.act - x.act) || (y.s - x.s)).slice(0, CSM_MAX_LINKS);
  L.forEach(l => { if (l.act && S[l.b].st === "calm") S[l.b].st = "exposed"; });
  return { S, L, total: p.total_value, hidden };
}
function csmMount(root, risk, p, untrained) {
  const { S, L, total, hidden } = csmBuild(risk, p);
  const R = id => S[id].w ? Math.min(44, 16 + S[id].w * .55) : 17;
  const csmInr = w => "₹" + Math.round(total * w / 100).toLocaleString("en-IN");
  const curve = (a, b) => { const A = S[a], B = S[b], dx = B.x - A.x, dy = B.y - A.y;
    for (const id in S) { if (id === a || id === b) continue; const s = S[id], d2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((s.x - A.x) * dx + (s.y - A.y) * dy) / d2));
      if (Math.hypot(s.x - (A.x + t * dx), s.y - (A.y + t * dy)) < R(id) + 22) return (-dy * (s.x - A.x) + dx * (s.y - A.y)) > 0 ? -70 : 70; }
    return 0; };
  const strength = c => c >= .7 ? [5, "Very strong"] : c >= .6 ? [4, "Strong"] : c >= .5 ? [3, "Moderate"] : c >= .45 ? [2, "Mild"] : [1, "Weak"];
  L.forEach(l => { l.c = curve(l.a, l.b);
    l.why = CSM_WHY[l.a + "->" + l.b] || [`${S[l.a].n} and ${S[l.b].n} often move together`, `So pressure on ${S[l.a].n} can reach ${S[l.b].n}`];
    [l.n, l.lab] = strength(l.corr);
    l.ev = `They moved together over the last ~120 trading days (correlation ${l.corr.toFixed(2)}).` + (l.act ? ` ${S[l.a].n} fell ${Math.abs(l.z5).toFixed(1)}σ in the last 5 days (σ = how unusual a move is).` : ""); });
  const path = l => { const A = S[l.a], B = S[l.b], dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy), ux = dx / d, uy = dy / d;
    const x1 = A.x + ux * (R(l.a) + 5), y1 = A.y + uy * (R(l.a) + 5), x2 = B.x - ux * (R(l.b) + 10), y2 = B.y - uy * (R(l.b) + 10);
    return `M${x1},${y1} Q${(x1 + x2) / 2 - uy * l.c},${(y1 + y2) / 2 + ux * l.c} ${x2},${y2}`; };
  let svg = `<svg viewBox="0 0 800 520" role="img" aria-label="Map of how sectors are connected"><defs>
<marker id="csm-mr" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" style="fill:var(--csm-red)"/></marker>
<marker id="csm-mg" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" style="fill:var(--csm-ghost)"/></marker></defs>`;
  L.forEach((l, i) => { svg += `<g class="csm-lk" data-i="${i}"><path class="csm-edge${l.act ? " csm-act" : ""}" d="${path(l)}" style="stroke:${l.act ? "var(--csm-red)" : "var(--csm-ghost)"};stroke-width:${1.5 + l.s * 4}" marker-end="url(#${l.act ? "csm-mr" : "csm-mg"})"/>
 <path class="csm-hit" d="${path(l)}" tabindex="0" role="button" aria-label="${esc(S[l.a].n)} to ${esc(S[l.b].n)}, ${l.lab} link"/></g>`; });
  Object.keys(S).forEach((id, k) => { const s = S[id], own = s.w > 0;
    svg += `<g class="csm-node" data-id="${esc(id)}" style="animation-delay:${k * 45}ms">${s.st === "decline" ? `<circle class="csm-pulse" cx="${s.x}" cy="${s.y}" r="${R(id)}" style="stroke:var(--csm-red)"/>` : ""}
 <circle cx="${s.x}" cy="${s.y}" r="${R(id)}" style="fill:${own ? CSM_COL[s.st] : "none"};fill-opacity:.18;stroke:${own ? CSM_COL[s.st] : "var(--csm-ghost)"};stroke-width:${own ? 3 : 2}" ${own ? "" : 'stroke-dasharray="4 4"'}/>
 ${own ? `<text x="${s.x}" y="${s.y + 4}" text-anchor="middle" font-size="12" font-weight="600" style="fill:var(--csm-ink)">${Math.round(s.w)}%</text>` : ""}
 <text x="${s.x}" y="${s.y + R(id) + 18}" text-anchor="middle" font-size="14" font-weight="${own ? 600 : 400}" style="fill:${own ? "var(--csm-ink)" : "var(--csm-mute)"}">${esc(s.n)}</text></g>`; });
  svg += "</svg>";
  root.innerHTML = `<div class="csm-root"><h2 class="csm-h1">How your sectors affect each other</h2>
  <p class="csm-sub">Tap a link to see how trouble in one sector can reach your money.</p>
  <div class="csm-grid"><div class="csm-card"><div class="csm-mapbox" id="csm-map">${svg}<div class="csm-tip" id="csm-tip" hidden></div></div>
    <div class="csm-legend"><span><i class="csm-dot" style="background:var(--csm-red)"></i>Sharp recent decline</span>
      <span><i class="csm-dot" style="background:var(--csm-amb)"></i>Exposed through a link</span>
      <span><i class="csm-dot" style="background:var(--csm-grn)"></i>Calm</span>
      <span><i class="csm-dot" style="border:2px dashed var(--csm-ghost)"></i>Not in your portfolio</span>
      <span>Circle size = your share · Moving dashes = where pressure flows</span>
      ${hidden ? `<span>+${hidden} other sector${hidden > 1 ? "s" : ""} you hold ${hidden > 1 ? "aren't" : "isn't"} shown</span>` : ""}</div></div>
  <div class="csm-card"><div class="csm-chips" id="csm-chips"></div><div id="csm-panel" aria-live="polite"></div>
    <p class="csm-note">${untrained ? "Illustrative while the model is untrained: lines come from recent price co-movement, explanations from general economics. Not a prediction."
      : "Lines come from recent price co-movement; explanations are general economics. Not a prediction."}</p></div></div></div>`;
  const chips = root.querySelector("#csm-chips"), panel = root.querySelector("#csm-panel"), tip = root.querySelector("#csm-tip"), box = root.querySelector("#csm-map");
  let sel = 0;
  const show = (ls, ns) => { root.querySelectorAll(".csm-lk").forEach(g => g.classList.toggle("csm-dim", !ls.has(+g.dataset.i)));
    root.querySelectorAll(".csm-node").forEach(n => n.classList.toggle("csm-dim", !ns.has(n.dataset.id))); };
  const showLink = i => show(new Set([i]), new Set([L[i].a, L[i].b]));
  const showNode = id => { const ls = new Set(), ns = new Set([id]); L.forEach((l, i) => { if (l.a === id || l.b === id) { ls.add(i); ns.add(l.a); ns.add(l.b); } }); show(ls, ns); };
  const hot = i => root.querySelectorAll(".csm-lk").forEach(g => g.classList.toggle("csm-hot", +g.dataset.i === i));
  const tipAt = (html, e) => { tip.innerHTML = html; tip.hidden = false; const r = box.getBoundingClientRect();
    tip.style.left = Math.min(r.width - 12, Math.max(12, e.clientX - r.left)) + "px"; tip.style.top = (e.clientY - r.top - 14) + "px"; };
  const rest = () => { showLink(sel); hot(-1); root.querySelectorAll(".csm-node").forEach(n => n.classList.remove("csm-hv")); tip.hidden = true; };
  const end = (id, role) => { const s = S[id]; return `<div class="csm-end"><i class="csm-l" style="background:${s.w > 0 ? CSM_COL[s.st] : "var(--csm-ghost)"}"></i><b>${esc(s.n)}</b><small>${role} · ${CSM_TXT[s.st]}</small></div>`; };
  const pick = i => { sel = i; const l = L[i], A = S[l.a], B = S[l.b]; showLink(i);
    root.querySelectorAll(".csm-lk").forEach(g => g.classList.toggle("csm-sel", +g.dataset.i === i));
    chips.querySelectorAll(".csm-chip").forEach(c => c.setAttribute("aria-pressed", +c.dataset.i === i));
    panel.innerHTML = `<h3 class="csm-h2">${esc(A.n)} → ${esc(B.n)}<span class="csm-badge ${l.act ? "csm-b-act" : "csm-b-bg"}">${l.act ? "Active signal" : "Background link"}</span></h3>
    <div class="csm-meter"><span>Link strength</span><span class="csm-dots" aria-hidden="true">${[1, 2, 3, 4, 5].map(k => `<i class="${k <= l.n ? "on" : ""}"></i>`).join("")}</span><b>${l.lab}</b></div>
    <div class="csm-path">${end(l.a, "Starts here")}<ol class="csm-steps">${l.why.map((t, k) => `<li><i>${k + 1}</i><span>${esc(t)}</span></li>`).join("")}</ol>${end(l.b, "Lands here")}</div>
    <div class="csm-yours"><b class="csm-big">${B.w}%</b><span>of your money (${csmInr(B.w)}) is in <b>${esc(B.n)}</b>${B.h.length ? `<em>${esc(B.h.join(", "))}</em>` : ""}</span></div>
    <details class="csm-more"><summary>Show the evidence</summary><p>${esc(l.ev)}</p></details>`; };
  if (!L.length) { panel.innerHTML = `<h3 class="csm-h2">No strong links right now</h3><p class="csm-me">We only show links where two sectors moved together (correlation of at least ${CSM_MIN_CORR.toFixed(2)}) and the pressure can land in a sector you hold. None qualify at the moment.</p>`; return; }
  const linkTip = i => `<b>${esc(S[L[i].a].n)} → ${esc(S[L[i].b].n)}</b><span>${L[i].lab} link · ${L[i].act ? "active signal" : "background"}</span><em>Click to open</em>`;
  L.forEach((l, i) => { const b = document.createElement("button"); b.className = "csm-chip"; b.dataset.i = i;
    b.innerHTML = `<i class="csm-dot" style="background:${l.act ? "var(--csm-red)" : "var(--csm-ghost)"}"></i>${esc(S[l.a].n)} → ${esc(S[l.b].n)}`;
    b.onclick = () => pick(i); b.onmouseenter = b.onfocus = () => { showLink(i); hot(i); }; b.onmouseleave = b.onblur = rest; chips.appendChild(b); });
  root.querySelectorAll(".csm-lk").forEach(g => { const h = g.querySelector(".csm-hit"), i = +g.dataset.i;
    h.onclick = () => pick(i);
    h.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(i); } };
    h.onmouseenter = e => { showLink(i); hot(i); tipAt(linkTip(i), e); }; h.onmousemove = e => tipAt(linkTip(i), e); h.onmouseleave = rest;
    h.onfocus = () => { showLink(i); hot(i); }; h.onblur = rest; });
  root.querySelectorAll(".csm-node").forEach(n => { const id = n.dataset.id, s = S[id];
    const html = `<b>${esc(s.n)}</b><span>${s.w > 0 ? s.w + "% of your money" : "Not in your portfolio"} · ${CSM_TXT[s.st]}</span>`;
    n.onmouseenter = e => { showNode(id); n.classList.add("csm-hv"); tipAt(html, e); }; n.onmousemove = e => tipAt(html, e); n.onmouseleave = rest; });
  pick(0);
}

V.gat = async m => {
  if (!holdings().length) { m.innerHTML = `<section class="reveal"><h1>Cross-Sector Risk (GAT)</h1><div class="card"><p>Add your holdings first to see how your sectors affect each other.</p><a class="btn" href="#/import">Import your portfolio</a></div></section>`; return; }
  m.innerHTML = `<section class="reveal"><h1>Cross-Sector Risk (GAT)</h1><div id="bidup101-g">${spin()}</div></section>`;
  try {
    const o = await api("/overview", { holdings: holdings() }), r = o.risk;
    if (r.error) { $("#bidup101-g").innerHTML = errBox(r.error); return; }
    ingestAlerts(r);
    $("#bidup101-g").innerHTML = `<div class="card"><h3>Your risk signals</h3><p class="small">In plain language: which parts of your portfolio could be affected by stress in a related sector.</p>${alertsHtml(r)}${disclosure(r)}</div>
    <div id="csm-mount" style="margin-top:1rem"></div>
    <details class="card" style="margin-top:1rem"><summary style="cursor:pointer;font-weight:700">Technical details (for advanced users)</summary>
    <div style="margin-top:1rem"><p class="small">Method: <b>${esc(r.method)}</b> · data as of ${r.as_of} · alert threshold ${r.threshold}</p>
    <h4 style="margin-top:1rem">Stress by sector</h4><p class="small">Stress = recent decline or unusual volatility. Model score = chance-like signal of near-term adverse move after graph propagation.</p>
    <div class="wrap"><table><tr><th>Node</th><th>Stress</th><th>Model score</th><th>5d move (σ)</th><th>Vol ratio</th></tr>${r.nodes.slice().sort((a, b) => b.score - a.score).map(n => `<tr><td>${esc(n.node)}</td><td>${n.stress}</td><td><b>${n.score}</b></td><td>${n.z5}</td><td>${n.vol_ratio}</td></tr>`).join("")}</table></div>
    <h4 style="margin-top:1rem">Strongest links (attention)</h4><div class="wrap"><table><tr><th>Affected</th><th>Influenced by</th><th>Attention</th><th>Correlation</th></tr>${r.edges.slice(0, 12).map(e => `<tr><td>${esc(e.target)}</td><td>${esc(e.source)}</td><td>${e.attention}</td><td>${e.correlation}</td></tr>`).join("")}</table></div>
    ${r.trained ? `<h4 style="margin-top:1rem">Held-out test metrics</h4><pre class="md">${esc(JSON.stringify(r.metrics, null, 2))}</pre>` : ""}</div></details>`;
    csmMount($("#csm-mount"), r, o.portfolio, !r.trained);
  } catch (e) { $("#bidup101-g").innerHTML = errBox(e); }
};

V.compare = async m => {
  const names = Object.keys(S.portfolios);
  m.innerHTML = `<section class="reveal"><h1>Portfolio Comparison</h1><div class="card"><p>Select 2–4 saved portfolios (each CSV import is saved by name).</p>
  ${names.map(n => `<label style="display:block"><input type="checkbox" class="bidup101-cmp" value="${esc(n)}" ${n === S.active ? "checked" : ""}> ${esc(n)} <span class="small">(${S.portfolios[n].length} holdings)</span></label>`).join("")}
  <p><button class="btn" id="bidup101-cgo">Compare</button> <a href="#/import">Import another</a></p></div><div id="bidup101-cres" style="margin-top:1rem"></div></section>`;
  $("#bidup101-cgo").onclick = async () => {
    const sel = [...document.querySelectorAll(".bidup101-cmp:checked")].map(x => x.value);
    if (sel.length < 2 || sel.length > 4) { $("#bidup101-cres").innerHTML = `<div class="warn">Please select between 2 and 4 portfolios.</div>`; return; }
    $("#bidup101-cres").innerHTML = spin("Comparing…");
    try {
      const r = await api("/compare", { portfolios: sel.map(n => ({ name: n, holdings: S.portfolios[n] })) });
      const secs = [...new Set(r.flatMap(x => Object.keys(x.portfolio.sector_weights)))];
      const row = (l, f) => `<tr><th>${l}</th>${r.map(x => `<td>${f(x)}</td>`).join("")}</tr>`;
      $("#bidup101-cres").innerHTML = `<div class="card wrap"><table><tr><th></th>${r.map(x => `<th>${esc(x.name)}</th>`).join("")}</tr>
      ${row("Value", x => inr(x.portfolio.total_value))}${row("Holdings", x => x.portfolio.num_holdings)}
      ${row("Concentration", x => `<span class="band ${x.portfolio.band.level}">${esc(x.portfolio.band.label)}</span> <span class="small">HHI ${x.portfolio.hhi}</span>`)}
      ${secs.map(s => row(s, x => ((x.portfolio.sector_weights[s] || 0) * 100).toFixed(1) + "%")).join("")}
      ${row("Risk signals", x => (x.risk.alerts || []).map(a => `<div class="alert ${a.level}">${esc(a.text)}</div>`).join("") || "None")}</table></div>`;
    } catch (e) { $("#bidup101-cres").innerHTML = errBox(e); }
  };
};

V.simulator = async m => {
  if (!S.universe) { try { S.universe = await api("/universe"); } catch (e) { m.innerHTML = errBox(e); return; } }
  ensureTickerDatalist();
  let rows = [{ ticker: "", quantity: "" }];
  const haveBase = holdings().length > 0;
  m.innerHTML = `<section class="reveal"><h1>Portfolio Simulator</h1>
  <p>${haveBase ? `See what would change if you added these stocks to your <b>${esc(S.active)}</b> portfolio — using real historical prices, not predictions.`
    : "No saved portfolio yet, so this simulates a standalone mini-portfolio of just the stocks you add below."}</p>
  <div class="card"><div id="bidup101-simrows"></div>
  <button class="btn ghost" id="bidup101-simadd">+ Add another stock</button>
  <div class="row" style="margin-top:1rem"><label class="small">Look back over&nbsp;
    <select id="bidup101-simperiod"><option value="3m">3 months</option><option value="6m">6 months</option>
    <option value="1y" selected>1 year</option><option value="3y">3 years</option></select></label>
    <button class="btn" id="bidup101-simgo">Run simulation</button></div></div>
  <div id="bidup101-simres" style="margin-top:1rem"></div></section>`;
  const rowsEl = $("#bidup101-simrows");
  const drawRows = () => { rowsEl.innerHTML = rows.map((r, i) => `<div class="sim-row">
    <input data-i="${i}" class="sim-t" list="bidup101-tickerlist" autocomplete="off" placeholder="Type a stock name or ticker…" value="${esc(r.display || "")}">
    <input data-i="${i}" class="sim-q" type="number" min="1" placeholder="Quantity" value="${r.quantity}">
    <button class="remove-btn" data-i="${i}">✕</button></div>`).join("");
    rowsEl.querySelectorAll(".sim-t").forEach(inp => { inp.oninput = () => { const row = rows[inp.dataset.i]; row.display = inp.value; row.ticker = resolveTickerInput(inp.value); }; });
    rowsEl.querySelectorAll(".sim-q").forEach(inp => inp.oninput = () => rows[inp.dataset.i].quantity = inp.value);
    rowsEl.querySelectorAll(".remove-btn").forEach(b => b.onclick = () => { rows.splice(b.dataset.i, 1); if (!rows.length) rows.push({ ticker: "", quantity: "" }); drawRows(); });
  };
  drawRows();
  $("#bidup101-simadd").onclick = () => { rows.push({ ticker: "", quantity: "" }); drawRows(); };
  $("#bidup101-simgo").onclick = async () => {
    const unmatched = rows.filter(r => r.display && !r.ticker);
    if (unmatched.length) { $("#bidup101-simres").innerHTML = `<div class="warn">Pick a stock from the suggestions for: ${esc(unmatched.map(r => r.display).join(", "))}.</div>`; return; }
    const additions = rows.filter(r => r.ticker && parseFloat(r.quantity) > 0).map(r => ({ ticker: r.ticker, quantity: parseFloat(r.quantity), avg_buy_price: 0 }));
    if (!additions.length) { $("#bidup101-simres").innerHTML = `<div class="warn">Add at least one stock with a quantity.</div>`; return; }
    $("#bidup101-simres").innerHTML = spin("Simulating…");
    try {
      const r = await api("/simulate", { base_holdings: holdings(), additions, period: $("#bidup101-simperiod").value });
      const c = Chart.getChart("bidup101-simch"); if (c) c.destroy();
      $("#bidup101-simres").innerHTML = `<div class="card">
        <p class="small">Comparing <b>your portfolio today</b> against <b>your portfolio + what you just added</b>, over the real price history of that period.</p>
        <div class="grid g3" style="margin:1rem 0">
          <div class="stat-box"><span class="small">If you add these stocks</span><b class="${cls(r.combined_total_return_pct)}">${pct(r.combined_total_return_pct)}</b></div>
          ${r.base_total_return_pct != null ? `<div class="stat-box"><span class="small">Your portfolio today</span><b class="${cls(r.base_total_return_pct)}">${pct(r.base_total_return_pct)}</b></div>` : ""}
          <div class="stat-box"><span class="small">Worst drop along the way</span><b class="neg">${pct(r.max_drawdown_pct)}</b></div>
        </div>
        <div style="height:300px"><canvas id="bidup101-simch"></canvas></div>
        <h3 style="margin-top:1.5rem">Portfolio Health: before vs. after</h3>
        <div class="vs-health">
          ${r.base_health ? `<div><div class="small">Your portfolio today</div><span class="band ${r.base_health.band.level}">${esc(r.base_health.band.label)}</span><p class="small">HHI ${r.base_health.hhi} · ${inr(r.base_health.total_value)}</p></div>` : `<div><div class="small">Your portfolio today</div><p class="small">No existing portfolio loaded.</p></div>`}
          <div><div class="small">If you add these stocks</div><span class="band ${r.combined_health.band.level}">${esc(r.combined_health.band.label)}</span><p class="small">HHI ${r.combined_health.hhi} · ${inr(r.combined_health.total_value)}</p></div>
        </div>
        <p class="small" style="margin-top:1rem">${esc(r.note)}</p></div>`;
      const datasets = [{ label: "If you add these stocks", data: r.combined_pct, borderColor: cv("--pri"), borderWidth: 2, pointRadius: 0 }];
      if (r.base_pct) datasets.push({ label: "Your portfolio today", data: r.base_pct, borderColor: cv("--mute"), borderWidth: 2, pointRadius: 0, borderDash: [4, 4] });
      new Chart($("#bidup101-simch"), { type: "line", data: { labels: r.dates, datasets },
        options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
        scales: { x: { ticks: { maxTicksLimit: 8, color: cv("--mute") }, grid: { color: cv("--line") } }, y: { ticks: { callback: v => v + "%", color: cv("--mute") }, grid: { color: cv("--line") } } }, plugins: { legend: { labels: { color: cv("--ink") } } } } });
    } catch (e) { $("#bidup101-simres").innerHTML = errBox(e); }
  };
};


V.settings = async m => {
  m.innerHTML = `<section class="reveal"><h1>Settings</h1><div class="card"><label><input type="checkbox" id="bidup101-nt" ${S.notifyOn ? "checked" : ""}> Show alert notifications</label>
  <p class="small">Notifications are <b>simulated on a timer</b>: this page re-checks your risk signals every 60 seconds while open. There is no background push service.</p>
  <p><b>Saved portfolios:</b> ${Object.keys(S.portfolios).map(esc).join(", ") || "none"}</p>
  <button class="btn ghost" id="bidup101-clr">Delete all data stored in this browser</button></div></section>`;
  $("#bidup101-nt").onchange = e => { S.notifyOn = e.target.checked; save("bidup101_notify", S.notifyOn); };
  $("#bidup101-clr").onclick = () => { if (confirm("Delete all saved portfolios and alerts from this browser?")) { Object.keys(localStorage).filter(k => k.startsWith("bidup101_")).forEach(k => localStorage.removeItem(k)); S.portfolios = {}; S.active = null; S.alerts = []; location.hash = "#/import"; location.reload(); } };
};

/* ---------- notifications (simulated on a timer) ---------- */
function ingestAlerts(risk) {
  let added = 0;
  (risk.alerts || []).forEach(a => { if (!S.seen.has(a.key)) { S.seen.add(a.key); S.alerts.unshift({ ...a, at: new Date().toISOString() }); added++; if (S.notifyOn) toast(`${a.sector}: ${alertWhy(a)}`); } });
  S.alerts = S.alerts.slice(0, 30); save("bidup101_alerts", S.alerts); save("bidup101_seen", [...S.seen]);
  const b = $("#bidup101-badge"); if (added) { b.textContent = Number(b.textContent || 0) + added; b.hidden = false; }
}
setInterval(async () => { if (!S.active || document.hidden) return; try { ingestAlerts((await api("/overview", { holdings: holdings() })).risk); } catch {} }, 60000);
$("#bidup101-bell").onclick = () => {
  const p = $("#bidup101-notif"); p.hidden = !p.hidden; $("#bidup101-badge").hidden = true; $("#bidup101-badge").textContent = "0";
  const items = S.alerts.slice(0, 6).map(a => `<button class="al-card ${a.level}" type="button"><span class="al-pill">${a.level === "Elevated" ? "High" : "Watch"}</span><div><b>${esc(a.sector)}</b><span class="al-sub"> · ${ago(a.at)}</span><small>${esc(alertWhy(a))}</small><div class="al-full" hidden>${esc(a.text)}</div></div></button>`).join("");
  p.innerHTML = `<div class="al-head"><b>Alerts</b>${S.alerts.length ? `<button class="link" id="bidup101-clrA" type="button">Clear</button>` : ""}</div>${items || '<p class="small">Nothing to flag right now.</p>'}<p class="small al-foot">Checked every minute while this page is open. Tap an alert for details.</p>`;
  p.querySelectorAll(".al-card").forEach(c => c.onclick = () => { const f = c.querySelector(".al-full"); f.hidden = !f.hidden; });
  const cb = p.querySelector("#bidup101-clrA"); if (cb) cb.onclick = () => { S.alerts = []; save("bidup101_alerts", S.alerts); p.hidden = true; };
};
$("#bidup101-more").onclick = e => { e.stopPropagation(); $("#bidup101-menu").hidden = !$("#bidup101-menu").hidden; };
document.addEventListener("click", e => { if (!e.target.closest(".more")) $("#bidup101-menu").hidden = true; if (!e.target.closest("#bidup101-notif,#bidup101-bell")) $("#bidup101-notif").hidden = true; });

/* ---------- router ---------- */
const OPEN = ["import", "settings", "simulator"];
async function route() {
  const [, name = "home", arg] = (location.hash || "#/home").split("/");
  $("#bidup101-menu").hidden = true;
  if (!V[name]) { location.hash = "#/home"; return; }
  if (!OPEN.includes(name) && !holdings().length) { location.hash = "#/import"; return; }
  document.querySelectorAll("#bidup101-nav a").forEach(a => a.classList.toggle("on", a.dataset.r === (name === "risk" ? "gat" : name)));
  const m = $("#bidup101-main"); window.scrollTo(0, 0);
  try { await V[name](m, arg); } catch (e) { m.innerHTML = errBox(e); }
  reveal();
}
V.risk = V.gat;   // #/risk is an alias of the risk map
if (!location.hash) location.hash = "#/import";   // opening the bare URL always starts by choosing / adding a portfolio
window.addEventListener("hashchange", route);
route();
})();
