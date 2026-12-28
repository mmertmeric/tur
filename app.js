/*
 * Scroll ile kare dizisi oynatıcı + canlı kat planı + daire seçici + gündüz/akşam.
 *
 * Veri dosyaları (body data-* ile verilir):
 *   data-frames   kare setleri ve sahne başlangıçları (kare.json)
 *   data-daire    oda ölçüleri (daire.json, Blender modelinden)
 *   data-plan     duvarlar, kamera yolu, cephedeki daire poligonları (plan.json, Blender'dan)
 *   data-units    dairelerin satış/hak sahibi durumu (daireler.json, elle düzenlenir)
 */
(async function () {
  const $ = (s) => document.querySelector(s);
  const canvas = $("#canvas");
  const ctx = canvas.getContext("2d");
  const tour = $("#tour");
  const loader = $("#loader");
  const loaderBar = $("#loaderBar");
  const loaderPct = $("#loaderPct");
  const loaderLabel = loader ? loader.querySelector(".loader-label") : null;
  const loaderNote = (() => {
    if (!loader) return null;
    const n = document.createElement("span");
    n.className = "loader-note";
    (loader.querySelector(".loader-inner") || loader).appendChild(n);
    return n;
  })();
  const progressBar = $("#progress");
  const railEl = $("#rail");
  const caps = [...document.querySelectorAll(".cap")];
  const ds = document.body.dataset;

  // Dil: <html lang="en"> ise İngilizce metinler kullanılır; veri dosyaları ortaktır.
  const EN = document.documentElement.lang === "en";
  const BASE = ds.base || "";          // alt klasördeki sayfalar için (ör. /en/ -> "../")
  const SCENE_LABELS = EN ? {
    dis: "Building", cephe: "Facade", salon: "Living room", koridor: "Hallway", mutfak: "Kitchen", detay: "Kitchen",
    giris: "Balcony", banyo: "Bathroom", yatak: "Bedroom", yatak2: "Bedroom", ebeveyn: "Master",
  } : {
    dis: "Bina", cephe: "Cephe", salon: "Salon", koridor: "Koridor", mutfak: "Mutfak", detay: "Mutfak",
    giris: "Balkon", banyo: "Banyo", yatak: "Yatak odası", yatak2: "Yatak odası", ebeveyn: "Ebeveyn",
  };
  const ROOM_EN = { salon: "Living room", mutfak: "Kitchen", antre: "Entrance hall", koridor: "Hallway",
    ebeveyn: "Master bedroom", yatak2: "Bedroom", banyo: "Bathroom", giyinme: "Dressing room" };
  const STATUS_EN = { "satista": "Available", "rezerve": "Reserved", "hak-sahibi": "Landowner unit", "satildi": "Sold" };
  const NOTE_EN = { 3: "The apartment you walk through in the tour.", 11: "Top floor, open views." };
  const ORD = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
  if (ds.frames === "frames.json") SCENE_LABELS.mutfak = "Giriş"; // Pexels sürümü
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fmt = (n, d = 1) => Number(n).toLocaleString(EN ? "en-GB" : "tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
  // no-cache: veri dosyaları güncellenince (ör. daire durumu) eski kopya gösterilmesin
  const getJSON = async (u) => { const r = await fetch(u, { cache: "no-cache" }); if (!r.ok) throw new Error(u); return r.json(); };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* yok say */ } },
  };

  let meta = { sets: { desktop: { dir: "frames", frames: 380, width: 1440, height: 810 } }, scenes: [] };
  try { meta = await getJSON(ds.frames || "frames.json"); } catch (e) { /* varsayılanlar */ }

  let daire = null, plan = null, units = null;
  try { if (ds.daire) daire = await getJSON(ds.daire); } catch (e) { /* yok */ }
  try { if (ds.plan) plan = await getJSON(ds.plan); } catch (e) { /* yok */ }
  try { if (ds.units) units = await getJSON(ds.units); } catch (e) { /* yok */ }
  if (EN) {
    if (daire) { daire.odalar.forEach((o) => { o.ad = ROOM_EN[o.id] || o.ad; }); daire.daire = "2-bed"; }
    if (plan) plan.rooms.forEach((r) => { r.ad = ROOM_EN[r.id] || r.ad; });
    if (units) { units.durumlar = STATUS_EN; units.daireler.forEach((u) => { if (u.not) u.not = NOTE_EN[u.no] || ""; }); }
  }

  // ---------- Daire ölçüleri ----------
  if (daire) {
    const byId = Object.fromEntries(daire.odalar.map((o) => [o.id, o]));
    document.querySelectorAll("[data-room]").forEach((el) => {
      const o = byId[el.dataset.room];
      if (!o) return;
      const m2 = el.querySelector(".m2");
      const olcu = el.querySelector(".olcu");
      if (m2) m2.textContent = `${fmt(o.m2)} m²`;
      if (olcu) olcu.textContent = `${fmt(o.en, 2)} × ${fmt(o.boy, 2)} m`;
    });
    document.querySelectorAll("[data-total]").forEach((el) => { el.textContent = fmt(daire[el.dataset.total], 0); });
    const tbody = $("#roomTable");
    if (tbody) {
      tbody.innerHTML = daire.odalar.map((o) =>
        `<tr><td>${o.ad}</td><td>${fmt(o.en, 2)} × ${fmt(o.boy, 2)} m</td><td>${fmt(o.m2)} m²</td></tr>`).join("");
    }
  }
  const areas = daire ? Object.fromEntries(daire.odalar.map((o) => [o.id, o.m2])) : {};

  // ---------- SVG yardımcıları ----------
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };

  /** Etiketli kat planı. mirror: B daireleri için aynalı. */
  function drawPlanSVG(host, { mirror = false, labels = true } = {}) {
    host.innerHTML = "";
    const [bx0, , bx1, by1] = plan.bounds;
    const pad = 0.6;
    const minY = plan.balcony[1] - pad;
    const W = bx1 - bx0 + pad * 2, H = by1 - minY + pad;
    const mx = (x) => (mirror ? bx0 + bx1 - x : x);
    const X = (x) => mx(x) - bx0 + pad, Y = (y) => by1 - y + pad / 2;
    const rect = (x0, y0, x1, y1, attrs, parent) => {
      const a = X(x0), b = X(x1);
      return el("rect", { x: Math.min(a, b), y: Y(y1), width: Math.abs(b - a), height: y1 - y0, ...attrs }, parent);
    };
    const svg = el("svg", { viewBox: `0 0 ${W.toFixed(2)} ${(H + pad / 2).toFixed(2)}`, role: "img", "aria-label": EN ? "Apartment floor plan" : "Daire kat planı" }, host);
    const [ax0, ay0, ax1, ay1] = plan.balcony;
    rect(ax0, ay0, ax1, ay1, { class: "bp-balcony" }, svg);
    if (labels) {
      const bt = el("text", { x: X((ax0 + ax1) / 2), y: Y((ay0 + ay1) / 2) + 0.12, class: "bp-small", "text-anchor": "middle" }, svg);
      bt.textContent = "Balkon";
    }
    for (const r of plan.rooms) {
      const g = el("g", { class: "bp-room", "data-id": r.id }, svg);
      rect(r.x0, r.y0, r.x1, r.y1, {}, g);
      if (!labels) continue;
      const cx = X((r.x0 + r.x1) / 2), cy = Y((r.y0 + r.y1) / 2);
      const small = (r.x1 - r.x0) < 3 || (r.y1 - r.y0) < 1.6;
      const t1 = el("text", { x: cx, y: cy - (small ? 0 : 0.12), class: small ? "bp-small" : "bp-name", "text-anchor": "middle" }, g);
      t1.textContent = r.ad.replace(" yatak odası", "").replace("Master bedroom", "Master");
      if (areas[r.id] != null && !small) {
        const t2 = el("text", { x: cx, y: cy + 0.42, class: "bp-area", "text-anchor": "middle" }, g);
        t2.textContent = `${fmt(areas[r.id])} m²`;
      }
    }
    for (const [x1, y1, x2, y2, t] of plan.walls) {
      el("line", { x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), "stroke-width": Math.max(0.1, t), class: "bp-wall" }, svg);
    }
    for (const [x1, y1, x2, y2] of plan.windows) {
      el("line", { x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), class: "bp-window" }, svg);
    }
    if (labels) {
      const st = el("text", { x: W / 2, y: H + pad / 2 - 0.05, class: "bp-small", "text-anchor": "middle" }, svg);
      st.textContent = "↓ Sokak cephesi";
    }
    return svg;
  }

  // ---------- Canlı mini kat planı ----------
  let planUI = null;
  if (plan) {
    planUI = buildMiniPlan();
    const big = $("#bigPlan");
    if (big) drawPlanSVG(big);
  }

  function buildMiniPlan() {
    const [bx0, by0, bx1, by1] = plan.bounds;
    const pad = 0.35;
    const minY = Math.min(by0, plan.balcony[1]) - pad;
    const W = bx1 - bx0 + pad * 2, H = by1 - minY + pad;
    const X = (x) => x - bx0 + pad;
    const Y = (y) => by1 - y;
    const box = document.createElement("div");
    box.className = "plan";
    box.setAttribute("aria-hidden", "true");
    const svg = el("svg", { viewBox: `0 0 ${W.toFixed(2)} ${H.toFixed(2)}` });
    box.appendChild(svg);
    const label = document.createElement("div");
    label.className = "plan-label";
    box.appendChild(label);
    const [ax0, ay0, ax1, ay1] = plan.balcony;
    el("rect", { x: X(ax0), y: Y(ay1), width: ax1 - ax0, height: ay1 - ay0, class: "pl-balcony" }, svg);
    const roomEls = {};
    for (const r of plan.rooms) {
      roomEls[r.id] = el("rect", { x: X(r.x0), y: Y(r.y1), width: r.x1 - r.x0, height: r.y1 - r.y0, class: "pl-room" }, svg);
    }
    for (const [x1, y1, x2, y2, t] of plan.walls) {
      el("line", { x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), "stroke-width": Math.max(0.08, t), class: "pl-wall" }, svg);
    }
    for (const [x1, y1, x2, y2] of plan.windows) {
      el("line", { x1: X(x1), y1: Y(y1), x2: X(x2), y2: Y(y2), class: "pl-window" }, svg);
    }
    const street = el("text", { x: W / 2, y: H - 0.02, class: "pl-street", "text-anchor": "middle" }, svg);
    street.textContent = "SOKAK";
    const cone = el("path", { class: "pl-cone" }, svg);
    const dot = el("circle", { r: 0.22, class: "pl-dot" }, svg);
    $(".stage").appendChild(box);

    const roomAt = (x, y) => plan.rooms.find((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
    const inside = (c) => c[0] > bx0 - 0.5 && c[0] < bx1 + 0.5 && c[1] > plan.balcony[1] - 2.5 && c[1] < by1 + 0.5;
    let lastRoom = null;

    return {
      update(progress) {
        if (!Number.isFinite(progress)) return;
        const fi = progress * (plan.cam.length - 1);   // kare sayısından bağımsız
        const i0 = Math.max(0, Math.min(plan.cam.length - 1, Math.floor(fi)));
        const i1 = Math.min(plan.cam.length - 1, i0 + 1);
        const t = fi - i0;
        const c = plan.cam[i0].map((v, k) => v + (plan.cam[i1][k] - v) * t);
        const show = inside(c) && c[4] > plan.inside_z[0];
        box.classList.toggle("on", show);
        if (!show) return;
        const [x, y, dx, dy] = c;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const ang = 0.55, R = 2.4;
        const p = (a) => {
          const cs = Math.cos(a), sn = Math.sin(a);
          return [X(x + (ux * cs - uy * sn) * R), Y(y + (ux * sn + uy * cs) * R)];
        };
        const [lx, ly] = p(ang), [rx, ry] = p(-ang);
        cone.setAttribute("d", `M${X(x)},${Y(y)} L${lx},${ly} A${R},${R} 0 0 0 ${rx},${ry} Z`);
        dot.setAttribute("cx", X(x));
        dot.setAttribute("cy", Y(y));
        const r = roomAt(x, y);
        const id = r ? r.id : null;
        if (id !== lastRoom) {
          for (const k in roomEls) roomEls[k].classList.toggle("active", k === id);
          label.textContent = r ? r.ad : (y < 0 ? "Balkon" : "");
          lastRoom = id;
        }
      },
    };
  }

  // ---------- Kare setleri: yön (yatay/dikey) × zaman (gündüz/akşam) ----------
  const portraitMQ = matchMedia("(max-aspect-ratio: 4/5)");
  const hasEvening = !!(meta.sets.desktop_aksam);
  let timeMode = hasEvening && store.get("tur-zaman") === "aksam" ? "aksam" : "gunduz";
  const orient = () => (portraitMQ.matches && meta.sets.mobile ? "mobile" : "desktop");
  const pickSet = () => {
    const base = orient();
    const name = timeMode === "aksam" ? `${base}_aksam` : base;
    return meta.sets[name] ? name : base;
  };

  let N = 0, images = [], loaded = new Uint8Array(0), setName = null, generation = 0;
  let loadedCount = 0, firstPass = 1, started = false;
  let target = 0, current = 0, needsDraw = true, lastDrawn = -1, lastKey = -1, curDpr = 1;

  // ---------- Çözülmüş kare penceresi ----------
  // Tarayıcı 460 karenin hepsini açık (decode edilmiş) tutamaz; atınca her çizimde yeniden açar
  // ve tur takılır. Bulunulan yerin çevresindeki ~40 kareyi ImageBitmap olarak hazır tutuyoruz.
  const bitmaps = new Map();
  const bmPending = new Set();
  const SMALL = matchMedia("(max-width: 820px)").matches;   // telefon / küçük tablet
  // telefonda 25 kare (~90 MB) hazır tutulur, bilgisayarda 45 kare
  const BM_RADIUS = SMALL ? 12 : 22;
  const MAX_IN_FLIGHT = SMALL ? 3 : 4;
  const HAS_BITMAP = typeof window.createImageBitmap === "function";
  let bmGen = 0;

  // ---------- Ölçüm (adres sonuna ?olcum=1) ----------
  // Gerçek telefonda ne olduğunu görmek için: kare aralıkları, kameranın kare beklediği süre, açma süresi.
  const QS = new URLSearchParams(location.search);
  const olcum = QS.has("olcum") ? (() => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:8px;top:64px;z-index:9999;background:rgba(0,0,0,.78);color:#fff;" +
      "font:12px/1.45 ui-monospace,Menlo,monospace;padding:8px 10px;border-radius:8px;pointer-events:auto;white-space:pre";
    document.body.appendChild(box);
    const s = { gaps: [], stallMs: 0, waits: 0, dec: [], t0: performance.now() };
    const reset = () => { s.gaps = []; s.stallMs = 0; s.waits = 0; s.dec = []; s.t0 = performance.now(); };
    box.addEventListener("click", reset);
    setInterval(() => {
      const g = s.gaps.slice(-1200).sort((a, b) => a - b);
      const q = (x) => (g.length ? g[Math.min(g.length - 1, Math.floor(g.length * x))] : 0).toFixed(1);
      const d = s.dec.slice(-200);
      const dAvg = d.length ? (d.reduce((a, b) => a + b, 0) / d.length).toFixed(1) : "-";
      const ua = navigator.userAgent.match(/(iPhone OS [\d_]+|Android [\d.]+|Mac OS X [\d_]+|Windows NT [\d.]+)/);
      box.textContent =
        `kare aralığı  orta ${q(.5)}  %95 ${q(.95)}  en kötü ${g.length ? g[g.length - 1].toFixed(0) : 0} ms\n` +
        `>20ms ${g.filter((x) => x > 20).length}   >50ms ${g.filter((x) => x > 50).length}   (${g.length} kare)\n` +
        `kamera bekledi ${(s.stallMs / 1000).toFixed(2)} sn, ${s.waits} kez\n` +
        `kare açma ort ${dAvg} ms  hazır ${bitmaps.size}  işçi ${decoder ? "açık" : "kapalı"}\n` +
        `${setName || ""}  tuval ${canvas.width}x${canvas.height}  ${ua ? ua[1] : ""}\n` +
        `(dokun: sıfırla)`;
    }, 500);
    return s;
  })() : null;

  // Kareleri arka planda (Web Worker) aç: Safari gibi bazı tarayıcılar ana iş parçacığında açıyor,
  // 120 Hz ekranlarda her açma bir kare kaçırtıyor. İşçi yoksa ya da hata verirse ana iş parçacığına döner.
  const decoder = (() => {
    if (!HAS_BITMAP || QS.get("isci") === "0" || typeof Worker !== "function") return null;
    try {
      const src = "self.onmessage=async(e)=>{const d=e.data;try{const bm=await createImageBitmap(d.blob);" +
        "self.postMessage({id:d.id,bm:bm},[bm]);}catch(err){self.postMessage({id:d.id,err:1});}};";
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      const waiting = new Map();
      let seq = 0, broken = false;
      w.onmessage = (e) => {
        const p = waiting.get(e.data.id);
        if (!p) return;
        waiting.delete(e.data.id);
        if (e.data.bm) p.res(e.data.bm); else p.rej();
      };
      w.onerror = () => { broken = true; for (const p of waiting.values()) p.rej(); waiting.clear(); };
      return {
        get broken() { return broken; },
        decode(blob) {
          return new Promise((res, rej) => {
            const id = ++seq;
            waiting.set(id, { res, rej });
            w.postMessage({ id, blob });
          });
        },
      };
    } catch (e) { return null; }
  })();
  function decodeFrame(src) {
    if (decoder && !decoder.broken && src instanceof Blob) {
      return decoder.decode(src).catch(() => createImageBitmap(src));
    }
    return createImageBitmap(src);
  }

  function clearBitmaps() {
    bmGen++;
    for (const b of bitmaps.values()) if (b.close) b.close();
    bitmaps.clear();
    bmPending.clear();
  }
  function manageBitmaps(center) {
    if (!HAS_BITMAP || N < 1) return;
    const c = Math.max(0, Math.min(N - 1, Math.round(center)));
    for (const [i, b] of bitmaps) {
      if (Math.abs(i - c) > BM_RADIUS + 6) { if (b.close) b.close(); bitmaps.delete(i); }
    }
    if (bmPending.size >= MAX_IN_FLIGHT) return;
    for (let d = 0; d <= BM_RADIUS; d++) {
      for (const i of d === 0 ? [c] : [c + d, c - d]) {
        if (i < 0 || i >= N || !loaded[i] || bitmaps.has(i) || bmPending.has(i)) continue;
        const g = bmGen;
        bmPending.add(i);
        // Boyutlandırma (resizeWidth) KULLANMIYORUZ: ölçüldü, telefonda kare başına ~27 ms ve ana iş
        // parçacığını kilitliyor. Boyutlandırmasız açma ~2 ms; ölçekleme çizimde ekran kartında yapılır.
        const dt0 = olcum ? performance.now() : 0;
        decodeFrame(images[i]).then((bm) => {
          bmPending.delete(i);
          if (olcum) olcum.dec.push(performance.now() - dt0);
          if (g !== bmGen) { if (bm.close) bm.close(); return; }
          bitmaps.set(i, bm);
        }, () => bmPending.delete(i));
        if (bmPending.size >= MAX_IN_FLIGHT) return;
      }
    }
  }
  let curImgW = 16, curImgH = 9;

  function loadSet(name) {
    const set = meta.sets[name] || meta.sets.desktop;
    const gen = ++generation;
    const prevN = N, prevCurrent = current;
    setName = name;
    N = set.frames;
    curImgW = set.width; curImgH = set.height;
    images = new Array(N);
    loaded = new Uint8Array(N);
    loadedCount = 0;
    coarseLoaded = 0;
    coarseTotal = Math.ceil(N / 4);
    gateStart = performance.now();
    // her sette (ilk açılış ve gündüz/akşam değişimi) yükleme ekranı tüm kareler gelene kadar bekler
    started = false;
    loader.classList.remove("done");
    loader.classList.toggle("is-switch", prevN > 0);
    if (loaderLabel) {
      loaderLabel.textContent = prevN > 0
        ? (name.endsWith("_aksam") ? (EN ? "Loading the evening tour" : "Akşam turu hazırlanıyor") : (EN ? "Loading the daytime tour" : "Gündüz turu hazırlanıyor"))
        : (EN ? "Preparing your apartment" : "Daireniz hazırlanıyor");
    }
    if (loaderNote) loaderNote.textContent = "";
    if (prevN > 1 && Number.isFinite(prevCurrent)) current = (prevCurrent / (prevN - 1)) * (N - 1);
    needsDraw = true;
    lastKey = -1;
    clearBitmaps();
    const src = (i) => `${BASE}${set.dir}/f_${String(i + 1).padStart(4, "0")}.webp`;
    const requested = new Uint8Array(N);
    // Öncelik: 1) izleyicinin şu an bulunduğu yerin yakını, 2) turun seyrek bir taslağı (her 8. kare),
    // 3) kalanlar, yine bulunulan yerden dışa doğru. Hızlı kaydırmada gereken kare önce gelir.
    const coarse = [];
    for (let i = 0; i < N; i += 4) coarse.push(i);
    if (coarse[coarse.length - 1] !== N - 1) coarse.push(N - 1);
    let ci = 0;
    const next = () => {
      // konum doğrudan kaydırma çubuğundan: animasyon beklemeden doğru kareler istenir
      const here = Math.max(0, Math.min(N - 1, Math.round(scrollProgress() * (N - 1)) || 0));
      for (let d = 0; d <= 12; d++) {
        if (here + d < N && !requested[here + d]) return here + d;
        if (here - d >= 0 && !requested[here - d]) return here - d;
      }
      while (ci < coarse.length) { const i = coarse[ci++]; if (!requested[i]) return i; }
      for (let d = 13; d < N; d++) {
        if (here + d < N && !requested[here + d]) return here + d;
        if (here - d >= 0 && !requested[here - d]) return here - d;
      }
      return -1;
    };
    const loadOne = (i) => new Promise((res) => {
      const img = new Image();
      img.decoding = "async";
      const done = (ok) => {
        if (gen === generation) {
          if (ok && !loaded[i]) { images[i] = img; loaded[i] = 1; loadedCount++; if (i % 4 === 0) coarseLoaded++; }
          onProgress();
        }
        res();
      };
      // Burada decode etmiyoruz: 460 kareyi birden açmak telefonda belleği doldurur.
      // Açma (decode) işi sadece bulunulan yerin çevresi için ImageBitmap penceresinde yapılır.
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = src(i);
    });

    const B = set.bundle;
    if (B && window.fetch && HAS_BITMAP) {
      // ---- Paketli yükleme: ~12 dosya, art arda eklenmiş kareler (paketle_kare.py) ----
      const K = B.k;
      const chunkLen = (c) => B.lens.slice(c * K, (c + 1) * K).reduce((a, b) => a + b, 0);
      bytesTotal = B.lens.reduce((a, b) => a + b, 0);
      bytesDone = 0;
      const here0 = Math.max(0, Math.min(N - 1, Math.round(current) || 0));
      // önce izleyicinin bulunduğu yerin paketi, sonra ileriye doğru, en son geridekiler
      const order = B.files.map((_, c) => c).sort((a, b) => {
        const da = a * K + K / 2 - here0, db = b * K + K / 2 - here0;
        const ka = da < -K ? 1e6 - da : Math.abs(da), kb = db < -K ? 1e6 - db : Math.abs(db);
        return ka - kb;
      });
      let oi = 0;
      const loadChunk = async (c, attempt = 0) => {
        let got = 0;
        try {
          const r = await fetch(`${BASE}${set.dir}/${B.files[c]}`);
          if (!r.ok) throw new Error(r.status);
          let blob;
          if (r.body && r.body.getReader) {
            const reader = r.body.getReader();
            const parts = [];
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (gen !== generation) { reader.cancel(); return; }
              parts.push(value);
              got += value.length; bytesDone += value.length;
              onProgress();
            }
            blob = new Blob(parts);
          } else {
            blob = await r.blob();
            got = blob.size; bytesDone += got;
          }
          if (gen !== generation) return;
          let off = 0;
          for (let i = c * K; i < Math.min(N, (c + 1) * K); i++) {
            const len = B.lens[i];
            if (!loaded[i]) {
              images[i] = blob.slice(off, off + len, "image/webp");   // sıkıştırılmış hali; açma işi pencerede
              loaded[i] = 1; loadedCount++;
              if (i % 4 === 0) coarseLoaded++;
            }
            off += len;
          }
          onProgress();
        } catch (e) {
          if (gen !== generation) return;
          bytesDone -= got;
          // bağlantı anlık koptuysa paketi bir kez daha dene
          if (attempt === 0) { await new Promise((r) => setTimeout(r, 800)); return loadChunk(c, 1); }
          // yine olmadıysa o paketin karelerini tek tek dosyalardan dene
          bytesDone += chunkLen(c);
          for (let i = c * K; i < Math.min(N, (c + 1) * K); i++) { if (!loaded[i]) await loadOne(i); }
        }
      };
      const worker = async () => { while (gen === generation && oi < order.length) await loadChunk(order[oi++]); };
      for (let w = 0; w < 3; w++) worker();
    } else {
      // ---- Tek tek dosya (yedek yol) ----
      bytesTotal = 0;
      const worker = async () => {
        while (gen === generation) {
          const i = next();
          if (i < 0) return;
          requested[i] = 1;
          await loadOne(i);
        }
      };
      for (let w = 0; w < 8; w++) worker();
    }
    resize();
    if (selector) selector.layout();
    clearInterval(gateTimer);
    gateTimer = setInterval(checkGate, 400);
  }

  // ---------- Yükleme kapısı ----------
  // Tur, tüm kareler inene kadar başlamaz. Bağlantı yavaşsa (12 sn sonra) her 4. karenin
  // indiği hafif bir taslakla başlar; kalanlar arka planda iner. Başlamadan önce ilk kareler
  // ImageBitmap olarak açılır, böylece ilk kaydırma da akıcı olur.
  let coarseLoaded = 0, coarseTotal = 1, gateStart = 0, gateTimer = 0, warming = false;
  let bytesTotal = 0, bytesDone = 0;
  const SLOW_MS = 12000;
  function contiguousAhead() {
    let c = Math.max(0, Math.round(current) || 0), n = 0;
    while (c + n < N && loaded[c + n]) n++;
    return n;
  }
  function onProgress() {
    const p = bytesTotal ? Math.min(1, bytesDone / bytesTotal) : (N ? Math.min(1, loadedCount / N) : 0);
    if (!started) {
      loaderBar.style.width = (p * 100).toFixed(0) + "%";
      loaderPct.textContent = (p * 100).toFixed(0) + "%";
    }
    checkGate();
  }
  function checkGate() {
    if (started || warming || N < 1) { if (started) clearInterval(gateTimer); return; }
    const elapsed = performance.now() - gateStart;
    const all = loadedCount >= N;
    // yavaş bağlantı: 12 sn sonra, en azından ilk ~2 bölüm (80 kare) ya da seyrek taslak hazırsa başla
    const slowOK = elapsed > SLOW_MS && (coarseLoaded >= coarseTotal || contiguousAhead() >= Math.min(N, 80));
    if (!all && elapsed > 5000 && loaderNote && !loaderNote.textContent) {
      loaderNote.textContent = EN ? "Your connection looks slow, the tour will start shortly." : "Bağlantınız yavaş görünüyor, tur birazdan başlayacak.";
    }
    if (all || slowOK) warmUpAndStart();
  }
  function warmUpAndStart() {
    warming = true;
    const t0 = performance.now();
    const step = () => {
      manageBitmaps(current);
      const c = Math.round(current);
      let ready = 0;
      for (let d = 0; d <= 6; d++) { if (bitmaps.has(c + d) || c + d >= N) ready++; }
      if (!HAS_BITMAP || ready >= 7 || performance.now() - t0 > 1500) {
        warming = false;
        started = true;
        clearInterval(gateTimer);
        loader.classList.add("done");
        needsDraw = true;
        return;
      }
      setTimeout(step, 50);
    };
    step();
  }

  // ---------- Çizim ----------
  let cw = 0, ch = 0;
  const rootStyle = document.documentElement.style;
  function resize() {
    cw = canvas.clientWidth; ch = canvas.clientHeight;
    const alt = Math.max(0, Math.round(ch - window.innerHeight));
    rootStyle.setProperty("--ui-alt", alt + "px");
    // Kaynak karenin çözünürlüğünden fazlası işe yaramaz; yüksek çözünürlüklü ekranlarda
    // tuvali gereksiz büyütmemek çizimi birkaç kat hızlandırır.
    const cover = coverRect(curImgW, curImgH);
    const srcScale = cover.w > 0 ? curImgW / cover.w : 1;
    // telefonda 1,5x yeterli: fark gözle seçilmez, çizim ve bellek yükü belirgin düşer
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, SMALL ? 1.5 : 2, srcScale));
    const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
    // Telefonda adres çubuğu gizlenip açılırken de resize gelir; boyut aynıysa tuvale dokunma
    // (canvas.width atamak tuvali sıfırlar ve bir kare takılma yapar).
    if (W === canvas.width && H === canvas.height && Math.abs(dpr - curDpr) < 0.01) {
      if (selector) selector.layout();
      return;
    }
    curDpr = dpr;
    canvas.width = W;
    canvas.height = H;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = "high";
    needsDraw = true;
    if (selector) selector.layout();
  }
  // çizilebilir kare: hazırlanmış (bitmap) ya da tek dosyadan yüklenmiş <img>. Paketteki Blob doğrudan çizilemez.
  const drawable = (i) => bitmaps.has(i) || (loaded[i] && !(images[i] instanceof Blob));
  function nearestLoaded(i) {
    if (drawable(i)) return i;
    for (let d = 1; d < N; d++) {
      if (i - d >= 0 && drawable(i - d)) return i - d;
      if (i + d < N && drawable(i + d)) return i + d;
    }
    return -1;
  }
  /** Görüntünün ekranda kapladığı alan (cover). Daire seçici de aynı hesabı kullanır. */
  function coverRect(iw, ih) {
    const ir = iw / ih, cr = cw / ch;
    let w, h;
    if (cr > ir) { w = cw; h = cw / ir; } else { h = ch; w = ch * ir; }
    return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
  }
  function drawCover(img, alpha = 1) {
    const r = coverRect(img.naturalWidth || img.width, img.naturalHeight || img.height);
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, r.x, r.y, r.w, r.h);
    ctx.globalAlpha = 1;
  }
  /**
   * fi: kesirli kare konumu. İki komşu kare yüklüyse aralarında yumuşak geçiş yapar.
   * İstenen kare henüz gelmediyse uzaktaki bir kareye atlamak yerine son görüntüde bekler.
   */
  function drawFrame(fi) {
    if (N < 1) return;
    const want = Math.max(0, Math.min(N - 1, Math.round(fi)));
    const i0 = Math.max(0, Math.min(N - 1, Math.floor(fi)));
    const i1 = Math.min(N - 1, i0 + 1);
    const f = fi - i0;
    let key, a, b = -1, alpha = 0;
    // yumuşak geçiş sadece iki kare de hazır (çözülmüş) olduğunda: aksi halde çift decode takılma yapar
    if (!reduceMotion && bitmaps.has(i0) && bitmaps.has(i1) && i1 !== i0 && f > 0.04 && f < 0.96) {
      a = i0; b = i1; alpha = Math.round(f * 12) / 12;     // 12 adımlık geçiş yeterli
      key = a * 100 + Math.round(alpha * 12);
    } else {
      a = nearestLoaded(want);
      if (a < 0) return;
      // istenen kare yoksa ve elimizdeki en yakın kare uzaksa: atlama yapma, bekle
      if (Math.abs(a - want) > 3 && lastDrawn >= 0 && !needsDraw) return;
      key = a * 100;
    }
    if (key === lastKey && !needsDraw) return;
    drawCover(bitmaps.get(a) || images[a]);
    if (b >= 0 && alpha > 0) drawCover(bitmaps.get(b), alpha);
    lastKey = key;
    lastDrawn = a;
    needsDraw = false;
  }

  // ---------- Scroll ----------
  function scrollProgress() {
    const r = tour.getBoundingClientRect();
    const total = tour.offsetHeight - window.innerHeight;
    if (!(total > 0)) return 0;
    return Math.min(1, Math.max(0, -r.top / total));
  }
  const scrollToProgress = (p) => {
    const total = tour.offsetHeight - window.innerHeight;
    window.scrollTo({ top: tour.offsetTop + p * total, behavior: reduceMotion ? "auto" : "smooth" });
  };

  const scenes = meta.scenes && meta.scenes.length ? meta.scenes : [{ id: "dis", start: 0 }];
  scenes.forEach((s) => {
    const li = document.createElement("li");
    li.innerHTML = `<span>${SCENE_LABELS[s.id] || s.id}</span><i></i>`;
    li.addEventListener("click", () => scrollToProgress(s.start + 0.02));
    railEl.appendChild(li);
  });
  const railItems = [...railEl.children];

  function updateUI(p) {
    progressBar.style.width = (p * 100).toFixed(2) + "%";
    let active = 0;
    scenes.forEach((s, i) => { if (p >= s.start - 0.001) active = i; });
    railItems.forEach((li, i) => li.classList.toggle("active", i === active));
    for (const c of caps) {
      const a = +c.dataset.in, b = +c.dataset.out;
      const fade = 0.022;
      let o = 0;
      if (p >= a && p <= b) o = Math.min(1, (p - a) / fade, (b - p) / fade);
      if (a === 0) o = Math.min(1, (b - p) / fade);
      if (selector && selector.isOpen() && c.classList.contains("cap-hero")) o = 0;
      o = Math.max(0, Math.min(1, o));
      if (c._o !== undefined && Math.abs(c._o - o) < 0.004) continue;   // değişmediyse DOM'a dokunma
      c._o = o;
      c.style.opacity = o.toFixed(3);
      c.style.transform = `translateY(${((1 - o) * 24).toFixed(1)}px)`;
      c.classList.toggle("is-on", o > 0.5);
    }
  }

  // ---------- Gündüz / akşam düğmesi ----------
  const timeToggle = $("#timeToggle");
  if (timeToggle) {
    if (!hasEvening) timeToggle.hidden = true;
    const sync = () => {
      timeToggle.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.time === timeMode)));
      document.body.classList.toggle("is-evening", timeMode === "aksam");
    };
    timeToggle.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-time]");
      if (!b || b.dataset.time === timeMode) return;
      timeMode = b.dataset.time;
      store.set("tur-zaman", timeMode);
      sync();
      const n = pickSet();
      if (n !== setName) loadSet(n);
    });
    sync();
  }

  // ---------- Daire seçici ----------
  let selector = null;
  if (plan && plan.units && units) selector = buildSelector();

  function buildSelector() {
    const stage = $(".stage");
    const openBtn = $("#openSelector");
    const layer = document.createElement("div");
    layer.className = "selector";
    layer.hidden = true;
    const svg = el("svg", { class: "sel-svg" });
    layer.appendChild(svg);
    const legend = document.createElement("div");
    legend.className = "sel-legend";
    legend.innerHTML = Object.entries(units.durumlar)
      .map(([k, v]) => `<span class="dot st-${k}"></span>${v}`).join(" ");
    layer.appendChild(legend);
    const hint = document.createElement("p");
    hint.className = "sel-hint";
    hint.textContent = "Bir daireye dokunun";
    layer.appendChild(hint);
    const close = document.createElement("button");
    close.className = "sel-close";
    close.type = "button";
    close.textContent = "Kapat";
    layer.appendChild(close);
    stage.appendChild(layer);

    const panel = $("#unitPanel");
    const byKey = Object.fromEntries(units.daireler.map((u) => [`${u.kat}${u.blok}`, u]));
    let open = false, selected = null;
    const polys = [];

    function layout() {
      svg.innerHTML = "";
      polys.length = 0;
      const key = orient() === "mobile" ? "portrait" : "landscape";
      const r = coverRect(curImgW, curImgH);
      svg.setAttribute("viewBox", `0 0 ${cw} ${ch}`);
      for (const u of plan.units[key] || []) {
        const info = byKey[`${u.kat}${u.blok}`];
        if (!info) continue;
        const pts = u.poly.map(([px, py]) => [r.x + px * r.w, r.y + py * r.h]);
        const g = el("g", { class: `sel-unit st-${info.durum}`, tabindex: 0, role: "button",
          "aria-label": EN ? `Apartment ${info.no}, ${ORD(u.kat)} floor, ${units.durumlar[info.durum]}` : `Daire ${info.no}, ${u.kat}. kat, ${units.durumlar[info.durum]}` }, svg);
        el("polygon", { points: pts.map((p) => p.join(",")).join(" ") }, g);
        const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const t = el("text", { x: cx, y: cy + 4, "text-anchor": "middle" }, g);
        t.textContent = info.no;
        g.addEventListener("click", () => select(info));
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(info); } });
        if (selected && selected.no === info.no) g.classList.add("sel");
        polys.push([g, info]);
      }
    }

    function select(info) {
      selected = info;
      polys.forEach(([g, i]) => g.classList.toggle("sel", i.no === info.no));
      const tip = daire ? daire.daire.split(",")[0] : "2+1";
      $("#upTitle").textContent = EN ? `Apartment ${info.no}` : `Daire ${info.no}`;
      $("#upMeta").textContent = EN
        ? `${ORD(info.kat)} floor · ${info.blok === "A" ? "Left" : "Right"} side · ${tip} · ${fmt(daire ? daire.net_m2 : 0, 0)} m² net`
        : `${info.kat}. kat · ${info.blok === "A" ? "Sol" : "Sağ"} cephe · ${tip} · ${fmt(daire ? daire.net_m2 : 0, 0)} m² net`;
      const st = $("#upStatus");
      st.textContent = units.durumlar[info.durum];
      st.className = `badge st-${info.durum}`;
      $("#upNote").textContent = info.not || "";
      drawPlanSVG($("#upPlan"), { mirror: info.blok === "B", labels: true });
      const tourBtn = $("#upTour");
      tourBtn.textContent = info.tur ? (EN ? "Watch this apartment's tour" : "Bu dairenin turunu izle") : (EN ? "Tour the sample unit with the same plan" : "Aynı plandaki örnek daireyi gez");
      panel.hidden = false;
      void panel.offsetWidth;          // geçiş animasyonu için yeniden yerleşim
      panel.classList.add("on");
    }

    function setOpen(v) {
      open = v;
      layer.hidden = !v;
      document.body.classList.toggle("selecting", v);
      if (openBtn) openBtn.setAttribute("aria-expanded", String(v));
      if (v) { layout(); } else { panel.classList.remove("on"); panel.hidden = true; selected = null; }
    }

    if (openBtn) openBtn.addEventListener("click", () => { scrollToProgress(0); setOpen(true); });
    close.addEventListener("click", () => setOpen(false));
    $("#upClose").addEventListener("click", () => { panel.classList.remove("on"); panel.hidden = true; });
    $("#upTour").addEventListener("click", () => {
      setOpen(false);
      const s = scenes.find((x) => x.id === "giris") || scenes[1] || scenes[0];
      scrollToProgress(s.start);
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && open) setOpen(false); });

    return {
      layout() { if (open) layout(); },
      isOpen: () => open,
      check(p) { if (open && p > 0.015) setOpen(false); },
    };
  }

  // ---------- Döngü ----------
  // Kamera hareketi: ekran 60/90/120 Hz olsun aynı hızda (dt'ye göre), saniyede en fazla
  // ~100 kare ilerler ve henüz hazırlanmamış (açılmamış) kareye girmez; hızlı kaydırmada
  // görüntü atlamak yerine akıcı biçimde yetişir.
  let lastT = 0, blockedSince = 0;
  const MAX_FRAMES_PER_SEC = 100;
  function readyEdge(from, dir) {
    let e = from;
    while (e + dir >= 0 && e + dir < N && bitmaps.has(e + dir)) e += dir;
    return e;
  }
  function tick(t) {
    if (olcum && lastT && started) olcum.gaps.push(t - lastT);
    const dt = lastT ? Math.min(64, Math.max(1, t - lastT)) : 16.7;
    lastT = t;
    const p = scrollProgress();
    target = p * (N - 1);
    if (!Number.isFinite(target)) target = 0;
    if (!Number.isFinite(current)) current = target;
    if (reduceMotion) {
      current = target;
    } else {
      const ease = 1 - Math.pow(1 - 0.13, dt / 16.7);
      const maxStep = (MAX_FRAMES_PER_SEC * dt) / 1000;
      let step = Math.max(-maxStep, Math.min(maxStep, (target - current) * ease));
      if (HAS_BITMAP && started && step !== 0) {
        const dir = step > 0 ? 1 : -1;
        const base = dir > 0 ? Math.floor(current) : Math.ceil(current);
        const edge = readyEdge(base, dir);
        const room = dir > 0 ? edge - current : current - edge;
        if (Math.abs(step) > room) {
          // hazırlanmış kare yok: kısa süre bekle; çok uzarsa (yavaş cihaz) yine de ilerle
          if (!blockedSince) { blockedSince = t; if (olcum) olcum.waits++; }
          if (olcum) olcum.stallMs += dt;
          if (t - blockedSince < 350) step = dir * Math.max(0, room);
        } else {
          blockedSince = 0;
        }
      }
      current += step;
      if (Math.abs(target - current) < 0.01) current = target;
    }
    // hareket yönünde biraz ileriyi hazırla
    manageBitmaps(current + Math.max(-8, Math.min(8, (target - current) * 0.5)));
    drawFrame(current);
    const prog = N > 1 ? current / (N - 1) : 0;
    updateUI(prog);
    if (planUI) planUI.update(prog);
    if (selector) selector.check(p);
    requestAnimationFrame(tick);
  }

  window.addEventListener("resize", resize);
  if (window.visualViewport) visualViewport.addEventListener("resize", resize);
  portraitMQ.addEventListener("change", () => { const n = pickSet(); if (n !== setName) loadSet(n); });
  resize();
  loadSet(pickSet());
  requestAnimationFrame(tick);
})();
