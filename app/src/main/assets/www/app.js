(function () {
  "use strict";

  const PALETTE = [
    "#F43F5E", "#8B5CF6", "#06B6D4", "#10B981", "#F59E0B",
    "#EC4899", "#3B82F6", "#14B8A6", "#F97316", "#A855F7",
    "#84CC16", "#E11D48"
  ];

  const ALL_CATEGORIES = [
    "عدد و عادت‌ها",
    "آدم‌های این جمع",
    "غذا و خوراکی",
    "فیلم، سریال و سرگرمی",
    "فرض کن و عجیب‌غریب",
    "خاطره و زندگی روزمره",
    "سوالات شخصی"
  ];

  const hasAndroidBridge = typeof window.AndroidBridge !== "undefined";
  const isBrowserGuest =
    !hasAndroidBridge &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");

  const state = {
    view: isBrowserGuest ? "guest_join" : "home",
    questions: [],
    customQuestions: loadLocal("sm_fa_custom_questions", []),
    importedQuestions: loadLocal("sm_fa_imported_questions", []),
    usedIds: new Set(),

    pnp: {
      players: loadLocal("sm_fa_pnp_players", [
        { id: "p1", name: "بازیکن ۱", color: PALETTE[0], score: 0 },
        { id: "p2", name: "بازیکن ۲", color: PALETTE[1], score: 0 },
        { id: "p3", name: "بازیکن ۳", color: PALETTE[2], score: 0 },
        { id: "p4", name: "بازیکن ۴", color: PALETTE[3], score: 0 }
      ]),
      selectedCategories: [],
      timerSeconds: 180,
      votingEnabled: true,
      roundNumber: 0,
      pair: null,
      imposterId: null,
      lastImposterId: null,
      turnIndex: 0,
      showingQuestion: false,
      answers: {},
      accusedId: null,
      timerLeft: 0,
      timerRunning: false,
      timerHandle: null
    },

    net: {
      role: isBrowserGuest ? "guest" : null,
      baseUrl: isBrowserGuest ? "" : "http://127.0.0.1:8080",
      hostInfo: null,
      playerId: null,
      playerName: loadLocal("sm_fa_my_name", ""),
      lastHostIp: loadLocal("sm_fa_last_host_ip", "192.168.43.1"),
      serverState: null,
      pollHandle: null,
      draftAnswer: ""
    }
  };

  function toFa(val) {
    const map = "۰۱۲۳۴۵۶۷۸۹";
    return String(val == null ? "" : val).replace(/\d/g, (d) => map[d]);
  }

  function loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveLocal(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function vibrate(ms) {
    try {
      if (hasAndroidBridge) window.AndroidBridge.vibrate(ms);
      else if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2700);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initials(name) {
    const s = (name || "؟").trim();
    return s.slice(0, 1);
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return toFa(`${m}:${r < 10 ? "0" : ""}${r}`);
  }

  async function loadQuestions() {
    if (Array.isArray(window.QUESTIONS_DB) && window.QUESTIONS_DB.length > 0) {
      state.questions = window.QUESTIONS_DB;
    } else {
      try {
        const res = await fetch("questions.json");
        const data = await res.json();
        state.questions = Array.isArray(data) ? data : [];
      } catch (_) {
        state.questions = [];
      }
    }
    render();
  }

  function getAllQuestions() {
    return state.questions.concat(state.customQuestions, state.importedQuestions);
  }

  // ---------- AI import / export ----------
  function normalizeFa(str) {
    return String(str == null ? "" : str)
      .replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/ة/g, "ه")
      .replace(/[\u200c\u200d\u0640]/g, "")
      .replace(/[ً-ٰٟ]/g, "")
      .replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d])
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .toLowerCase();
  }
  function pairKey(q) { return normalizeFa(q.majority) + "|" + normalizeFa(q.imposter); }

  async function copyText(text, okMsg) {
    try {
      if (hasAndroidBridge && window.AndroidBridge.copyToClipboard) {
        window.AndroidBridge.copyToClipboard(text); showToast(okMsg); return true;
      }
    } catch (_) {}
    try { await navigator.clipboard.writeText(text); showToast(okMsg); return true; } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand("copy"); ta.remove();
      if (ok) { showToast(okMsg); return true; }
    } catch (_) {}
    showToast("کپی نشد؛ لطفاً دوباره تلاش کن.");
    return false;
  }

  function importQuestionsFromText(text) {
    let data;
    try { data = JSON.parse(text); } catch (_) {
      const m = text.match(/\[[\s\S]*\]/);
      if (m) { try { data = JSON.parse(m[0]); } catch (_) {} }
    }
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.questions) ? data.questions : null);
    if (!list) { showToast("فایل معتبر نیست؛ باید JSON شامل آرایه سوال‌ها باشد."); return; }
    const seenPairs = new Set(), seenMajority = new Set();
    for (const q of getAllQuestions()) { seenPairs.add(pairKey(q)); seenMajority.add(normalizeFa(q.majority)); }
    let added = 0, dup = 0, invalid = 0;
    for (const item of list) {
      if (!item || typeof item !== "object") { invalid++; continue; }
      const majority = String(item.majority || item.main || "").trim();
      const imposter = String(item.imposter || item.odd || "").trim();
      if (!majority || !imposter) { invalid++; continue; }
      const q = { majority, imposter };
      if (seenPairs.has(pairKey(q)) || seenMajority.has(normalizeFa(majority))) { dup++; continue; }
      seenPairs.add(pairKey(q)); seenMajority.add(normalizeFa(majority));
      state.importedQuestions.push({
        id: 20000 + Date.now() + added,
        category: String(item.category || "سوالات شخصی").trim() || "سوالات شخصی",
        majority, imposter
      });
      added++;
    }
    saveLocal("sm_fa_imported_questions", state.importedQuestions);
    vibrate(20);
    showToast(`${toFa(added)} سوال اضافه شد، ${toFa(dup)} تکراری رد شد، ${toFa(invalid)} نامعتبر بود.`);
    render();
  }

  function exportQuestions() {
    const data = getAllQuestions().map((q) => ({ category: q.category, majority: q.majority, imposter: q.imposter }));
    const text = JSON.stringify(data, null, 2);
    try {
      const blob = new Blob([text], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "soval-makhfi-questions.json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast("فایل سوال‌ها دانلود شد.");
      return;
    } catch (_) {}
    if (hasAndroidBridge && window.AndroidBridge.shareText) {
      try { window.AndroidBridge.shareText(text); return; } catch (_) {}
    }
    copyText(text, "سوال‌ها کپی شدند؛ در یک فایل ذخیره‌شان کن.");
  }

  function buildAiPrompt() {
    const existing = getAllQuestions().map((q) => q.majority);
    return [
      "برای بازی دورهمی «سوال مخفی» جفت‌سوال فارسی بساز.",
      "قانون بازی: همه بازیکن‌ها یک «سوال اصلی» یکسان می‌بینند، ولی یک نفر (غریبه) یواشکی یک «سوال مخفی» متفاوت می‌بیند. جواب هر دو سوال باید هم‌جنس باشد (هر دو عدد، هر دو رنگ، هر دو اسم، هر دو غذا و...) تا جواب غریبه بین بقیه گم شود و لو نرود.",
      "۵۰ جفت‌سوال جدید، خانوادگی و مناسب همه سنین، با موضوع‌های متنوع بساز. دسته‌بندی هر سوال را از این فهرست انتخاب کن: " + ALL_CATEGORIES.join("، ") + ".",
      "خروجی فقط و فقط یک آرایه JSON باشد، بدون هیچ توضیح اضافه، دقیقاً با این قالب:",
      '[{"category":"...","majority":"سوال اصلی؟","imposter":"سوال مخفی؟"}]',
      "این سوال‌های اصلی از قبل در بازی هست؛ هیچ‌کدام را تکرار نکن و شبیه‌شان هم نساز:",
      existing.map((q, i) => (i + 1) + ". " + q).join("\n")
    ].join("\n\n");
  }

  window.handleAndroidBack = function () {
    if (state.view === "home") return "EXIT";
    goBack();
    return "HANDLED";
  };

  function goBack() {
    stopPnpTimer();
    if (state.view === "pnp_setup" || state.view === "custom_questions" || state.view === "how_to_play" || state.view === "host_setup") {
      state.view = "home";
      render();
      return;
    }
    if (state.view === "pnp_turn" || state.view === "pnp_reveal" || state.view === "pnp_result") {
      state.view = "pnp_setup";
      render();
      return;
    }
    if (state.view === "guest_join") {
      if (isBrowserGuest) return;
      state.view = "home";
      render();
      return;
    }
    if (state.view === "net_room") {
      stopPolling();
      if (state.net.role === "host" && hasAndroidBridge) {
        window.AndroidBridge.stopHostServer();
      }
      state.net.playerId = null;
      state.net.serverState = null;
      state.view = isBrowserGuest ? "guest_join" : "home";
      render();
      return;
    }
    state.view = "home";
    render();
  }

  document.getElementById("btn-back").addEventListener("click", goBack);

  function setTopbar(title, showBack, badge) {
    document.getElementById("topbar-title").textContent = title;
    document.getElementById("btn-back").classList.toggle("hidden", !showBack);
    document.getElementById("topbar-badge").textContent = badge || "";
  }

  // =========================================================
  // RENDER ROUTER
  // =========================================================
  function render() {
    const root = document.getElementById("view-root");
    switch (state.view) {
      case "home":
        setTopbar("سوال مخفی", false, `${toFa(getAllQuestions().length)} جفت سوال`);
        renderHome(root);
        break;
      case "how_to_play":
        setTopbar("راهنمای بازی", true, "");
        renderHowToPlay(root);
        break;
      case "custom_questions":
        setTopbar("سوالات شخصی", true, `${toFa(state.customQuestions.length)} مورد`);
        renderCustomQuestions(root);
        break;
      case "pnp_setup":
        setTopbar("بازی نوبتی", true, `${toFa(state.pnp.players.length)} بازیکن`);
        renderPnpSetup(root);
        break;
      case "pnp_turn":
        setTopbar(`دور ${toFa(state.pnp.roundNumber)}`, true, `نوبت ${toFa(state.pnp.turnIndex + 1)} از ${toFa(state.pnp.players.length)}`);
        renderPnpTurn(root);
        break;
      case "pnp_reveal":
        setTopbar(`دور ${toFa(state.pnp.roundNumber)} · دفاعیه`, true, "نوبتی");
        renderPnpReveal(root);
        break;
      case "pnp_result":
        setTopbar(`دور ${toFa(state.pnp.roundNumber)} · نتیجه`, true, "نوبتی");
        renderPnpResult(root);
        break;
      case "host_setup":
        setTopbar("میزبان هات‌اسپات", true, "سرور محلی");
        renderHostSetup(root);
        break;
      case "guest_join":
        setTopbar("ورود به اتاق", !isBrowserGuest, "هات‌اسپات");
        renderGuestJoin(root);
        break;
      case "net_room":
        renderNetRoom(root);
        break;
    }
  }

  // =========================================================
  // HOME SCREEN
  // =========================================================
  function renderHome(root) {
    root.innerHTML = `
      <div class="hero">
        <div class="hero-badge">بازی دورهمی و خانوادگی · بدون اینترنت</div>
        <h1>سوال مخفی</h1>
        <p>همه دقیقاً یه سوال یکسان می‌بینن؛ به جز یک نفر که سوالش یواشکی فرق داره! جوابا که رو شد، هر کس باید از جواب خودش دفاع کنه تا غریبه لو بره.</p>
      </div>

      <button class="mode-card" id="go-pnp" type="button">
        <div class="mode-icon violet">📱</div>
        <div>
          <div class="mode-title">بازی نوبتی (یک گوشی)</div>
          <div class="mode-desc">برای ۳ تا ۱۲ نفر روی یک گوشی. با صفحه محافظ بین نوبت‌ها که کسی سوال بقیه رو نبینه.</div>
        </div>
      </button>

      <button class="mode-card" id="go-host" type="button">
        <div class="mode-icon rose">📡</div>
        <div>
          <div class="mode-title">ساخت اتاق هات‌اسپات (میزبان)</div>
          <div class="mode-desc">هات‌اسپات گوشی رو روشن کن؛ بقیه با اسکن QR کد تو مرورگرشون میان تو بازی، حتی بدون نصب برنامه!</div>
        </div>
      </button>

      <button class="mode-card" id="go-join" type="button">
        <div class="mode-icon cyan">🔗</div>
        <div>
          <div class="mode-title">ورود به اتاق هات‌اسپات</div>
          <div class="mode-desc">به هات‌اسپات یا وای‌فای دوستت وصل شدی؟ آدرس IP رو بزن و از گوشی خودت بازی کن.</div>
        </div>
      </button>

      <div class="spacer-sm"></div>
      <div class="btn-row">
        <button class="btn btn-secondary" id="go-rules" type="button">📖 راهنمای بازی</button>
        <button class="btn btn-secondary" id="go-custom" type="button">✨ سوال شخصی</button>
      </div>

      <div class="spacer-sm"></div>
      <div class="card">
        <div class="section-title">🤖 سوال‌های هوش مصنوعی</div>
        <p class="muted">${toFa(state.questions.length)} سوال آماده + ${toFa(state.importedQuestions.length)} سوال واردشده (مجموع ${toFa(getAllQuestions().length)} جفت)</p>
        <div class="btn-row">
          <button class="btn btn-secondary" id="ai-import" type="button">📥 وارد کردن سوال</button>
          <button class="btn btn-secondary" id="ai-export" type="button">📤 خروجی گرفتن</button>
        </div>
        <div class="spacer-sm"></div>
        <button class="btn btn-primary" id="ai-prompt" type="button">🤖 کپی پرامپت هوش مصنوعی</button>
        ${state.importedQuestions.length ? `<div class="spacer-sm"></div><button class="btn btn-danger" id="ai-clear" type="button">🗑 پاک کردن سوال‌های واردشده</button>` : ""}
        <input type="file" id="ai-file" accept=".json,.txt,application/json,text/plain" class="hidden" />
      </div>
    `;

    document.getElementById("go-pnp").onclick = () => { vibrate(15); state.view = "pnp_setup"; render(); };
    document.getElementById("go-host").onclick = () => { vibrate(15); state.view = "host_setup"; render(); };
    document.getElementById("go-join").onclick = () => { vibrate(15); state.view = "guest_join"; render(); };
    document.getElementById("go-rules").onclick = () => { state.view = "how_to_play"; render(); };
    document.getElementById("go-custom").onclick = () => { state.view = "custom_questions"; render(); };
    const fileInput = document.getElementById("ai-file");
    document.getElementById("ai-import").onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => importQuestionsFromText(String(reader.result || ""));
      reader.onerror = () => showToast("خواندن فایل نشد.");
      reader.readAsText(f);
      fileInput.value = "";
    };
    document.getElementById("ai-export").onclick = () => exportQuestions();
    document.getElementById("ai-prompt").onclick = () =>
      copyText(buildAiPrompt(), "پرامپت کپی شد؛ بده به هوش مصنوعی و خروجی‌اش را وارد کن.");
    const clearBtn = document.getElementById("ai-clear");
    if (clearBtn) clearBtn.onclick = () => {
      if (!confirm("همه سوال‌های واردشده پاک شوند؟")) return;
      state.importedQuestions = [];
      saveLocal("sm_fa_imported_questions", state.importedQuestions);
      showToast("سوال‌های واردشده پاک شدند.");
      render();
    };
  }

  function renderHowToPlay(root) {
    root.innerHTML = `
      <div class="card">
        <h3 style="margin-top:0">۱. سوال‌های مخفی</h3>
        <p class="muted">تو هر دور، همه بازیکنا یک سوال یکسان می‌بینن و جوابشون رو می‌نویسن؛ ولی <strong>یک نفر تصادفی (غریبه)</strong> یه سوال مشابه اما متفاوت می‌گیره که جوابش هم‌جنس جواب بقیه‌ست!</p>
        <h3>۲. رو شدن جواب‌ها و دفاعیه</h3>
        <p class="muted">وقتی همه جواب دادن، <strong>سوال اصلی جمع</strong> و <strong>جواب همه بازیکنا</strong> هم‌زمان روی یه صفحه نمایش داده می‌شه. حالا هر نفر باید از جواب خودش دفاع کنه!</p>
        <h3>۳. پیدا کردن غریبه</h3>
        <p class="muted">مثلاً چرا یکی جواب داده «۱۱ ساعت» برای خواب شبانه؟ شاید سوال مخفی خودش درباره «ساعت کار با گوشی» بوده! بحث کنید، رأی بدید و غریبه رو رو کنید.</p>
        <h3>📡 بازی روی هات‌اسپات (بدون اینترنت)</h3>
        <p class="muted">یه نفر <strong>هات‌اسپات</strong> گوشیش رو روشن می‌کنه (حتی بدون بسته اینترنت) و می‌زنه روی <strong>ساخت اتاق هات‌اسپات</strong>. بقیه به هات‌اسپاتش وصل می‌شن و با اسکن QR کد تو کروم/سافاری یا از طریق همین برنامه وارد اتاق می‌شن.</p>
      </div>
    `;
  }

  function renderCustomQuestions(root) {
    const listHtml = state.customQuestions.length
      ? state.customQuestions
          .map(
            (q, i) => `
        <div class="card" style="padding:12px">
          <div style="font-size:0.9rem;margin-bottom:6px;line-height:1.5"><strong style="color:#34D399">سوال اصلی:</strong> ${esc(q.majority)}</div>
          <div style="font-size:0.9rem;margin-bottom:10px;line-height:1.5"><strong style="color:#FDA4AF">سوال غریبه:</strong> ${esc(q.imposter)}</div>
          <button class="btn btn-secondary btn-sm" data-del-cq="${i}" type="button">حذف</button>
        </div>`
          )
          .join("")
      : `<p class="muted">هنوز سوال شخصی اضافه نکردی. می‌تونی شوخی‌ها و سوال‌های اختصاصی جمع خودتون رو بالا بسازی!</p>`;

    root.innerHTML = `
      <div class="card">
        <div class="section-title">افزودن جفت سوال جدید</div>
        <label class="field-label">سوال اصلی (برای بقیه جمع)</label>
        <input id="cq-maj" class="input" placeholder="مثلاً: شبا چند ساعت می‌خوابی؟" />
        <div class="spacer-sm"></div>
        <label class="field-label">سوال غریبه (هم‌جنس و نزدیک به سوال اصلی!)</label>
        <input id="cq-imp" class="input" placeholder="مثلاً: روزی چند ساعت تو گوشیت هستی؟" />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="cq-add" type="button">ذخیره جفت سوال</button>
      </div>
      <div class="section-title">سوالات شخصی شما (${toFa(state.customQuestions.length)})</div>
      ${listHtml}
    `;

    document.getElementById("cq-add").onclick = () => {
      const maj = document.getElementById("cq-maj").value.trim();
      const imp = document.getElementById("cq-imp").value.trim();
      if (!maj || !imp) {
        showToast("لطفاً هر دو سوال اصلی و غریبه را بنویسید.");
        return;
      }
      state.customQuestions.push({
        id: 10000 + Date.now(),
        category: "سوالات شخصی",
        majority: maj,
        imposter: imp
      });
      saveLocal("sm_fa_custom_questions", state.customQuestions);
      vibrate(20);
      showToast("سوال شخصی ذخیره شد!");
      render();
    };

    root.querySelectorAll("[data-del-cq]").forEach((btn) => {
      btn.onclick = () => {
        state.customQuestions.splice(parseInt(btn.getAttribute("data-del-cq"), 10), 1);
        saveLocal("sm_fa_custom_questions", state.customQuestions);
        render();
      };
    });
  }

  // =========================================================
  // PASS & PLAY MODE
  // =========================================================
  function renderPnpSetup(root) {
    const pnp = state.pnp;
    const availCats = ALL_CATEGORIES.filter(
      (c) => c !== "سوالات شخصی" || state.customQuestions.length > 0 || state.importedQuestions.length > 0
    );
    for (const q of state.importedQuestions) {
      if (q.category && !availCats.includes(q.category)) availCats.push(q.category);
    }

    root.innerHTML = `
      <div class="card">
        <div class="section-title">بازیکنان (۳ تا ۱۲ نفر)</div>
        <div class="input-row">
          <input id="pnp-new-name" class="input" maxlength="20" placeholder="اسم بازیکن جدید..." />
          <button class="btn btn-primary btn-sm" id="pnp-add-btn" type="button">+ افزودن</button>
        </div>
        <div class="player-list">
          ${pnp.players
            .map(
              (p, i) => `
            <div class="player-row">
              <div class="player-left">
                <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
                ${p.score > 0 ? `<span class="tag tag-amber">${toFa(p.score)} امتیاز</span>` : ""}
              </div>
              <button class="icon-btn" style="width:32px;height:32px;font-size:0.9rem" data-rm-p="${i}" type="button">✕</button>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">موضوع سوال‌ها (بدون انتخاب = همه ${toFa(getAllQuestions().length)} جفت)</div>
        <div class="chip-grid">
          ${availCats
            .map((cat) => {
              const active = pnp.selectedCategories.includes(cat);
              return `<button class="chip ${active ? "active" : ""}" data-cat="${esc(cat)}" type="button">${esc(cat)}</button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">تنظیمات دور</div>
        <label class="field-label">تایمر بحث و دفاعیه</label>
        <div class="chip-grid" style="margin-bottom:14px">
          ${[
            [0, "خاموش"],
            [120, "۲ دقیقه"],
            [180, "۳ دقیقه"],
            [300, "۵ دقیقه"]
          ]
            .map(
              ([sec, lbl]) =>
                `<button class="chip ${pnp.timerSeconds === sec ? "active" : ""}" data-timer="${sec}" type="button">${lbl}</button>`
            )
            .join("")}
        </div>
        <label class="field-label">رأی‌گیری و امتیازدهی</label>
        <div class="chip-grid">
          <button class="chip ${pnp.votingEnabled ? "active" : ""}" id="pnp-vote-on" type="button">فعال</button>
          <button class="chip ${!pnp.votingEnabled ? "active" : ""}" id="pnp-vote-off" type="button">آزاد (بدون امتیاز)</button>
        </div>
      </div>

      <button class="btn btn-primary" id="pnp-start" type="button" ${pnp.players.length < 3 ? "disabled" : ""}>
        🚀 شروع دور ${toFa(pnp.roundNumber + 1)}
      </button>
    `;

    const nameInput = document.getElementById("pnp-new-name");
    const addPlayer = () => {
      const val = nameInput.value.trim();
      if (!val) return;
      if (pnp.players.length >= 12) {
        showToast("حداکثر ۱۲ بازیکن مجاز است!");
        return;
      }
      if (pnp.players.some((p) => p.name.toLowerCase() === val.toLowerCase())) {
        showToast("این اسم قبلاً اضافه شده است.");
        return;
      }
      pnp.players.push({
        id: "p" + Date.now() + Math.floor(Math.random() * 999),
        name: val,
        color: PALETTE[pnp.players.length % PALETTE.length],
        score: 0
      });
      saveLocal("sm_fa_pnp_players", pnp.players);
      vibrate(15);
      render();
    };

    document.getElementById("pnp-add-btn").onclick = addPlayer;
    nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") addPlayer(); });

    root.querySelectorAll("[data-rm-p]").forEach((btn) => {
      btn.onclick = () => {
        pnp.players.splice(parseInt(btn.getAttribute("data-rm-p"), 10), 1);
        saveLocal("sm_fa_pnp_players", pnp.players);
        render();
      };
    });

    root.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        const c = btn.getAttribute("data-cat");
        const idx = pnp.selectedCategories.indexOf(c);
        if (idx >= 0) pnp.selectedCategories.splice(idx, 1);
        else pnp.selectedCategories.push(c);
        render();
      };
    });

    root.querySelectorAll("[data-timer]").forEach((btn) => {
      btn.onclick = () => {
        pnp.timerSeconds = parseInt(btn.getAttribute("data-timer"), 10);
        render();
      };
    });

    document.getElementById("pnp-vote-on").onclick = () => { pnp.votingEnabled = true; render(); };
    document.getElementById("pnp-vote-off").onclick = () => { pnp.votingEnabled = false; render(); };
    document.getElementById("pnp-start").onclick = () => startPnpRound();
  }

  function startPnpRound() {
    const pnp = state.pnp;
    if (pnp.players.length < 3) {
      showToast("حداقل ۳ بازیکن اضافه کنید!");
      return;
    }
    const all = getAllQuestions();
    let pool = pnp.selectedCategories.length
      ? all.filter((q) => pnp.selectedCategories.includes(q.category))
      : all;
    if (!pool.length) pool = all;

    let avail = pool.filter((q) => !state.usedIds.has(q.id));
    if (!avail.length) {
      state.usedIds.clear();
      avail = pool;
    }
    const picked = avail[Math.floor(Math.random() * avail.length)];
    state.usedIds.add(picked.id);

    let impPool = pnp.players;
    if (pnp.players.length > 3 && pnp.lastImposterId) {
      impPool = pnp.players.filter((p) => p.id !== pnp.lastImposterId);
    }
    const imp = impPool[Math.floor(Math.random() * impPool.length)];

    pnp.pair = picked;
    pnp.imposterId = imp.id;
    pnp.lastImposterId = imp.id;
    pnp.turnIndex = 0;
    pnp.showingQuestion = false;
    pnp.answers = {};
    pnp.accusedId = null;
    pnp.roundNumber += 1;

    vibrate(25);
    state.view = "pnp_turn";
    render();
  }

  function renderPnpTurn(root) {
    const pnp = state.pnp;
    const player = pnp.players[pnp.turnIndex];

    if (!pnp.showingQuestion) {
      root.innerHTML = `
        <div class="card handoff-box">
          <div class="handoff-avatar" style="background:${player.color}">${esc(initials(player.name))}</div>
          <div class="muted" style="font-weight:800">گوشی را بدهید به</div>
          <div class="handoff-name">${esc(player.name)}</div>
          <div class="handoff-sub">مطمئن شوید کس دیگری به صفحه گوشی نگاه نمی‌کند!</div>
          <button class="btn btn-primary" id="pnp-reveal-q" type="button">👁️ نمایش سوال من</button>
        </div>
      `;
      document.getElementById("pnp-reveal-q").onclick = () => {
        vibrate(15);
        pnp.showingQuestion = true;
        render();
      };
      return;
    }

    const qText = player.id === pnp.imposterId ? pnp.pair.imposter : pnp.pair.majority;

    root.innerHTML = `
      <div class="card card-accent question-card">
        <span class="tag tag-violet">${esc(pnp.pair.category)}</span>
        <div class="question-text">${esc(qText)}</div>
      </div>

      <div class="card">
        <label class="field-label">پاسخ ${esc(player.name)}</label>
        <textarea id="pnp-ans-input" class="textarea" maxlength="200" placeholder="پاسخ خودت رو بنویس..."></textarea>
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="pnp-lock-ans" type="button">🔒 ثبت پاسخ</button>
      </div>
    `;

    const ansEl = document.getElementById("pnp-ans-input");
    setTimeout(() => ansEl.focus(), 80);

    document.getElementById("pnp-lock-ans").onclick = () => {
      const val = ansEl.value.trim();
      if (!val) {
        showToast("لطفاً اول پاسخت رو بنویس!");
        return;
      }
      pnp.answers[player.id] = val;
      vibrate(25);
      if (pnp.turnIndex + 1 < pnp.players.length) {
        pnp.turnIndex += 1;
        pnp.showingQuestion = false;
        render();
      } else {
        startPnpReveal();
      }
    };
  }

  function startPnpReveal() {
    const pnp = state.pnp;
    stopPnpTimer();
    pnp.timerLeft = pnp.timerSeconds;
    pnp.timerRunning = pnp.timerSeconds > 0;
    state.view = "pnp_reveal";
    render();
    if (pnp.timerRunning) {
      pnp.timerHandle = setInterval(() => {
        if (!pnp.timerRunning) return;
        pnp.timerLeft -= 1;
        const el = document.getElementById("pnp-timer-val");
        if (el) {
          el.textContent = formatTime(pnp.timerLeft);
          el.classList.toggle("urgent", pnp.timerLeft <= 20);
        }
        if (pnp.timerLeft <= 0) {
          stopPnpTimer();
          vibrate(80);
          showToast("⏰ وقت تموم شد! تصمیم نهایی رو بگیرید!");
        }
      }, 1000);
    }
  }

  function stopPnpTimer() {
    if (state.pnp.timerHandle) {
      clearInterval(state.pnp.timerHandle);
      state.pnp.timerHandle = null;
    }
    state.pnp.timerRunning = false;
  }

  function renderPnpReveal(root) {
    const pnp = state.pnp;
    const timerHtml =
      pnp.timerSeconds > 0
        ? `
      <div class="timer-bar">
        <div>
          <div style="font-size:0.74rem;font-weight:800;color:var(--text-muted)">زمان دفاعیه</div>
          <div id="pnp-timer-val" class="timer-val ${pnp.timerLeft <= 20 ? "urgent" : ""}">${formatTime(pnp.timerLeft)}</div>
        </div>
        <button class="btn btn-secondary btn-sm" id="pnp-toggle-timer" type="button">${pnp.timerRunning ? "توقف" : "ادامه"}</button>
      </div>`
        : "";

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">سوال اصلی جمع</span>
        <div class="question-text" style="font-size:1.18rem">${esc(pnp.pair.majority)}</div>
      </div>

      ${timerHtml}

      <div class="section-title">
        همه پاسخ‌ها ${pnp.votingEnabled ? "· روی مظنون جمع ضربه بزنید" : "· هر کس از جوابش دفاع کنه!"}
      </div>

      <div class="answers-grid">
        ${pnp.players
          .map(
            (p) => `
          <div class="answer-card ${pnp.votingEnabled ? "votable" : ""} ${pnp.accusedId === p.id ? "selected" : ""}" data-accuse="${p.id}">
            <div class="answer-header">
              <div class="player-left">
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.78rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              ${pnp.accusedId === p.id ? `<span class="tag tag-rose">مظنون</span>` : ""}
            </div>
            <div class="answer-body">${esc(pnp.answers[p.id] || "")}</div>
          </div>`
          )
          .join("")}
      </div>

      <button class="btn btn-danger" id="pnp-reveal-imp" type="button">🎭 افشای غریبه</button>
    `;

    const toggleBtn = document.getElementById("pnp-toggle-timer");
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        pnp.timerRunning = !pnp.timerRunning;
        toggleBtn.textContent = pnp.timerRunning ? "توقف" : "ادامه";
      };
    }

    if (pnp.votingEnabled) {
      root.querySelectorAll("[data-accuse]").forEach((card) => {
        card.onclick = () => {
          vibrate(12);
          const id = card.getAttribute("data-accuse");
          pnp.accusedId = pnp.accusedId === id ? null : id;
          render();
        };
      });
    }

    document.getElementById("pnp-reveal-imp").onclick = () => {
      stopPnpTimer();
      vibrate(45);
      if (pnp.votingEnabled && pnp.accusedId) {
        if (pnp.accusedId === pnp.imposterId) {
          pnp.players.forEach((p) => {
            if (p.id !== pnp.imposterId) p.score += 1;
          });
        } else {
          const imp = pnp.players.find((p) => p.id === pnp.imposterId);
          if (imp) imp.score += 2;
        }
        saveLocal("sm_fa_pnp_players", pnp.players);
      }
      state.view = "pnp_result";
      render();
    };
  }

  function renderPnpResult(root) {
    const pnp = state.pnp;
    const imp = pnp.players.find((p) => p.id === pnp.imposterId);
    const caught = pnp.votingEnabled && pnp.accusedId === pnp.imposterId;
    const sorted = [...pnp.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">غریبه این دور بود:</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.7rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">پاسخش بود: <strong style="color:#fff">«${esc(pnp.answers[imp.id])}»</strong></div>
        ${
          pnp.votingEnabled && pnp.accusedId
            ? `<div style="margin-top:10px"><span class="tag ${caught ? "tag-green" : "tag-rose"}">${
                caught ? "مچشو گرفتید! (۱+ برای جمع)" : "غریبه قسر در رفت! (۲+ برای غریبه)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">سوال اصلی جمع</div>
          <div class="compare-q">${esc(pnp.pair.majority)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">سوال مخفیِ ${esc(imp.name)}</div>
          <div class="compare-q">${esc(pnp.pair.imposter)}</div>
        </div>
      </div>

      ${
        pnp.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">جدول امتیازها</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:22px">${toFa(idx + 1)}.</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)}</div>
                </div>
                <span class="tag tag-amber">${toFa(p.score)} امتیاز</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      <div class="btn-row">
        <button class="btn btn-secondary" id="pnp-back-setup" type="button">بازیکنان</button>
        <button class="btn btn-primary" id="pnp-next-round" type="button">دور بعدی ←</button>
      </div>
    `;

    document.getElementById("pnp-back-setup").onclick = () => { state.view = "pnp_setup"; render(); };
    document.getElementById("pnp-next-round").onclick = () => startPnpRound();
  }

  // =========================================================
  // HOTSPOT MULTIPLAYER
  // =========================================================
  function renderHostSetup(root) {
    root.innerHTML = `
      <div class="card">
        <div class="section-title">ساخت اتاق محلی روی هات‌اسپات</div>
        <p class="muted" style="margin-top:0">
          <strong>هات‌اسپات</strong> گوشیت رو روشن کن (اینترنت لازم نیست) یا همه به یک وای‌فای وصل شید. بقیه با اسکن QR کد مستقیم از مرورگرشون وارد بازی می‌شن.
        </p>
        <label class="field-label">نام شما</label>
        <input id="host-name" class="input" maxlength="20" value="${esc(state.net.playerName)}" placeholder="اسمت رو بنویس..." />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-launch-host" type="button">📡 راه‌اندازی سرور هات‌اسپات</button>
      </div>
    `;

    document.getElementById("btn-launch-host").onclick = async () => {
     try {
      const name = document.getElementById("host-name").value.trim();
      if (!name) {
        showToast("لطفاً اول اسمت رو وارد کن.");
        return;
      }
      if (!hasAndroidBridge) {
        showToast("ساخت اتاق هات‌اسپات فقط داخل اپلیکیشن اندروید ممکن است!");
        return;
      }
      state.net.playerName = name;
      saveLocal("sm_fa_my_name", name);

      const raw = window.AndroidBridge.startHostServer();
      const info = JSON.parse(raw);
      if (!info.ok) {
        showToast("خطا: " + (info.error || "سرور اجرا نشد"));
        return;
      }
      state.net.role = "host";
      state.net.baseUrl = "http://127.0.0.1:" + info.port;
      state.net.hostInfo = info;

      showToast("در حال راه‌اندازی سرور...");
      // Sync in background: never let a slow question upload block entering the room.
      (async () => {
        for (const cq of state.customQuestions.concat(state.importedQuestions)) {
          try {
            await apiPost("/api/add_custom_question", { majority: cq.majority, imposter: cq.imposter });
          } catch (_) {}
        }
      })();

      try {
        const res = await apiPost("/api/join", { name, isHost: true });
        state.net.playerId = res.playerId;
        state.net.serverState = res.state;
        state.view = "net_room";
        vibrate(25);
        startPolling();
        render();
      } catch (e) {
        showToast("اتصال به سرور محلی برقرار نشد: " + e.message);
      }
     } catch (e) {
       showToast("خطا: " + (e && e.message ? e.message : e));
     }
    };
  }

  function renderGuestJoin(root) {
    root.innerHTML = `
      <div class="hero" style="padding:10px 4px 16px">
        <div class="hero-badge">بازی چندنفره هات‌اسپات</div>
        <h1 style="font-size:1.85rem">ورود به اتاق</h1>
        <p>به هات‌اسپات یا وای‌فای میزبان وصل شو و اسمت رو بزن تا وارد بازی شی.</p>
      </div>

      <div class="card">
        ${
          !isBrowserGuest
            ? `
          <label class="field-label">آدرس IP میزبان</label>
          <input id="guest-ip" class="input ltr-input" value="${esc(state.net.lastHostIp)}" placeholder="مثلاً 192.168.43.1" />
          <div class="spacer-sm"></div>`
            : ""
        }
        <label class="field-label">نام شما</label>
        <input id="guest-name" class="input" maxlength="20" value="${esc(state.net.playerName)}" placeholder="اسمت رو بنویس..." />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-join-room" type="button">🚀 ورود به اتاق</button>
      </div>
    `;

    document.getElementById("btn-join-room").onclick = async () => {
      const name = document.getElementById("guest-name").value.trim();
      if (!name) {
        showToast("لطفاً اسمت رو وارد کن.");
        return;
      }
      state.net.playerName = name;
      saveLocal("sm_fa_my_name", name);

      if (!isBrowserGuest) {
        let ip = document.getElementById("guest-ip").value.trim();
        if (!ip) {
          showToast("آدرس IP میزبان را وارد کنید.");
          return;
        }
        ip = ip.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        state.net.lastHostIp = ip;
        saveLocal("sm_fa_last_host_ip", ip);
        state.net.baseUrl = ip.includes(":") ? "http://" + ip : "http://" + ip + ":8080";
      } else {
        state.net.baseUrl = "";
      }

      try {
        const res = await apiPost("/api/join", { name, isHost: false });
        state.net.role = "guest";
        state.net.playerId = res.playerId;
        state.net.serverState = res.state;
        state.view = "net_room";
        vibrate(25);
        startPolling();
        render();
      } catch (_) {
        showToast("میزبان پیدا نشد! مطمئن شو به هات‌اسپاتش وصل هستی.");
      }
    };
  }

  async function apiGet(path) {
    const res = await fetch(state.net.baseUrl + path, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "خطای ارتباط");
    return data;
  }

  async function apiPost(path, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    let res;
    try {
      res = await fetch(state.net.baseUrl + path, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body || {}),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "خطای ارتباط");
    return data;
  }

  function stateFingerprint(st) {
    if (!st) return "";
    const copy = Object.assign({}, st, { serverNow: 0 });
    return JSON.stringify(copy);
  }

  function startPolling() {
    stopPolling();
    state.net.pollHandle = setInterval(async () => {
      if (state.view !== "net_room" || !state.net.playerId) return;
      try {
        const st = await apiGet(`/api/state?playerId=${encodeURIComponent(state.net.playerId)}`);
        const prev = state.net.serverState;
        const prevFp = stateFingerprint(prev);
        const nextFp = stateFingerprint(st);
        state.net.serverState = st;

        if (!st.isInRoom) {
          stopPolling();
          showToast("از اتاق خارج شدید.");
          state.view = isBrowserGuest ? "guest_join" : "home";
          render();
          return;
        }

        const phaseChanged =
          !prev ||
          prev.phase !== st.phase ||
          prev.roundNumber !== st.roundNumber ||
          Boolean(prev.myAnswer) !== Boolean(st.myAnswer);

        if (phaseChanged) {
          state.net.draftAnswer = "";
          vibrate(20);
          render();
          return;
        }

        // If user is currently on the answering screen and hasn't submitted yet,
        // NEVER wipe the form/textarea (keeps mobile keyboard open & question steady)
        if (st.phase === "ANSWERING" && !st.myAnswer) {
          const prog = document.getElementById("net-ans-progress");
          if (prog) {
            const done = st.players.filter((p) => p.hasAnswered).length;
            prog.textContent = `${toFa(done)} از ${toFa(st.players.length)} ثبت شده`;
          }
          return;
        }

        // Only re-render if something in the room state actually changed
        if (prevFp !== nextFp) {
          render();
        }
      } catch (_) {}
    }, 1000);
  }

  function stopPolling() {
    if (state.net.pollHandle) {
      clearInterval(state.net.pollHandle);
      state.net.pollHandle = null;
    }
  }

  function renderNetRoom(root) {
    const st = state.net.serverState;
    if (!st) {
      root.innerHTML = `<div class="card" style="text-align:center">در حال اتصال...</div>`;
      return;
    }
    const isHost = st.isHost;
    setTopbar(
      st.phase === "LOBBY" ? `اتاق ${st.roomCode}` : `دور ${toFa(st.roundNumber)}`,
      true,
      isHost ? "میزبان" : "مهمان"
    );

    if (st.phase === "LOBBY") renderNetLobby(root, st, isHost);
    else if (st.phase === "ANSWERING") renderNetAnswering(root, st, isHost);
    else if (st.phase === "REVEAL") renderNetReveal(root, st, isHost);
    else if (st.phase === "RESULT") renderNetResult(root, st, isHost);
  }

  function renderNetLobby(root, st, isHost) {
    const hostInfo = state.net.hostInfo;
    const hostInviteHtml =
      isHost && hostInfo
        ? `
      <div class="card card-accent" style="text-align:center">
        <div class="section-title" style="color:#C4B5FD">دعوت دوستان روی هات‌اسپات</div>
        <div class="qr-wrap">${hostInfo.qrSvg}</div>
        <div class="muted">دوستانت این QR کد رو اسکن کنن یا این آدرس رو تو مرورگر باز کنن:</div>
        <div class="url-box">${esc(hostInfo.url)}</div>
        ${
          hostInfo.ips && hostInfo.ips.length > 1
            ? `<div class="muted" style="font-size:0.76rem;direction:ltr">${hostInfo.ips.map((ip) => esc(ip + ":8080")).join(" · ")}</div>`
            : ""
        }
        <div class="spacer-sm"></div>
        <button class="btn btn-secondary btn-sm" id="btn-refresh-ip" type="button">🔄 بروزرسانی IP هات‌اسپات</button>
      </div>`
        : `
      <div class="card card-accent" style="text-align:center">
        <span class="tag tag-green">متصل به اتاق ${esc(st.roomCode)}</span>
        <div style="font-size:1.1rem;font-weight:800;margin-top:10px">منتظر شروع بازی توسط میزبان...</div>
      </div>`;

    const playersHtml = st.players
      .map(
        (p) => `
      <div class="player-row">
        <div class="player-left">
          <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
          <div class="player-name">${esc(p.name)}</div>
          ${p.isHost ? `<span class="tag tag-violet">میزبان</span>` : ""}
          ${p.score > 0 ? `<span class="tag tag-amber">${toFa(p.score)} امتیاز</span>` : ""}
        </div>
        ${
          isHost && !p.isHost
            ? `<button class="icon-btn" style="width:30px;height:30px;font-size:0.85rem" data-kick="${p.id}" type="button">✕</button>`
            : ""
        }
      </div>`
      )
      .join("");

    const hostControlsHtml = isHost
      ? `
      <div class="card">
        <div class="section-title">موضوع سوال‌ها (بدون انتخاب = همه ${toFa(st.totalQuestions)})</div>
        <div class="chip-grid" style="margin-bottom:14px">
          ${ALL_CATEGORIES.map((cat) => {
            const active = (st.selectedCategories || []).includes(cat);
            return `<button class="chip ${active ? "active" : ""}" data-net-cat="${esc(cat)}" type="button">${esc(cat)}</button>`;
          }).join("")}
        </div>
        <label class="field-label">رأی‌گیری و امتیازدهی</label>
        <div class="chip-grid">
          <button class="chip ${st.votingEnabled ? "active" : ""}" id="net-vote-on" type="button">فعال</button>
          <button class="chip ${!st.votingEnabled ? "active" : ""}" id="net-vote-off" type="button">آزاد</button>
        </div>
      </div>

      <button class="btn btn-primary" id="btn-net-start" type="button" ${st.players.length < 3 ? "disabled" : ""}>
        🚀 شروع دور (${toFa(st.players.length)} بازیکن)
      </button>
      ${st.players.length < 3 ? `<p class="muted" style="text-align:center;margin-top:8px">برای شروع حداقل ۳ بازیکن باید وارد اتاق شوند.</p>` : ""}`
      : "";

    root.innerHTML = `
      ${hostInviteHtml}
      <div class="card">
        <div class="section-title">بازیکنان حاضر (${toFa(st.players.length)} از ۱۲)</div>
        <div class="player-list">${playersHtml}</div>
      </div>
      ${hostControlsHtml}
    `;

    const refBtn = document.getElementById("btn-refresh-ip");
    if (refBtn && hasAndroidBridge) {
      refBtn.onclick = () => {
        const info = JSON.parse(window.AndroidBridge.getNetworkInfo());
        state.net.hostInfo = Object.assign({}, state.net.hostInfo, info);
        showToast("آدرس بروز شد: " + info.primaryIp);
        render();
      };
    }

    root.querySelectorAll("[data-kick]").forEach((btn) => {
      btn.onclick = async () => { await apiPost("/api/kick", { targetId: btn.getAttribute("data-kick") }); };
    });

    root.querySelectorAll("[data-net-cat]").forEach((btn) => {
      btn.onclick = async () => {
        const c = btn.getAttribute("data-net-cat");
        const cats = [...(st.selectedCategories || [])];
        const idx = cats.indexOf(c);
        if (idx >= 0) cats.splice(idx, 1);
        else cats.push(c);
        await apiPost("/api/settings", { categories: cats });
      };
    });

    const vOn = document.getElementById("net-vote-on");
    const vOff = document.getElementById("net-vote-off");
    if (vOn) vOn.onclick = () => apiPost("/api/settings", { votingEnabled: true });
    if (vOff) vOff.onclick = () => apiPost("/api/settings", { votingEnabled: false });

    const startBtn = document.getElementById("btn-net-start");
    if (startBtn) {
      startBtn.onclick = async () => {
        try {
          const res = await apiPost("/api/start", { playerId: state.net.playerId });
          if (res.state) {
            state.net.serverState = res.state;
            state.net.draftAnswer = "";
            render();
          }
          vibrate(25);
        } catch (e) {
          showToast(e.message);
        }
      };
    }
  }

  function renderNetAnswering(root, st, isHost) {
    const doneCount = st.players.filter((p) => p.hasAnswered).length;
    const alreadySubmitted = Boolean(st.myAnswer);

    if (!alreadySubmitted) {
      root.innerHTML = `
        <div class="card card-accent question-card">
          <span class="tag tag-violet">${esc(st.category)}</span>
          <div class="question-text">${esc(st.myQuestion)}</div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <label class="field-label" style="margin:0">پاسخ مخفی شما</label>
            <span id="net-ans-progress" class="tag tag-green">${toFa(doneCount)} از ${toFa(st.players.length)} ثبت شده</span>
          </div>
          <textarea id="net-ans-input" class="textarea" maxlength="200" placeholder="پاسخ خودت رو بنویس...">${esc(state.net.draftAnswer)}</textarea>
          <div class="spacer-md"></div>
          <button class="btn btn-primary" id="btn-net-submit" type="button">🔒 ثبت پاسخ</button>
        </div>
      `;

      const inp = document.getElementById("net-ans-input");
      inp.addEventListener("input", () => { state.net.draftAnswer = inp.value; });

      document.getElementById("btn-net-submit").onclick = async () => {
        const val = inp.value.trim();
        if (!val) {
          showToast("لطفاً اول پاسخت رو بنویس.");
          return;
        }
        try {
          const updated = await apiPost("/api/answer", { playerId: state.net.playerId, answer: val });
          state.net.serverState = updated;
          state.net.draftAnswer = "";
          vibrate(25);
          render();
        } catch (e) {
          showToast(e.message);
        }
      };
      return;
    }

    root.innerHTML = `
      <div class="card card-success" style="text-align:center;padding:22px 16px">
        <span class="tag tag-green">پاسخ ثبت شد!</span>
        <div style="font-size:1.15rem;font-weight:800;margin:10px 0 4px">«${esc(st.myAnswer)}»</div>
        <div class="muted">منتظر بقیه بازیکنان (${toFa(doneCount)} از ${toFa(st.players.length)} نفر)...</div>
      </div>

      <div class="card">
        <div class="section-title">وضعیت پاسخ‌ها</div>
        <div class="player-list">
          ${st.players
            .map(
              (p) => `
            <div class="player-row">
              <div class="player-left">
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              <span class="tag ${p.hasAnswered ? "tag-green" : "tag-amber"}">${p.hasAnswered ? "✓ آماده" : "در حال نوشتن..."}</span>
            </div>`
            )
            .join("")}
        </div>
      </div>

      ${isHost ? `<button class="btn btn-secondary" id="btn-force-reveal" type="button">⚡ نمایش فوری همه پاسخ‌ها</button>` : ""}
    `;

    const forceBtn = document.getElementById("btn-force-reveal");
    if (forceBtn) forceBtn.onclick = () => apiPost("/api/force_reveal", {});
  }

  function renderNetReveal(root, st, isHost) {
    const votedCount = st.players.filter((p) => p.hasVoted).length;

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">سوال اصلی جمع</span>
        <div class="question-text" style="font-size:1.18rem">${esc(st.majorityQuestion)}</div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div class="section-title" style="margin:0">
          همه پاسخ‌ها ${st.votingEnabled ? "· برای رأی روی مظنون بزنید" : "· هر کس از جوابش دفاع کنه!"}
        </div>
        ${st.votingEnabled ? `<span class="tag tag-amber">${toFa(votedCount)} از ${toFa(st.players.length)} رأی</span>` : ""}
      </div>

      <div class="answers-grid">
        ${st.players
          .map((p) => {
            const isMyVote = st.myVote === p.id;
            const isMe = p.id === state.net.playerId;
            const canVote = st.votingEnabled && !isMe;
            return `
            <div class="answer-card ${canVote ? "votable" : ""} ${isMyVote ? "selected" : ""}" ${canVote ? `data-vote="${p.id}"` : ""}>
              <div class="answer-header">
                <div class="player-left">
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.78rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)} ${isMe ? "(شما)" : ""}</div>
                </div>
                ${isMyVote ? `<span class="tag tag-rose">رأی شما</span>` : ""}
              </div>
              <div class="answer-body">${esc(p.answer || "")}</div>
            </div>`;
          })
          .join("")}
      </div>

      ${
        isHost
          ? `<button class="btn btn-danger" id="btn-net-reveal-imp" type="button">🎭 افشای غریبه</button>`
          : `<div class="muted" style="text-align:center">از جوابت دفاع کن! وقتی بحث تموم شد، میزبان غریبه رو افشا می‌کنه.</div>`
      }
    `;

    root.querySelectorAll("[data-vote]").forEach((card) => {
      card.onclick = async () => {
        vibrate(15);
        const targetId = card.getAttribute("data-vote");
        const updated = await apiPost("/api/vote", { playerId: state.net.playerId, targetId });
        state.net.serverState = updated;
        render();
      };
    });

    const revBtn = document.getElementById("btn-net-reveal-imp");
    if (revBtn) {
      revBtn.onclick = async () => {
        vibrate(45);
        await apiPost("/api/reveal_imposter", {});
      };
    }
  }

  function renderNetResult(root, st, isHost) {
    const imp = st.players.find((p) => p.id === st.imposterId) || {
      name: st.imposterName,
      color: "#F43F5E",
      answer: ""
    };
    const sorted = [...st.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">غریبه این دور بود:</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.7rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">پاسخش بود: <strong style="color:#fff">«${esc(imp.answer)}»</strong></div>
        ${
          st.votingEnabled
            ? `<div style="margin-top:10px"><span class="tag ${st.imposterCaught ? "tag-green" : "tag-rose"}">${
                st.imposterCaught ? "غریبه لو رفت! (۱+ برای رأی‌دهندگان درست)" : "غریبه قسر در رفت! (۲+ برای غریبه)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">سوال اصلی جمع</div>
          <div class="compare-q">${esc(st.majorityQuestion)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">سوال مخفیِ ${esc(imp.name)}</div>
          <div class="compare-q">${esc(st.imposterQuestion)}</div>
        </div>
      </div>

      ${
        st.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">رأی‌ها و جدول امتیاز</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:22px">${toFa(idx + 1)}.</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div>
                    <div class="player-name">${esc(p.name)}</div>
                    ${p.voteTargetName ? `<div style="font-size:0.75rem;color:var(--text-muted)">رأی داد به: ${esc(p.voteTargetName)}</div>` : ""}
                  </div>
                </div>
                <span class="tag tag-amber">${toFa(p.score)} امتیاز</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      ${
        isHost
          ? `
        <div class="btn-row">
          <button class="btn btn-secondary" id="btn-net-lobby" type="button">لابی</button>
          <button class="btn btn-primary" id="btn-net-next" type="button">دور بعدی ←</button>
        </div>`
          : `<div class="muted" style="text-align:center">منتظر شروع دور بعدی توسط میزبان...</div>`
      }
    `;

    const lobbyBtn = document.getElementById("btn-net-lobby");
    const nextBtn = document.getElementById("btn-net-next");
    if (lobbyBtn) lobbyBtn.onclick = () => apiPost("/api/back_to_lobby", {});
    if (nextBtn) nextBtn.onclick = async () => {
      try {
        const res = await apiPost("/api/start", { playerId: state.net.playerId });
        if (res.state) {
          state.net.serverState = res.state;
          state.net.draftAnswer = "";
          render();
        }
      } catch (e) {
        showToast(e.message);
      }
    };
  }

  // Boot
  loadQuestions();
})();
