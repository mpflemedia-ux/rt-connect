/* RT Connect v1 — Main PWA Application */
(function () {
  "use strict";

  const CFG = window.RT_CONFIG;
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  const STATUS_ORDER = ["diterima", "dalam_semakan", "ditugaskan", "dalam_tindakan", "selesai"];
  const CATEGORIES = ["keselamatan", "kebersihan", "infrastruktur", "bising", "pertikaian", "lain-lain"];
  const BIZ_CATS = ["makanan", "servis", "bengkel", "kesihatan", "pendidikan", "runcit", "lain-lain"];
  const ROLES = ["resident", "ajk", "bendahari", "setiausaha", "pengerusi"];

  const state = {
    lang: localStorage.getItem("rt_lang") || "ms",
    session: null,
    krts: [],
    memberships: [],
    activeMembership: null,
    bundle: null,
    tab: "home",
    authMode: "login",
    ajkSub: "cases",
    noticeFilter: "all",
    bizFilter: "all",
    bizSearch: "",
    caseFilter: "all",
    showNewComplaint: false,
    showNewNotice: false,
    showNewBiz: false,
    gps: null,
    complaints: [],
    allComplaints: [],
    notices: [],
    businesses: [],
    members: [],
    report: null,
    reportYear: new Date().getFullYear(),
    reportMonth: new Date().getMonth() + 1,
    ratingDraft: {}
  };

  function t(key) {
    return (window.RT_I18N[state.lang] && window.RT_I18N[state.lang][key]) || window.RT_I18N.ms[key] || key;
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function fmtDate(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString(state.lang === "ms" ? "ms-MY" : "en-MY", {
        timeZone: "Asia/Kuala_Lumpur",
        day: "2-digit", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit"
      });
    } catch (e) { return iso; }
  }

  function cleanTel(phone) { return String(phone || "").replace(/[^0-9+]/g, ""); }
  function cleanWa(phone) {
    let p = String(phone || "").replace(/[^0-9]/g, "");
    if (p.startsWith("0")) p = "60" + p.slice(1);
    return p;
  }

  let toastTimer;
  function showToast(msg, kind) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.className = "toast show " + (kind || "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = "toast"; }, 3600);
  }

  async function rpc(name, params) {
    const { data, error } = await sb.rpc(name, params || {});
    if (error) throw new Error(error.message || "RPC error");
    return data;
  }

  function isCommittee() {
    const m = state.activeMembership;
    return !!(m && m.status === "approved" && ["ajk", "bendahari", "setiausaha", "pengerusi", "platform_admin"].includes(m.role));
  }

  function statusBadge(st) {
    const map = { diterima: "badge-neutral", dalam_semakan: "badge-warn", ditugaskan: "badge-primary", dalam_tindakan: "badge-primary", selesai: "badge-ok" };
    return '<span class="badge ' + (map[st] || "badge-neutral") + '">' + esc(t("st_" + st)) + '</span>';
  }

  function pipelineHtml(st) {
    const idx = STATUS_ORDER.indexOf(st);
    return '<div class="pipeline" aria-label="' + esc(t("st_" + st)) + '">' +
      STATUS_ORDER.map((s, i) => '<div class="pipe-step ' + (i <= idx ? "done" : "") + '" title="' + esc(t("st_" + s)) + '"></div>').join("") +
      '</div>';
  }

  function updateHeader() {
    const m = state.activeMembership;
    document.getElementById("brandTitle").textContent = m && m.krt_name ? m.krt_name : CFG.appName;
    document.getElementById("brandSub").textContent = m && m.krt_area ? m.krt_area : t("appTagline");
    document.getElementById("langToggle").textContent = state.lang === "ms" ? "EN" : "BM";
    const signoutBtn = document.getElementById("signoutBtn");
    signoutBtn.textContent = t("btnSignout");
    signoutBtn.classList.toggle("hidden", !state.session);
  }

  function renderNav() {
    const nav = document.getElementById("bottomNav");
    if (!state.session || !state.activeMembership || state.activeMembership.status !== "approved") {
      nav.classList.add("hidden");
      return;
    }
    nav.classList.remove("hidden");
    const items = [
      { id: "home", ico: "🏠", lbl: t("navHome") },
      { id: "complaints", ico: "📋", lbl: t("navComplaints") },
      { id: "notices", ico: "📢", lbl: t("navNotices") },
      { id: "biz", ico: "🏪", lbl: t("navBiz") },
      { id: "sos", ico: "🚨", lbl: t("navSos"), cls: "sos-nav" }
    ];
    if (isCommittee()) items.push({ id: "ajk", ico: "🛡️", lbl: t("navAjk") });
    nav.innerHTML = items.map((it) =>
      '<button type="button" class="nav-item ' + (it.cls || "") + ' ' + (state.tab === it.id ? "active" : "") + '" data-nav="' + it.id + '">' +
      '<span class="nav-ico">' + it.ico + '</span><span>' + esc(it.lbl) + '</span></button>'
    ).join("");
    nav.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.nav));
    });
  }

  async function switchTab(tab) {
    state.tab = tab;
    state.showNewComplaint = false;
    state.showNewNotice = false;
    state.showNewBiz = false;
    renderNav();
    await loadTabData(tab);
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function loadTabData(tab) {
    const m = state.activeMembership;
    if (!m || m.status !== "approved") return;
    const krtId = m.krt_id;
    try {
      if (tab === "home" || tab === "sos") {
        state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
      } else if (tab === "complaints") {
        state.complaints = await rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "mine" });
      } else if (tab === "notices") {
        state.notices = await rpc("rt_list_notices", { p_krt_id: krtId });
      } else if (tab === "biz") {
        state.businesses = await rpc("rt_list_businesses", { p_krt_id: krtId, p_include_pending: false });
      } else if (tab === "ajk" && isCommittee()) {
        state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
        if (state.ajkSub === "cases") {
          state.allComplaints = await rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "all" });
        } else if (state.ajkSub === "members") {
          state.members = await rpc("rt_list_members", { p_krt_id: krtId });
        } else if (state.ajkSub === "biz") {
          state.businesses = await rpc("rt_list_businesses", { p_krt_id: krtId, p_include_pending: true });
        } else if (state.ajkSub === "report") {
          state.report = await rpc("rt_monthly_summary", { p_krt_id: krtId, p_year: state.reportYear, p_month: state.reportMonth });
        }
      }
    } catch (err) {
      showToast(t("errGeneric") + err.message, "error");
    }
  }

  function render() {
    updateHeader();
    renderNav();
    const main = document.getElementById("appMain");
    if (!state.session) { main.innerHTML = renderAuth(); bindAuthEvents(); return; }
    if (!state.activeMembership) { main.innerHTML = renderCompleteProfile(); bindCompleteProfileEvents(); return; }
    if (state.activeMembership.status !== "approved") {
      main.innerHTML = renderPending();
      document.getElementById("refreshStatusBtn")?.addEventListener("click", () => bootSession());
      return;
    }
    if (state.tab === "home") { main.innerHTML = renderHome(); bindHomeEvents(); }
    else if (state.tab === "complaints") { main.innerHTML = renderComplaints(); bindComplaintEvents(); }
    else if (state.tab === "notices") { main.innerHTML = renderNotices(); bindNoticeEvents(); }
    else if (state.tab === "biz") { main.innerHTML = renderBiz(); bindBizEvents(); }
    else if (state.tab === "sos") { main.innerHTML = renderSos(); }
    else if (state.tab === "ajk" && isCommittee()) { main.innerHTML = renderAjk(); bindAjkEvents(); }
  }

  function renderAuth() {
    const krtOptions = state.krts.map((k) =>
      '<option value="' + esc(k.id) + '">' + esc(k.name) + (k.area ? " — " + esc(k.area) : "") + '</option>'
    ).join("");
    const isLogin = state.authMode === "login";
    return '<div class="card">' +
      '<div class="seg-tabs">' +
      '<button type="button" class="seg-tab ' + (isLogin ? "active" : "") + '" data-authmode="login">' + esc(t("tabLogin")) + '</button>' +
      '<button type="button" class="seg-tab ' + (!isLogin ? "active" : "") + '" data-authmode="signup">' + esc(t("tabSignup")) + '</button>' +
      '</div>' +
      (isLogin ? (
        '<h2 class="card-title">' + esc(t("loginTitle")) + '</h2>' +
        '<form id="loginForm">' +
        '<div class="field"><label for="lEmail">' + esc(t("email")) + '</label><input id="lEmail" type="email" required autocomplete="email" /></div>' +
        '<div class="field"><label for="lPass">' + esc(t("password")) + '</label><input id="lPass" type="password" required autocomplete="current-password" /></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnLogin")) + '</button></form>'
      ) : (
        '<h2 class="card-title">' + esc(t("signupTitle")) + '</h2>' +
        '<form id="signupForm">' +
        '<div class="field"><label for="sKrt">' + esc(t("chooseKrt")) + '</label><select id="sKrt" required>' + krtOptions + '</select></div>' +
        '<div class="field"><label for="sName">' + esc(t("fullName")) + '</label><input id="sName" type="text" required autocomplete="name" /></div>' +
        '<div class="field"><label for="sUnit">' + esc(t("unitAddress")) + '</label><input id="sUnit" type="text" required placeholder="No. 12, Jalan Harmoni 2" /></div>' +
        '<div class="field"><label for="sPhone">' + esc(t("phone")) + '</label><input id="sPhone" type="tel" required placeholder="012-3456789" /></div>' +
        '<div class="field"><label for="sEmail">' + esc(t("email")) + '</label><input id="sEmail" type="email" required autocomplete="email" /></div>' +
        '<div class="field"><label for="sPass">' + esc(t("password")) + ' <span class="muted small">(' + esc(t("passwordHint")) + ')</span></label><input id="sPass" type="password" required minlength="6" autocomplete="new-password" /></div>' +
        '<div class="checkbox-row"><input id="sPdpa" type="checkbox" required /><label for="sPdpa" style="margin:0;font-weight:600;font-size:0.9rem">' + esc(t("pdpaLabel")) + '</label></div>' +
        '<details style="margin-bottom:14px"><summary class="small" style="font-weight:700;color:var(--primary);cursor:pointer">' + esc(t("pdpaTitle")) + '</summary><p class="muted small" style="margin-top:6px">' + esc(t("pdpaBody")) + '</p></details>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnSignup")) + '</button></form>'
      )) + '</div>';
  }

  function bindAuthEvents() {
    document.querySelectorAll("[data-authmode]").forEach((b) => {
      b.addEventListener("click", () => { state.authMode = b.dataset.authmode; render(); });
    });
    document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const { error } = await sb.auth.signInWithPassword({
          email: document.getElementById("lEmail").value.trim(),
          password: document.getElementById("lPass").value
        });
        if (error) throw error;
        await bootSession();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    document.getElementById("signupForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const krtId = document.getElementById("sKrt").value;
      const fullName = document.getElementById("sName").value.trim();
      const unitAddress = document.getElementById("sUnit").value.trim();
      const phone = document.getElementById("sPhone").value.trim();
      const email = document.getElementById("sEmail").value.trim();
      const password = document.getElementById("sPass").value;
      const pdpa = document.getElementById("sPdpa").checked;
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const { data, error } = await sb.auth.signUp({ email, password });
        if (error) throw error;
        if (data.session) {
          await rpc("rt_register_member", { p_krt_id: krtId, p_full_name: fullName, p_unit_address: unitAddress, p_phone: phone, p_pdpa_consent: pdpa });
          await bootSession();
        } else {
          localStorage.setItem("rt_pending_reg", JSON.stringify({ krtId, fullName, unitAddress, phone, pdpa }));
          showToast(t("checkEmailNotice"), "ok");
          state.authMode = "login";
          render();
        }
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
  }

  function renderCompleteProfile() {
    const krtOptions = state.krts.map((k) => '<option value="' + esc(k.id) + '">' + esc(k.name) + (k.area ? " — " + esc(k.area) : "") + '</option>').join("");
    return '<div class="card"><h2 class="card-title">' + esc(t("needProfile")) + '</h2><form id="profileForm">' +
      '<div class="field"><label for="pKrt">' + esc(t("chooseKrt")) + '</label><select id="pKrt" required>' + krtOptions + '</select></div>' +
      '<div class="field"><label for="pName">' + esc(t("fullName")) + '</label><input id="pName" type="text" required /></div>' +
      '<div class="field"><label for="pUnit">' + esc(t("unitAddress")) + '</label><input id="pUnit" type="text" required /></div>' +
      '<div class="field"><label for="pPhone">' + esc(t("phone")) + '</label><input id="pPhone" type="tel" required /></div>' +
      '<div class="checkbox-row"><input id="pPdpa" type="checkbox" required /><label for="pPdpa" style="margin:0;font-weight:600;font-size:0.9rem">' + esc(t("pdpaLabel")) + '</label></div>' +
      '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnSignup")) + '</button></form></div>';
  }

  function bindCompleteProfileEvents() {
    document.getElementById("profileForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_register_member", {
          p_krt_id: document.getElementById("pKrt").value,
          p_full_name: document.getElementById("pName").value.trim(),
          p_unit_address: document.getElementById("pUnit").value.trim(),
          p_phone: document.getElementById("pPhone").value.trim(),
          p_pdpa_consent: document.getElementById("pPdpa").checked
        });
        await bootSession();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
  }

  function renderPending() {
    const m = state.activeMembership;
    const isRej = m.status === "rejected";
    return '<div class="card" style="text-align:center;padding:28px 18px">' +
      '<div style="font-size:3rem;margin-bottom:8px">' + (isRej ? "⛔" : "⏳") + '</div>' +
      '<h2 class="card-title">' + esc(isRej ? t("rejectedTitle") : t("pendingTitle")) + '</h2>' +
      '<p class="muted">' + esc(isRej ? t("rejectedDesc") : t("pendingDesc")) + '</p>' +
      '<div class="divider"></div>' +
      '<p class="small"><strong>' + esc(m.full_name) + '</strong><br/>' + esc(m.unit_address) + ' • ' + esc(m.phone) + '<br/>' + esc(m.krt_name) + '</p>' +
      '<button id="refreshStatusBtn" type="button" class="btn btn-primary btn-full" style="margin-top:14px">' + esc(t("btnRefresh")) + '</button></div>';
  }

  function renderHome() {
    const m = state.activeMembership;
    const b = state.bundle;
    const notices = (b && b.recent_notices) || [];
    const dash = b && b.dashboard;
    return '<div class="card"><div class="row"><div>' +
      '<div class="muted small">' + esc(t("welcomeHi")) + '</div>' +
      '<div style="font-size:1.25rem;font-weight:800">' + esc(m.full_name) + '</div>' +
      '<div class="muted small">' + esc(m.unit_address) + ' • <span class="badge badge-primary">' + esc(t("role_" + m.role)) + '</span></div>' +
      '</div>' + (m.krt_is_demo ? '<span class="badge badge-demo">' + esc(t("demoBadge")) + '</span>' : "") + '</div>' +
      (b ? '<div class="divider"></div><div class="row"><span class="muted">' + esc(t("openComplaintsCount")) + '</span><strong style="font-size:1.2rem;color:var(--primary)">' + (b.my_open_complaints || 0) + '</strong></div>' : "") +
      '</div>' +
      '<div class="sos-banner" id="homeSosBanner" role="button" tabindex="0"><div><h3>🚨 ' + esc(t("quickSosTitle")) + '</h3><p>' + esc(t("quickSosDesc")) + '</p></div><span style="font-size:1.6rem;font-weight:900">→</span></div>' +
      '<div class="quick-grid">' +
      '<button type="button" class="quick-tile" data-go="complaints"><span class="ico">📋</span><span>' + esc(t("quickNewComplaint")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="notices"><span class="ico">📢</span><span>' + esc(t("quickNotices")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="biz"><span class="ico">🏪</span><span>' + esc(t("quickBiz")) + '</span></button>' +
      (isCommittee() ? '<button type="button" class="quick-tile" data-go="ajk"><span class="ico">🛡️</span><span>' + esc(t("quickAjk")) + '</span></button>' : '<button type="button" class="quick-tile" data-go="sos"><span class="ico">☎️</span><span>' + esc(t("navSos")) + '</span></button>') +
      '</div>' +
      (dash ? '<div class="stats-grid"><div class="stat-card"><div class="stat-val">' + dash.complaints_pending + '</div><div class="stat-lbl">' + esc(t("statPendingComp")) + '</div></div><div class="stat-card"><div class="stat-val">' + dash.pending_residents + '</div><div class="stat-lbl">' + esc(t("statPendingRes")) + '</div></div></div>' : "") +
      '<div class="row" style="margin:8px 0"><strong style="font-size:1.05rem">' + esc(t("latestNotices")) + '</strong><button type="button" class="btn btn-ghost btn-sm" data-go="notices">' + esc(t("seeAll")) + '</button></div>' +
      (notices.length ? notices.slice(0, 3).map((n) => renderNoticeCard(n, true)).join("") : '<div class="card"><p class="muted">' + esc(t("noNotices")) + '</p></div>');
  }

  function bindHomeEvents() {
    document.getElementById("homeSosBanner")?.addEventListener("click", () => switchTab("sos"));
    document.querySelectorAll("[data-go]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.go)));
  }

  function renderComplaints() {
    const catOpts = CATEGORIES.map((c) => '<option value="' + c + '">' + esc(t("cat_" + c)) + '</option>').join("");
    return '<h2 class="page-title"><span>' + esc(t("complaintsTitle")) + '</span><button type="button" class="btn btn-primary btn-sm" id="toggleNewComp">' + esc(state.showNewComplaint ? t("btnCancel") : t("btnNewComplaint")) + '</button></h2>' +
      (state.showNewComplaint ? (
        '<div class="card"><form id="newCompForm">' +
        '<div class="field"><label for="cCat">' + esc(t("catLabel")) + '</label><select id="cCat">' + catOpts + '</select></div>' +
        '<div class="field"><label for="cTitle">' + esc(t("complaintTitle")) + '</label><input id="cTitle" type="text" required minlength="3" /></div>' +
        '<div class="field"><label for="cDesc">' + esc(t("complaintDesc")) + '</label><textarea id="cDesc" required minlength="5"></textarea></div>' +
        '<div class="field"><label for="cPhoto">' + esc(t("photoLabel")) + '</label><input id="cPhoto" type="file" accept="image/jpeg,image/png,image/webp" /></div>' +
        '<div class="field"><label>' + esc(t("locationLabel")) + '</label><button type="button" class="btn btn-outline btn-sm" id="getGpsBtn">📍 ' + esc(t("btnGetGps")) + '</button><div id="gpsStatus" class="muted small" style="margin-top:6px">' + (state.gps ? esc(t("gpsCaptured")) + " " + state.gps.lat.toFixed(5) + ", " + state.gps.lng.toFixed(5) : "") + '</div></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnSubmitComplaint")) + '</button></form></div>'
      ) : "") +
      (state.complaints.length === 0 ? '<div class="card"><p class="muted">' + esc(t("noComplaints")) + '</p></div>' : state.complaints.map((c) => renderComplaintCard(c, false)).join(""));
  }

  function renderComplaintCard(c, isAjkView) {
    const hist = Array.isArray(c.history) ? c.history : [];
    const draftStars = state.ratingDraft[c.id] || 5;
    let html = '<div class="card" data-comp-id="' + esc(c.id) + '">' +
      '<div class="row"><strong>' + esc(c.ref_no) + '</strong>' + statusBadge(c.status) + '</div>' +
      '<div style="font-size:1.08rem;font-weight:800;margin:6px 0 4px">' + esc(c.title) + '</div>' +
      '<div class="muted small" style="margin-bottom:6px"><span class="badge badge-neutral">' + esc(t("cat_" + c.category)) + '</span> • ' + esc(fmtDate(c.created_at)) +
      (isAjkView && c.reporter_name ? '<br/>👤 ' + esc(c.reporter_name) + ' (' + esc(c.reporter_unit || "") + ') • <a href="tel:' + esc(cleanTel(c.reporter_phone)) + '">' + esc(c.reporter_phone || "") + '</a>' : "") +
      (c.assigned_to_name ? '<br/>🛠️ ' + esc(c.assigned_to_name) : "") + '</div>' +
      '<p style="margin:6px 0 8px">' + esc(c.description) + '</p>' + pipelineHtml(c.status) +
      '<div class="btn-row">' +
      (c.photo_path ? '<button type="button" class="btn btn-ghost btn-sm" data-view-photo="' + esc(c.photo_path) + '">🖼️ ' + esc(t("viewPhoto")) + '</button>' : "") +
      (c.lat != null && c.lng != null ? '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + encodeURIComponent(c.lat + "," + c.lng) + '">📍 ' + esc(t("viewMap")) + '</a>' : "") +
      '</div><div class="photo-slot" id="photo-' + esc(c.id) + '"></div>';
    if (hist.length) {
      html += '<details style="margin-top:10px"><summary class="small" style="font-weight:700;color:var(--primary);cursor:pointer">' + esc(t("statusHistory")) + ' (' + hist.length + ')</summary><div style="margin-top:6px">' +
        hist.map((h) => '<div class="history-item"><strong>' + esc(t("st_" + h.to_status)) + '</strong> • <span class="muted small">' + esc(fmtDate(h.created_at)) + '</span>' + (h.changed_by_name ? '<div class="muted small">' + esc(h.changed_by_name) + '</div>' : "") + (h.note ? '<div>' + esc(h.note) + '</div>' : "") + '</div>').join("") +
        '</div></details>';
    }
    if (!isAjkView && c.status === "selesai" && !c.resident_confirmed) {
      html += '<div class="divider"></div><div style="font-weight:700;font-size:0.95rem">' + esc(t("ratePrompt")) + '</div><div class="stars">' +
        [1, 2, 3, 4, 5].map((n) => '<button type="button" class="star-btn ' + (n <= draftStars ? "active" : "") + '" data-star="' + n + '" data-cid="' + esc(c.id) + '">★</button>').join("") +
        '</div><div class="field" style="margin-bottom:8px"><input type="text" id="fb-' + esc(c.id) + '" placeholder="' + esc(t("feedbackPlaceholder")) + '" /></div>' +
        '<button type="button" class="btn btn-ok btn-sm btn-full" data-submit-rate="' + esc(c.id) + '">' + esc(t("btnSubmitRating")) + '</button>';
    }
    if (c.resident_confirmed) {
      html += '<div class="divider"></div><div class="small" style="color:var(--ok);font-weight:700">✅ ' + esc(t("ratedLabel")) + ': ' + "★".repeat(c.resident_rating || 0) + ' (' + c.resident_rating + '/5)' + (c.resident_feedback ? " — " + esc(c.resident_feedback) : "") + '</div>';
    }
    if (isAjkView) {
      html += '<div class="divider"></div><div class="field" style="margin-bottom:8px"><label class="small">' + esc(t("updateStatus")) + '</label><select id="ajk-st-' + esc(c.id) + '">' +
        STATUS_ORDER.map((s) => '<option value="' + s + '" ' + (c.status === s ? "selected" : "") + '>' + esc(t("st_" + s)) + '</option>').join("") +
        '</select></div><div class="field" style="margin-bottom:8px"><input type="text" id="ajk-as-' + esc(c.id) + '" value="' + esc(c.assigned_to_name || "") + '" placeholder="' + esc(t("assignedTo")) + '" /></div>' +
        '<div class="field" style="margin-bottom:8px"><input type="text" id="ajk-nt-' + esc(c.id) + '" placeholder="' + esc(t("statusNote")) + '" /></div>' +
        '<button type="button" class="btn btn-primary btn-sm btn-full" data-ajk-save-comp="' + esc(c.id) + '">' + esc(t("btnSave")) + '</button>';
    }
    return html + '</div>';
  }

  function bindPhotoButtons() {
    document.querySelectorAll("[data-view-photo]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const path = btn.dataset.viewPhoto;
        const card = btn.closest("[data-comp-id]");
        const slot = card && card.querySelector(".photo-slot");
        btn.disabled = true;
        try {
          const { data, error } = await sb.storage.from(CFG.storageBucket).createSignedUrl(path, 300);
          if (error) throw error;
          if (slot) slot.innerHTML = '<img class="photo-preview" src="' + esc(data.signedUrl) + '" alt="Gambar aduan" />';
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
        finally { btn.disabled = false; }
      });
    });
  }

  function bindComplaintEvents() {
    document.getElementById("toggleNewComp")?.addEventListener("click", () => { state.showNewComplaint = !state.showNewComplaint; state.gps = null; render(); });
    document.getElementById("getGpsBtn")?.addEventListener("click", () => {
      if (!navigator.geolocation) { showToast("GPS tidak disokong", "error"); return; }
      navigator.geolocation.getCurrentPosition((pos) => {
        state.gps = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const el = document.getElementById("gpsStatus");
        if (el) el.textContent = t("gpsCaptured") + " " + state.gps.lat.toFixed(5) + ", " + state.gps.lng.toFixed(5);
      }, (err) => showToast(t("errGeneric") + err.message, "error"), { enableHighAccuracy: true, timeout: 10000 });
    });
    document.getElementById("newCompForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const krtId = state.activeMembership.krt_id;
        let photoPath = null;
        const file = document.getElementById("cPhoto").files[0];
        if (file) {
          const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
          const fname = krtId + "/" + state.session.user.id + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "." + ext;
          const { error: upErr } = await sb.storage.from(CFG.storageBucket).upload(fname, file, { upsert: false });
          if (upErr) throw upErr;
          photoPath = fname;
        }
        await rpc("rt_create_complaint", {
          p_krt_id: krtId, p_category: document.getElementById("cCat").value,
          p_title: document.getElementById("cTitle").value.trim(),
          p_description: document.getElementById("cDesc").value.trim(),
          p_photo_path: photoPath, p_lat: state.gps ? state.gps.lat : null, p_lng: state.gps ? state.gps.lng : null
        });
        showToast(t("savedOk"), "ok");
        state.showNewComplaint = false; state.gps = null;
        await loadTabData("complaints"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    document.querySelectorAll("[data-star]").forEach((btn) => {
      btn.addEventListener("click", () => { state.ratingDraft[btn.dataset.cid] = Number(btn.dataset.star); render(); });
    });
    document.querySelectorAll("[data-submit-rate]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.submitRate;
        btn.disabled = true;
        try {
          await rpc("rt_rate_complaint", { p_complaint_id: cid, p_rating: state.ratingDraft[cid] || 5, p_feedback: document.getElementById("fb-" + cid)?.value.trim() || null });
          showToast(t("savedOk"), "ok");
          await loadTabData("complaints"); render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
      });
    });
    bindPhotoButtons();
  }

  function renderNoticeCard(n, compact) {
    const badgeCls = n.kind === "amaran" ? "badge-danger" : n.kind === "aktiviti" ? "badge-ok" : "badge-primary";
    const krtName = state.activeMembership?.krt_name || "KRT";
    const waText = "*" + krtName + " — " + t("kind_" + n.kind) + "*\n" + n.title + "\n\n" + n.body +
      (n.event_date ? "\n\n📅 " + fmtDate(n.event_date) : "") + (n.event_location ? "\n📍 " + n.event_location : "");
    const myStatus = n.my_rsvp ? n.my_rsvp.status : null;
    const myPax = n.my_rsvp ? n.my_rsvp.pax : 1;
    let html = '<div class="card"><div class="row"><div><span class="badge ' + badgeCls + '">' + esc(t("kind_" + n.kind)) + '</span>' + (n.pinned ? ' <span class="badge badge-warn">📌</span>' : "") + '</div><span class="muted small">' + esc(fmtDate(n.created_at)) + '</span></div>' +
      '<div style="font-size:1.08rem;font-weight:800;margin:8px 0 6px">' + esc(n.title) + '</div>' +
      '<p style="margin:0 0 8px;white-space:pre-line">' + esc(n.body) + '</p>' +
      (n.event_date ? '<div class="small" style="font-weight:700">📅 ' + esc(fmtDate(n.event_date)) + '</div>' : "") +
      (n.event_location ? '<div class="small" style="font-weight:700">📍 ' + esc(n.event_location) + '</div>' : "");
    if (!compact && n.kind === "aktiviti") {
      html += '<div class="divider"></div><div class="row" style="margin-bottom:8px"><span class="small"><strong>' + (n.rsvp_count || 0) + '</strong> ' + esc(t("rsvpTotal")) + '</span>' +
        '<label class="small">' + esc(t("paxLabel")) + ': <input type="number" min="1" max="20" value="' + myPax + '" id="pax-' + esc(n.id) + '" style="width:64px;padding:4px 8px;border:1px solid #CBD5E1;border-radius:8px;font-size:1rem" /></label></div>' +
        '<div class="btn-row"><button type="button" class="btn btn-sm ' + (myStatus === "hadir" ? "btn-ok" : "btn-outline") + '" data-rsvp="' + esc(n.id) + '" data-rsvp-st="hadir">✅ ' + esc(t("rsvpGoing")) + '</button>' +
        '<button type="button" class="btn btn-sm ' + (myStatus === "tidak_hadir" ? "btn-danger" : "btn-ghost") + '" data-rsvp="' + esc(n.id) + '" data-rsvp-st="tidak_hadir">' + esc(t("rsvpNotGoing")) + '</button></div>';
    }
    if (!compact) {
      html += '<div class="btn-row"><a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(waText) + '">📲 ' + esc(t("shareWa")) + '</a>' +
        (isCommittee() ? '<button type="button" class="btn btn-ghost btn-sm" data-del-notice="' + esc(n.id) + '">🗑️</button>' : "") + '</div>';
    }
    return html + '</div>';
  }

  function renderNotices() {
    const filtered = state.notices.filter((n) => state.noticeFilter === "all" || n.kind === state.noticeFilter);
    return '<h2 class="page-title"><span>' + esc(t("noticesTitle")) + '</span>' +
      (isCommittee() ? '<button type="button" class="btn btn-primary btn-sm" id="toggleNewNotice">' + esc(state.showNewNotice ? t("btnCancel") : t("btnNewNotice")) + '</button>' : "") + '</h2>' +
      (state.showNewNotice && isCommittee() ? (
        '<div class="card"><form id="newNoticeForm">' +
        '<div class="field"><label for="nKind">' + esc(t("catLabel")) + '</label><select id="nKind"><option value="pengumuman">' + esc(t("kind_pengumuman")) + '</option><option value="amaran">' + esc(t("kind_amaran")) + '</option><option value="aktiviti">' + esc(t("kind_aktiviti")) + '</option></select></div>' +
        '<div class="field"><label for="nTitle">' + esc(t("complaintTitle")) + '</label><input id="nTitle" type="text" required /></div>' +
        '<div class="field"><label for="nBody">' + esc(t("complaintDesc")) + '</label><textarea id="nBody" required></textarea></div>' +
        '<div class="field"><label for="nDate">' + esc(t("eventDate")) + '</label><input id="nDate" type="datetime-local" /></div>' +
        '<div class="field"><label for="nLoc">' + esc(t("eventLocation")) + '</label><input id="nLoc" type="text" /></div>' +
        '<div class="checkbox-row"><input id="nPin" type="checkbox" /><label for="nPin" style="margin:0">' + esc(t("pinNotice")) + '</label></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnPostNotice")) + '</button></form></div>'
      ) : "") +
      '<div class="chips">' + ["all", "pengumuman", "amaran", "aktiviti"].map((k) =>
        '<button type="button" class="chip ' + (state.noticeFilter === k ? "active" : "") + '" data-nfilter="' + k + '">' + esc(k === "all" ? t("kindAll") : t("kind_" + k)) + '</button>'
      ).join("") + '</div>' +
      (filtered.length ? filtered.map((n) => renderNoticeCard(n, false)).join("") : '<div class="card"><p class="muted">' + esc(t("noNotices")) + '</p></div>');
  }

  function bindNoticeEvents() {
    document.getElementById("toggleNewNotice")?.addEventListener("click", () => { state.showNewNotice = !state.showNewNotice; render(); });
    document.querySelectorAll("[data-nfilter]").forEach((b) => b.addEventListener("click", () => { state.noticeFilter = b.dataset.nfilter; render(); }));
    document.getElementById("newNoticeForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const dt = document.getElementById("nDate").value;
        await rpc("rt_create_notice", {
          p_krt_id: state.activeMembership.krt_id, p_kind: document.getElementById("nKind").value,
          p_title: document.getElementById("nTitle").value.trim(), p_body: document.getElementById("nBody").value.trim(),
          p_event_date: dt ? new Date(dt).toISOString() : null, p_event_location: document.getElementById("nLoc").value.trim() || null,
          p_pinned: document.getElementById("nPin").checked
        });
        showToast(t("savedOk"), "ok"); state.showNewNotice = false; await loadTabData("notices"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-rsvp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nid = btn.dataset.rsvp;
        const pax = Number(document.getElementById("pax-" + nid)?.value || 1);
        try {
          await rpc("rt_rsvp_notice", { p_notice_id: nid, p_status: btn.dataset.rsvpSt, p_pax: pax });
          showToast(t("savedOk"), "ok"); await loadTabData("notices"); render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      });
    });
    document.querySelectorAll("[data-del-notice]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Padam notis ini?")) return;
        try { await rpc("rt_delete_notice", { p_notice_id: btn.dataset.delNotice }); await loadTabData("notices"); render(); }
        catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      });
    });
  }

  function renderBiz() {
    const q = state.bizSearch.toLowerCase();
    const list = state.businesses.filter((b) => {
      if (state.bizFilter !== "all" && b.category !== state.bizFilter) return false;
      if (q && !(b.name + " " + b.description + " " + (b.promo || "")).toLowerCase().includes(q)) return false;
      return true;
    });
    const catOpts = BIZ_CATS.map((c) => '<option value="' + c + '">' + esc(t("bizCat_" + c)) + '</option>').join("");
    return '<h2 class="page-title"><span>' + esc(t("bizTitle")) + '</span><button type="button" class="btn btn-primary btn-sm" id="toggleNewBiz">' + esc(state.showNewBiz ? t("btnCancel") : t("btnNewBiz")) + '</button></h2>' +
      (state.showNewBiz ? (
        '<div class="card"><form id="newBizForm">' +
        '<div class="field"><label for="bName">' + esc(t("bizName")) + '</label><input id="bName" type="text" required /></div>' +
        '<div class="field"><label for="bCat">' + esc(t("catLabel")) + '</label><select id="bCat">' + catOpts + '</select></div>' +
        '<div class="field"><label for="bDesc">' + esc(t("bizDesc")) + '</label><textarea id="bDesc" required></textarea></div>' +
        '<div class="field"><label for="bPhone">' + esc(t("phone")) + '</label><input id="bPhone" type="tel" required /></div>' +
        '<div class="field"><label for="bWa">' + esc(t("bizWa")) + '</label><input id="bWa" type="tel" /></div>' +
        '<div class="field"><label for="bPromo">' + esc(t("bizPromo")) + '</label><input id="bPromo" type="text" placeholder="Diskaun 10% untuk jiran KRT" /></div>' +
        '<div class="field"><label for="bUnit">' + esc(t("bizUnit")) + '</label><input id="bUnit" type="text" /></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnSubmitBiz")) + '</button></form></div>'
      ) : "") +
      '<div class="field"><input id="bizSearchInput" type="text" value="' + esc(state.bizSearch) + '" placeholder="🔍 ' + esc(t("searchBiz")) + '" /></div>' +
      '<div class="chips">' + ["all", ...BIZ_CATS].map((c) =>
        '<button type="button" class="chip ' + (state.bizFilter === c ? "active" : "") + '" data-bfilter="' + c + '">' + esc(t("bizCat_" + c)) + '</button>'
      ).join("") + '</div>' +
      (list.length ? list.map((b) =>
        '<div class="card"><div class="row"><span class="badge badge-primary">' + esc(t("bizCat_" + b.category)) + '</span>' +
        (b.status !== "approved" ? '<span class="badge ' + (b.status === "pending" ? "badge-warn" : "badge-danger") + '">' + esc(t(b.status === "pending" ? "statusPending" : "statusRejected")) + '</span>' : "") +
        '</div><div style="font-size:1.12rem;font-weight:800;margin:8px 0 4px">' + esc(b.name) + '</div>' +
        (b.unit_location ? '<div class="muted small">📍 ' + esc(b.unit_location) + '</div>' : "") +
        '<p style="margin:6px 0">' + esc(b.description) + '</p>' +
        (b.promo ? '<div class="badge badge-warn" style="margin-bottom:8px">🎁 ' + esc(b.promo) + '</div>' : "") +
        '<div class="btn-row"><a class="btn btn-primary btn-sm" href="tel:' + esc(cleanTel(b.phone)) + '">📞 ' + esc(t("callNow")) + '</a>' +
        '<a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/' + esc(cleanWa(b.whatsapp || b.phone)) + '">💬 ' + esc(t("whatsappNow")) + '</a></div></div>'
      ).join("") : '<div class="card"><p class="muted">' + esc(t("noBiz")) + '</p></div>');
  }

  function bindBizEvents() {
    document.getElementById("toggleNewBiz")?.addEventListener("click", () => { state.showNewBiz = !state.showNewBiz; render(); });
    document.getElementById("bizSearchInput")?.addEventListener("input", (e) => {
      state.bizSearch = e.target.value; render();
      const inp = document.getElementById("bizSearchInput");
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    document.querySelectorAll("[data-bfilter]").forEach((b) => b.addEventListener("click", () => { state.bizFilter = b.dataset.bfilter; render(); }));
    document.getElementById("newBizForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_create_business", {
          p_krt_id: state.activeMembership.krt_id, p_name: document.getElementById("bName").value.trim(),
          p_category: document.getElementById("bCat").value, p_description: document.getElementById("bDesc").value.trim(),
          p_phone: document.getElementById("bPhone").value.trim(), p_whatsapp: document.getElementById("bWa").value.trim() || null,
          p_promo: document.getElementById("bPromo").value.trim() || null, p_unit_location: document.getElementById("bUnit").value.trim() || null
        });
        showToast(t("savedOk"), "ok"); state.showNewBiz = false; await loadTabData("biz"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
  }

  function renderSos() {
    const krt = (state.bundle && state.bundle.krt) || state.activeMembership;
    const contacts = (state.bundle && state.bundle.sos_contacts) || [];
    const policeName = krt.emergency_police_name || "Balai Polis Tempatan";
    const policePhone = krt.emergency_police_phone || "03-21159999";
    return '<h2 class="page-title">🚨 ' + esc(t("sosTitle")) + '</h2><p class="muted" style="margin-top:0">' + esc(t("sosWarn")) + '</p>' +
      '<a class="sos-big-btn" href="tel:999"><span>🚑 ' + esc(t("sos999")) + '</span><span class="sos-num">999</span></a>' +
      '<a class="sos-big-btn fire" href="tel:994"><span>🚒 ' + esc(t("sos994")) + '</span><span class="sos-num">994</span></a>' +
      '<a class="sos-big-btn police" href="tel:' + esc(cleanTel(policePhone)) + '"><span>👮 ' + esc(policeName) + '</span><span class="sos-num">' + esc(policePhone) + '</span></a>' +
      '<div class="card" style="margin-top:16px"><h3 class="card-title">' + esc(t("sosCommittee")) + '</h3>' +
      (contacts.length ? contacts.map((c) =>
        '<div class="row" style="padding:10px 0;border-bottom:1px solid var(--border)"><div><div style="font-weight:800">' + esc(c.full_name) + '</div><div class="muted small">' + esc(t("role_" + c.role)) + (c.biro ? " • " + esc(c.biro) : "") + '</div></div>' +
        '<div style="display:flex;gap:6px"><a class="btn btn-primary btn-sm" href="tel:' + esc(cleanTel(c.phone)) + '">📞</a><a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/' + esc(cleanWa(c.phone)) + '">💬</a></div></div>'
      ).join("") : '<p class="muted">' + esc(t("noCommitteeSos")) + '</p>') + '</div>';
  }

  function renderAjk() {
    const dash = (state.bundle && state.bundle.dashboard) || {};
    const krt = (state.bundle && state.bundle.krt) || state.activeMembership;
    return '<h2 class="page-title">🛡️ ' + esc(t("ajkTitle")) + '</h2>' +
      '<div class="stats-grid">' +
      '<div class="stat-card"><div class="stat-val">' + (dash.complaints_total || 0) + '</div><div class="stat-lbl">' + esc(t("statTotalComp")) + '</div></div>' +
      '<div class="stat-card"><div class="stat-val" style="color:var(--warn)">' + (dash.complaints_pending || 0) + '</div><div class="stat-lbl">' + esc(t("statPendingComp")) + '</div></div>' +
      '<div class="stat-card"><div class="stat-val" style="color:var(--ok)">' + (dash.complaints_resolved || 0) + '</div><div class="stat-lbl">' + esc(t("statResolvedComp")) + '</div></div>' +
      '<div class="stat-card"><div class="stat-val">' + ((dash.pending_residents || 0) + (dash.pending_businesses || 0)) + '</div><div class="stat-lbl">' + esc(t("statPendingRes")) + ' / ' + esc(t("navBiz")) + '</div></div>' +
      '</div><div class="seg-tabs">' +
      [["cases", t("ajkTabCases")], ["members", t("ajkTabMembers")], ["biz", t("ajkTabBiz")], ["report", t("ajkTabReport")], ["settings", t("ajkTabSettings")]].map(([id, lbl]) =>
        '<button type="button" class="seg-tab ' + (state.ajkSub === id ? "active" : "") + '" data-ajksub="' + id + '">' + esc(lbl) + '</button>'
      ).join("") + '</div>' +
      (state.ajkSub === "cases" ? renderAjkCases() : "") +
      (state.ajkSub === "members" ? renderAjkMembers() : "") +
      (state.ajkSub === "biz" ? renderAjkBiz() : "") +
      (state.ajkSub === "report" ? renderAjkReport() : "") +
      (state.ajkSub === "settings" ? (
        '<div class="card"><h3 class="card-title">' + esc(t("settingsPoliceTitle")) + '</h3><form id="policeForm">' +
        '<div class="field"><label for="polName">' + esc(t("policeName")) + '</label><input id="polName" type="text" required value="' + esc(krt.emergency_police_name || "") + '" /></div>' +
        '<div class="field"><label for="polPhone">' + esc(t("policePhone")) + '</label><input id="polPhone" type="tel" required value="' + esc(krt.emergency_police_phone || "") + '" /></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + esc(t("btnSave")) + '</button></form></div>'
      ) : "");
  }

  function renderAjkCases() {
    const list = state.allComplaints.filter((c) => state.caseFilter === "all" || c.status === state.caseFilter);
    return '<div class="chips">' + ["all", ...STATUS_ORDER].map((s) =>
      '<button type="button" class="chip ' + (state.caseFilter === s ? "active" : "") + '" data-cfilter="' + s + '">' + esc(s === "all" ? t("kindAll") : t("st_" + s)) + '</button>'
    ).join("") + '</div>' + (list.length ? list.map((c) => renderComplaintCard(c, true)).join("") : '<div class="card"><p class="muted">Tiada kes.</p></div>');
  }

  function renderAjkMembers() {
    if (!state.members.length) return '<div class="card"><p class="muted">Tiada ahli.</p></div>';
    return state.members.map((m) =>
      '<div class="card"><div class="row"><strong>' + esc(m.full_name) + '</strong><span class="badge ' + (m.status === "approved" ? "badge-ok" : m.status === "pending" ? "badge-warn" : "badge-danger") + '">' + esc(m.status.toUpperCase()) + '</span></div>' +
      '<div class="muted small">' + esc(m.unit_address) + ' • ' + esc(m.phone) + '</div>' +
      '<div class="field" style="margin-top:10px;margin-bottom:8px"><select id="m-role-' + esc(m.id) + '" ' + (m.role === "platform_admin" ? "disabled" : "") + '>' +
      (m.role === "platform_admin" ? ["platform_admin"] : ROLES).map((r) => '<option value="' + r + '" ' + (m.role === r ? "selected" : "") + '>' + esc(t("role_" + r)) + '</option>').join("") +
      '</select></div><div class="btn-row">' +
      (m.status !== "approved" ? '<button type="button" class="btn btn-ok btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">✅ ' + esc(t("btnApprove")) + '</button>' : '<button type="button" class="btn btn-primary btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">💾 ' + esc(t("btnSave")) + '</button>') +
      (m.status !== "rejected" && m.role !== "platform_admin" ? '<button type="button" class="btn btn-danger btn-sm" data-m-act="rejected" data-mid="' + esc(m.id) + '">⛔ ' + esc(t("btnReject")) + '</button>' : "") +
      '</div></div>'
    ).join("");
  }

  function renderAjkBiz() {
    if (!state.businesses.length) return '<div class="card"><p class="muted">' + esc(t("noBiz")) + '</p></div>';
    return state.businesses.map((b) =>
      '<div class="card"><div class="row"><strong>' + esc(b.name) + '</strong><span class="badge ' + (b.status === "approved" ? "badge-ok" : b.status === "pending" ? "badge-warn" : "badge-danger") + '">' + esc(b.status.toUpperCase()) + '</span></div>' +
      '<div class="muted small">' + esc(t("bizCat_" + b.category)) + ' • ' + esc(b.phone) + (b.owner_name ? " • " + esc(b.owner_name) : "") + '</div><p style="margin:6px 0">' + esc(b.description) + '</p><div class="btn-row">' +
      (b.status !== "approved" ? '<button type="button" class="btn btn-ok btn-sm" data-b-act="approved" data-bid="' + esc(b.id) + '">✅ ' + esc(t("btnApprove")) + '</button>' : "") +
      (b.status !== "rejected" ? '<button type="button" class="btn btn-danger btn-sm" data-b-act="rejected" data-bid="' + esc(b.id) + '">⛔ ' + esc(t("btnReject")) + '</button>' : "") +
      '</div></div>'
    ).join("");
  }

  function renderAjkReport() {
    const r = state.report;
    return '<div class="card"><h3 class="card-title">' + esc(t("reportTitle")) + '</h3><div class="row" style="margin-bottom:12px">' +
      '<select id="repMonth" style="flex:1;min-height:44px;border-radius:10px;border:1.5px solid #CBD5E1;padding:8px">' +
      Array.from({ length: 12 }, (_, i) => '<option value="' + (i + 1) + '" ' + (state.reportMonth === i + 1 ? "selected" : "") + '>Bulan ' + (i + 1) + '</option>').join("") +
      '</select><input id="repYear" type="number" value="' + state.reportYear + '" style="width:100px;min-height:44px;border-radius:10px;border:1.5px solid #CBD5E1;padding:8px" />' +
      '<button type="button" class="btn btn-primary btn-sm" id="loadReportBtn">OK</button></div>' +
      (r ? (
        '<div class="stats-grid">' +
        '<div class="stat-card"><div class="stat-val">' + r.total + '</div><div class="stat-lbl">' + esc(t("statTotalComp")) + '</div></div>' +
        '<div class="stat-card"><div class="stat-val" style="color:var(--ok)">' + r.resolved + '</div><div class="stat-lbl">' + esc(t("statResolvedComp")) + '</div></div>' +
        '<div class="stat-card"><div class="stat-val" style="color:var(--warn)">' + r.pending + '</div><div class="stat-lbl">' + esc(t("statPendingComp")) + '</div></div>' +
        '<div class="stat-card"><div class="stat-val">' + (r.avg_rating != null ? r.avg_rating + "/5" : "—") + '</div><div class="stat-lbl">' + esc(t("avgRating")) + '</div></div></div>' +
        '<div class="small" style="margin-bottom:10px"><strong>' + esc(t("byCategory")) + ':</strong> ' +
        (Object.entries(r.by_category || {}).map(([k, v]) => '<span class="badge badge-neutral" style="margin:2px">' + esc(t("cat_" + k)) + ': ' + v + '</span>').join(" ") || "—") + '</div>' +
        '<button type="button" class="btn btn-outline btn-full" id="exportCsvBtn">📥 ' + esc(t("btnExportCsv")) + '</button>'
      ) : "") + '</div>';
  }

  function bindAjkEvents() {
    document.querySelectorAll("[data-ajksub]").forEach((b) => b.addEventListener("click", async () => { state.ajkSub = b.dataset.ajksub; await loadTabData("ajk"); render(); }));
    document.querySelectorAll("[data-cfilter]").forEach((b) => b.addEventListener("click", () => { state.caseFilter = b.dataset.cfilter; render(); }));
    document.querySelectorAll("[data-ajk-save-comp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.ajkSaveComp; btn.disabled = true;
        try {
          await rpc("rt_update_complaint_status", {
            p_complaint_id: cid, p_status: document.getElementById("ajk-st-" + cid).value,
            p_assigned_to_name: document.getElementById("ajk-as-" + cid).value.trim() || null,
            p_note: document.getElementById("ajk-nt-" + cid).value.trim() || null
          });
          showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
      });
    });
    document.querySelectorAll("[data-m-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mid = btn.dataset.mid;
        try {
          await rpc("rt_review_member", { p_member_id: mid, p_status: btn.dataset.mAct, p_role: document.getElementById("m-role-" + mid)?.value || null });
          showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      });
    });
    document.querySelectorAll("[data-b-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try { await rpc("rt_review_business", { p_business_id: btn.dataset.bid, p_status: btn.dataset.bAct }); showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render(); }
        catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      });
    });
    document.getElementById("loadReportBtn")?.addEventListener("click", async () => {
      state.reportMonth = Number(document.getElementById("repMonth").value);
      state.reportYear = Number(document.getElementById("repYear").value);
      await loadTabData("ajk"); render();
    });
    document.getElementById("exportCsvBtn")?.addEventListener("click", () => {
      const r = state.report; if (!r) return;
      const headers = ["Ref No", "Tarikh", "Kategori", "Tajuk", "Status", "Pelapor", "Unit", "Ditugaskan", "Penilaian"];
      const csvCell = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
      const lines = [headers.map(csvCell).join(",")];
      for (const row of (r.rows || [])) {
        lines.push([row.ref_no, row.created_at, row.category, row.title, row.status, row.reporter_name, row.reporter_unit, row.assigned_to, row.rating ?? ""].map(csvCell).join(","));
      }
      const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url;
      a.download = "laporan-krt-" + r.year + "-" + String(r.month).padStart(2, "0") + ".csv";
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    document.getElementById("policeForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_update_krt_emergency", {
          p_krt_id: state.activeMembership.krt_id,
          p_police_name: document.getElementById("polName").value.trim(),
          p_police_phone: document.getElementById("polPhone").value.trim()
        });
        showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    bindPhotoButtons();
  }

  async function bootSession() {
    const { data } = await sb.auth.getSession();
    state.session = data.session || null;
    if (!state.krts.length) { try { state.krts = await rpc("rt_list_krts"); } catch (e) { state.krts = []; } }
    if (state.session) {
      const pendingRaw = localStorage.getItem("rt_pending_reg");
      if (pendingRaw) {
        try {
          const p = JSON.parse(pendingRaw);
          await rpc("rt_register_member", { p_krt_id: p.krtId, p_full_name: p.fullName, p_unit_address: p.unitAddress, p_phone: p.phone, p_pdpa_consent: p.pdpa });
          localStorage.removeItem("rt_pending_reg");
        } catch (e) {}
      }
      try {
        const me = await rpc("rt_get_me");
        state.memberships = me.memberships || [];
        state.activeMembership = state.memberships.find((m) => m.status === "approved") || state.memberships[0] || null;
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      if (state.activeMembership && state.activeMembership.status === "approved") {
        const hash = (location.hash || "").replace("#", "");
        if (["aduan", "complaints"].includes(hash)) state.tab = "complaints";
        else if (["notis", "notices"].includes(hash)) state.tab = "notices";
        else if (hash === "sos") state.tab = "sos";
        else if (hash === "bisnes") state.tab = "biz";
        await loadTabData(state.tab);
      }
    } else { state.memberships = []; state.activeMembership = null; state.bundle = null; }
    render();
  }

  document.getElementById("langToggle").addEventListener("click", () => {
    state.lang = state.lang === "ms" ? "en" : "ms";
    localStorage.setItem("rt_lang", state.lang);
    render();
  });

  document.getElementById("signoutBtn").addEventListener("click", async () => {
    await sb.auth.signOut();
    state.session = null; state.activeMembership = null; state.bundle = null; state.tab = "home";
    render();
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => { navigator.serviceWorker.register("./sw.js").catch(() => {}); });
  }

  bootSession();
})();