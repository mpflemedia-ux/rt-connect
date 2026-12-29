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
    ratingDraft: {},
    homeComplaints: [],
    loading: false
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

  /* ---------- Inline SVG icon set (Lucide-style) ---------- */
  const ICONS = {
    home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
    clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    store: '<path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/><path d="M2 7h20"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    siren: '<path d="M7 18v-6a5 5 0 1 1 10 0v6"/><path d="M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z"/><path d="M21 12h1"/><path d="M18.5 4.5 18 5"/><path d="M2 12h1"/><path d="M12 2v1"/><path d="m4.929 4.929.707.707"/><path d="M12 12v6"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
    pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    checkCircle: '<path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/>',
    chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    locate: '<line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/><circle cx="12" cy="12" r="7"/>',
    save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    building: '<rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M16 6h.01"/><path d="M12 6h.01"/><path d="M12 10h.01"/><path d="M12 14h.01"/><path d="M16 10h.01"/><path d="M16 14h.01"/><path d="M8 10h.01"/><path d="M8 14h.01"/>'
  };

  function icon(name, cls) {
    return '<svg class="ic ' + (cls || "") + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + (ICONS[name] || "") + '</svg>';
  }

  function initials(name) {
    const clean = String(name || "").replace(/\[DEMO\]\s*/i, "").trim();
    const parts = clean.split(/\s+/).filter((p) => !/^(hj\.|haji|hajah|bin|binti|a\/l|a\/p)$/i.test(p));
    return esc(((parts[0] || "?")[0] + (parts[1] ? parts[1][0] : "")).toUpperCase());
  }

  function emptyState(iconName, text) {
    return '<div class="card empty"><div class="em-ico">' + icon(iconName) + '</div><p>' + esc(text) + '</p></div>';
  }

  function pageHead(eyebrow, title, actionHtml, sub) {
    return '<div class="page-head"><div class="row"><div><div class="eyebrow">' + esc(eyebrow) + '</div><h2 class="page-title">' + title + '</h2>' +
      (sub ? '<p class="page-sub">' + esc(sub) + '</p>' : "") + '</div>' + (actionHtml || "") + '</div></div>';
  }

  function skeletonHtml() {
    return '<div class="skeleton sk-title"></div><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div>';
  }

  function statusBadge(st) {
    const map = { diterima: "badge-neutral", dalam_semakan: "badge-warn", ditugaskan: "badge-info", dalam_tindakan: "badge-primary", selesai: "badge-ok" };
    return '<span class="badge ' + (map[st] || "badge-neutral") + '">' + esc(t("st_" + st)) + '</span>';
  }

  function memberStatusBadge(st) {
    const map = { approved: ["badge-ok", "approvedShort"], pending: ["badge-warn", "pendingShort"], rejected: ["badge-danger", "rejectedShort"], suspended: ["badge-danger", "suspendedShort"] };
    const mm = map[st] || ["badge-neutral", st];
    return '<span class="badge ' + mm[0] + '">' + esc(map[st] ? t(mm[1]) : st) + '</span>';
  }

  function pipelineHtml(st) {
    const idx = STATUS_ORDER.indexOf(st);
    return '<div class="pipeline" aria-label="' + esc(t("st_" + st)) + '">' +
      STATUS_ORDER.map((s, i) => '<div class="pipe-step ' + (i <= idx ? "done" : "") + (s === "selesai" && idx === 4 ? " final" : "") + '" title="' + esc(t("st_" + s)) + '"></div>').join("") +
      '</div><div class="pipe-labels"><span>' + esc(t("st_diterima")) + '</span><span>' + esc(t("st_" + st)) + '</span><span>' + esc(t("st_selesai")) + '</span></div>';
  }

  function updateHeader() {
    const m = state.activeMembership;
    document.getElementById("brandTitle").textContent = m && m.krt_name ? m.krt_name : CFG.appName;
    document.getElementById("brandSub").textContent = m && m.krt_area ? m.krt_area : t("appTagline");
    const langBtn = document.getElementById("langToggle");
    langBtn.innerHTML = icon("globe", "ic-sm") + "<span>" + (state.lang === "ms" ? "EN" : "BM") + "</span>";
    const signoutBtn = document.getElementById("signoutBtn");
    signoutBtn.textContent = t("btnSignout");
    signoutBtn.classList.add("hidden");
    const shell = document.querySelector(".app-shell");
    const showNav = !!(state.session && state.activeMembership && state.activeMembership.status === "approved");
    shell.classList.toggle("no-nav", !showNav);
  }

  function renderNav() {
    const nav = document.getElementById("bottomNav");
    if (!state.session || !state.activeMembership || state.activeMembership.status !== "approved") {
      nav.classList.add("hidden");
      return;
    }
    nav.classList.remove("hidden");
    const items = [
      { id: "home", ico: "home", lbl: t("navHome") },
      { id: "complaints", ico: "clipboard", lbl: t("navComplaints") },
      { id: "notices", ico: "megaphone", lbl: t("navNotices") },
      { id: "biz", ico: "store", lbl: t("navBiz") },
      { id: "profile", ico: "user", lbl: t("navProfile") }
    ];
    if (isCommittee()) items.push({ id: "ajk", ico: "shield", lbl: t("navAjk") });
    nav.innerHTML = items.map((it) =>
      '<button type="button" class="nav-item ' + (state.tab === it.id ? "active" : "") + '" data-nav="' + it.id + '"' + (state.tab === it.id ? ' aria-current="page"' : "") + '>' +
      '<span class="nav-ico">' + icon(it.ico) + '</span><span>' + esc(it.lbl) + '</span></button>'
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
    document.getElementById("appMain").innerHTML = skeletonHtml();
    window.scrollTo({ top: 0, behavior: "instant" });
    await loadTabData(tab);
    render();
  }

  async function loadTabData(tab) {
    const m = state.activeMembership;
    if (!m || m.status !== "approved") return;
    const krtId = m.krt_id;
    try {
      if (tab === "home" || tab === "sos") {
        state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
        if (tab === "home") {
          try { state.homeComplaints = await rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "mine" }); } catch (e) { state.homeComplaints = []; }
        }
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
      document.getElementById("pendingSignout")?.addEventListener("click", () => document.getElementById("signoutBtn").click());
      return;
    }
    if (state.tab === "home") { main.innerHTML = renderHome(); bindHomeEvents(); }
    else if (state.tab === "complaints") { main.innerHTML = renderComplaints(); bindComplaintEvents(); }
    else if (state.tab === "notices") { main.innerHTML = renderNotices(); bindNoticeEvents(); }
    else if (state.tab === "biz") { main.innerHTML = renderBiz(); bindBizEvents(); }
    else if (state.tab === "sos") { main.innerHTML = renderSos(); bindSosEvents(); }
    else if (state.tab === "profile") { main.innerHTML = renderProfile(); bindProfileEvents(); }
    else if (state.tab === "ajk" && isCommittee()) { main.innerHTML = renderAjk(); bindAjkEvents(); }
    else { main.innerHTML = renderHome(); bindHomeEvents(); }
  }

  function renderAuth() {
    const krtOptions = state.krts.map((k) =>
      '<option value="' + esc(k.id) + '">' + esc(k.name) + (k.area ? " — " + esc(k.area) : "") + '</option>'
    ).join("");
    const isLogin = state.authMode === "login";
    return '<div class="auth-wrap">' +
      '<div class="auth-hero"><span class="logo-mark" aria-hidden="true"><span>RT</span></span>' +
      '<h1>' + esc(t("authHeroTitle")) + '</h1><p>' + esc(t("authHeroSub")) + '</p></div>' +
      '<div class="card auth-card">' +
      '<div class="seg-tabs">' +
      '<button type="button" class="seg-tab ' + (isLogin ? "active" : "") + '" data-authmode="login">' + esc(t("tabLogin")) + '</button>' +
      '<button type="button" class="seg-tab ' + (!isLogin ? "active" : "") + '" data-authmode="signup">' + esc(t("tabSignup")) + '</button>' +
      '</div>' +
      (isLogin ? (
        '<h2 class="card-title">' + esc(t("loginTitle")) + '</h2>' +
        '<form id="loginForm">' +
        '<div class="field"><label for="lEmail">' + esc(t("email")) + '</label><input id="lEmail" type="email" required autocomplete="email" /></div>' +
        '<div class="field"><label for="lPass">' + esc(t("password")) + '</label><input id="lPass" type="password" required autocomplete="current-password" /></div>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnLogin")) + '</button></form>'
      ) : (
        '<h2 class="card-title">' + esc(t("signupTitle")) + '</h2>' +
        '<form id="signupForm">' +
        '<div class="field"><label for="sKrt">' + esc(t("chooseKrt")) + '</label><select id="sKrt" required>' + krtOptions + '</select></div>' +
        '<div class="field"><label for="sName">' + esc(t("fullName")) + '</label><input id="sName" type="text" required autocomplete="name" /></div>' +
        '<div class="field"><label for="sUnit">' + esc(t("unitAddress")) + '</label><input id="sUnit" type="text" required placeholder="No. 12, Jalan Harmoni 2" /></div>' +
        '<div class="field"><label for="sPhone">' + esc(t("phone")) + '</label><input id="sPhone" type="tel" required placeholder="012-3456789" /></div>' +
        '<div class="field"><label for="sEmail">' + esc(t("email")) + '</label><input id="sEmail" type="email" required autocomplete="email" /></div>' +
        '<div class="field"><label for="sPass">' + esc(t("password")) + ' <span class="hint">(' + esc(t("passwordHint")) + ')</span></label><input id="sPass" type="password" required minlength="6" autocomplete="new-password" /></div>' +
        '<div class="checkbox-row"><input id="sPdpa" type="checkbox" required /><label for="sPdpa">' + esc(t("pdpaLabel")) + '</label></div>' +
        '<details class="pdpa"><summary>' + esc(t("pdpaTitle")) + '</summary><p class="muted small" style="margin-top:6px">' + esc(t("pdpaBody")) + '</p></details>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnSignup")) + '</button></form>'
      )) + '</div>' +
      '<div class="auth-points">' +
      '<div class="auth-point">' + icon("clipboard") + esc(t("authPoint1")) + '</div>' +
      '<div class="auth-point">' + icon("megaphone") + esc(t("authPoint2")) + '</div>' +
      '<div class="auth-point">' + icon("siren") + esc(t("authPoint3")) + '</div>' +
      '</div></div>';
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
    return '<div class="card"><div class="eyebrow">RT Connect</div><h2 class="card-title" style="margin-top:4px">' + esc(t("needProfile")) + '</h2><form id="profileForm">' +
      '<div class="field"><label for="pKrt">' + esc(t("chooseKrt")) + '</label><select id="pKrt" required>' + krtOptions + '</select></div>' +
      '<div class="field"><label for="pName">' + esc(t("fullName")) + '</label><input id="pName" type="text" required /></div>' +
      '<div class="field"><label for="pUnit">' + esc(t("unitAddress")) + '</label><input id="pUnit" type="text" required /></div>' +
      '<div class="field"><label for="pPhone">' + esc(t("phone")) + '</label><input id="pPhone" type="tel" required /></div>' +
      '<div class="checkbox-row"><input id="pPdpa" type="checkbox" required /><label for="pPdpa">' + esc(t("pdpaLabel")) + '</label></div>' +
      '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnSignup")) + '</button></form></div>';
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
    return '<div class="card status-center">' +
      '<div class="em-ico ' + (isRej ? "red" : "") + '">' + icon(isRej ? "ban" : "clock") + '</div>' +
      '<h2 class="card-title">' + esc(isRej ? t("rejectedTitle") : t("pendingTitle")) + '</h2>' +
      '<p class="muted">' + esc(isRej ? t("rejectedDesc") : t("pendingDesc")) + '</p>' +
      '<div class="pending-info small"><strong>' + esc(m.full_name) + '</strong><br/>' + esc(m.unit_address) + ' • ' + esc(m.phone) + '<br/>' + esc(m.krt_name) + '</div>' +
      '<button id="refreshStatusBtn" type="button" class="btn btn-primary btn-full" style="margin-top:16px">' + icon("refresh", "ic-sm") + esc(t("btnRefresh")) + '</button>' +
      '<button id="pendingSignout" type="button" class="btn btn-outline btn-full" style="margin-top:8px">' + icon("logout", "ic-sm") + esc(t("btnSignout")) + '</button></div>';
  }

  function renderHome() {
    const m = state.activeMembership;
    const b = state.bundle;
    const notices = (b && b.recent_notices) || [];
    const dash = b && b.dashboard;
    const mine = (state.homeComplaints || []).slice(0, 3);
    return '<div class="greet">' +
      '<div class="eyebrow">' + esc(t("welcomeHi")).replace(/,$/, "") + '</div>' +
      '<div class="greet-name">' + esc(m.full_name) + '</div>' +
      '<div class="greet-meta"><span class="pill">' + icon("pin", "ic-sm") + esc(m.unit_address) + '</span>' +
      '<span class="pill">' + icon("shield", "ic-sm") + esc(t("role_" + m.role)) + '</span>' +
      (m.krt_is_demo ? '<span class="pill demo">' + esc(t("demoBadge")) + '</span>' : "") + '</div>' +
      (b ? '<div class="greet-foot"><div class="greet-stat"><b>' + (b.my_open_complaints || 0) + '</b><span>' + esc(t("openComplaintsCount")) + '</span></div>' +
        '<div class="greet-stat"><b>' + notices.length + '</b><span>' + esc(t("latestNotices")) + '</span></div></div>' : "") +
      '</div>' +

      '<button type="button" class="sos-card" id="homeSosBanner">' +
      '<span class="sos-ico">' + icon("siren") + '</span>' +
      '<span class="sos-txt"><strong>' + esc(t("quickSosTitle")) + '</strong><span>' + esc(t("quickSosDesc")) + '</span></span>' +
      '<span class="chev">' + icon("chevronRight") + '</span></button>' +

      '<div class="section-head"><span class="eyebrow">' + esc(t("quickActions")) + '</span></div>' +
      '<div class="quick-grid">' +
      '<button type="button" class="quick-tile" data-go="complaints"><span class="qi green">' + icon("plus") + '</span><span>' + esc(t("quickNewComplaint")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="notices"><span class="qi">' + icon("megaphone") + '</span><span>' + esc(t("quickNotices")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="biz"><span class="qi">' + icon("store") + '</span><span>' + esc(t("quickBiz")) + '</span></button>' +
      (isCommittee()
        ? '<button type="button" class="quick-tile" data-go="ajk"><span class="qi">' + icon("shield") + '</span><span>' + esc(t("quickAjk")) + '</span></button>'
        : '<button type="button" class="quick-tile" data-go="profile"><span class="qi">' + icon("user") + '</span><span>' + esc(t("navProfile")) + '</span></button>') +
      '</div>' +

      (dash ? '<div class="mini-stats">' +
        '<button type="button" class="mini-stat" data-go="ajk"><span class="ms-ico">' + icon("clipboard") + '</span><span><b>' + dash.complaints_pending + '</b><span>' + esc(t("statPendingComp")) + '</span></span></button>' +
        '<button type="button" class="mini-stat" data-go="ajk"><span class="ms-ico">' + icon("users") + '</span><span><b>' + dash.pending_residents + '</b><span>' + esc(t("statPendingRes")) + '</span></span></button>' +
        '</div>' : "") +

      '<div class="section-head"><span class="eyebrow">' + esc(t("latestNotices")) + '</span><button type="button" class="link-btn" data-go="notices">' + esc(t("seeAll")) + icon("chevronRight", "ic-sm") + '</button></div>' +
      (notices.length ? '<div class="card flush">' + notices.slice(0, 3).map((n) =>
        '<button type="button" class="notice-preview" data-go="notices"><span class="np-ico ' + esc(n.kind) + '">' + icon(n.kind === "amaran" ? "alert" : n.kind === "aktiviti" ? "calendar" : "megaphone") + '</span>' +
        '<span class="np-body"><span class="np-title" style="display:block">' + esc(n.title) + '</span><span class="np-meta" style="display:block">' + esc(t("kind_" + n.kind)) + ' • ' + esc(fmtDate(n.event_date || n.created_at)) + '</span></span>' +
        '<span class="chev" style="color:var(--muted)">' + icon("chevronRight", "ic-sm") + '</span></button>'
      ).join("") + '</div>' : emptyState("megaphone", t("noNotices"))) +

      '<div class="section-head"><span class="eyebrow">' + esc(t("myRecentComplaints")) + '</span><button type="button" class="link-btn" data-go="complaints">' + esc(t("seeAll")) + icon("chevronRight", "ic-sm") + '</button></div>' +
      (mine.length ? '<div class="card flush">' + mine.map((c) =>
        '<button type="button" class="cmp-row" data-go="complaints"><span class="cr-main"><span class="cr-title" style="display:block">' + esc(c.title) + '</span><span class="cr-meta" style="display:block">' + esc(c.ref_no) + ' • ' + esc(fmtDate(c.created_at)) + '</span></span>' + statusBadge(c.status) + '</button>'
      ).join("") + '</div>' : emptyState("clipboard", t("noComplaints")));
  }

  function bindHomeEvents() {
    document.getElementById("homeSosBanner")?.addEventListener("click", () => switchTab("sos"));
    document.querySelectorAll("[data-go]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.go)));
  }

  function renderComplaints() {
    const catOpts = CATEGORIES.map((c) => '<option value="' + c + '">' + esc(t("cat_" + c)) + '</option>').join("");
    return pageHead(t("navComplaints"), esc(t("complaintsTitle")),
      '<button type="button" class="btn ' + (state.showNewComplaint ? "btn-outline" : "btn-cta") + ' btn-sm" id="toggleNewComp">' + icon(state.showNewComplaint ? "x" : "plus", "ic-sm") + esc(state.showNewComplaint ? t("btnCancel") : t("btnNewComplaint").replace(/^\+\s*/, "")) + '</button>') +
      (state.showNewComplaint ? (
        '<div class="card"><form id="newCompForm">' +
        '<div class="field"><label for="cCat">' + esc(t("catLabel")) + '</label><select id="cCat">' + catOpts + '</select></div>' +
        '<div class="field"><label for="cTitle">' + esc(t("complaintTitle")) + '</label><input id="cTitle" type="text" required minlength="3" /></div>' +
        '<div class="field"><label for="cDesc">' + esc(t("complaintDesc")) + '</label><textarea id="cDesc" required minlength="5"></textarea></div>' +
        '<div class="field"><label for="cPhoto">' + esc(t("photoLabel")) + '</label><input id="cPhoto" type="file" accept="image/jpeg,image/png,image/webp" /></div>' +
        '<div class="field"><label>' + esc(t("locationLabel")) + '</label><button type="button" class="btn btn-outline btn-sm" id="getGpsBtn">' + icon("locate", "ic-sm") + esc(t("btnGetGps")) + '</button><div id="gpsStatus" class="muted small" style="margin-top:6px">' + (state.gps ? esc(t("gpsCaptured")) + " " + state.gps.lat.toFixed(5) + ", " + state.gps.lng.toFixed(5) : "") + '</div></div>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnSubmitComplaint")) + '</button></form></div>'
      ) : "") +
      (state.complaints.length === 0 ? emptyState("clipboard", t("noComplaints")) : state.complaints.map((c) => renderComplaintCard(c, false)).join(""));
  }

  function renderComplaintCard(c, isAjkView) {
    const hist = Array.isArray(c.history) ? c.history : [];
    const draftStars = state.ratingDraft[c.id] || 5;
    let html = '<div class="card case-card" data-comp-id="' + esc(c.id) + '">' +
      '<div class="case-top"><span class="ref">' + esc(c.ref_no) + '</span>' + statusBadge(c.status) + '</div>' +
      '<div class="case-title">' + esc(c.title) + '</div>' +
      '<div class="case-meta"><span class="badge badge-neutral badge-nodot">' + esc(t("cat_" + c.category)) + '</span><span class="mi">' + icon("clock", "ic-sm") + esc(fmtDate(c.created_at)) + '</span>' +
      (isAjkView && c.reporter_name ? '<span class="mi">' + icon("user", "ic-sm") + esc(c.reporter_name) + ' (' + esc(c.reporter_unit || "") + ')</span><a class="mi" href="tel:' + esc(cleanTel(c.reporter_phone)) + '">' + icon("phone", "ic-sm") + esc(c.reporter_phone || "") + '</a>' : "") +
      (c.assigned_to_name ? '<span class="mi">' + icon("wrench", "ic-sm") + esc(c.assigned_to_name) + '</span>' : "") + '</div>' +
      '<p class="case-desc">' + esc(c.description) + '</p>' + pipelineHtml(c.status) +
      '<div class="btn-row">' +
      (c.photo_path ? '<button type="button" class="btn btn-ghost btn-sm" data-view-photo="' + esc(c.photo_path) + '">' + icon("image", "ic-sm") + esc(t("viewPhoto")) + '</button>' : "") +
      (c.lat != null && c.lng != null ? '<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + encodeURIComponent(c.lat + "," + c.lng) + '">' + icon("pin", "ic-sm") + esc(t("viewMap")) + '</a>' : "") +
      '</div><div class="photo-slot" id="photo-' + esc(c.id) + '"></div>';
    if (hist.length) {
      html += '<details class="hist" style="margin-top:10px"><summary>' + icon("history", "ic-sm") + esc(t("statusHistory")) + ' (' + hist.length + ')</summary><div style="margin-top:6px">' +
        hist.map((h) => '<div class="history-item"><strong>' + esc(t("st_" + h.to_status)) + '</strong> <span class="muted small">• ' + esc(fmtDate(h.created_at)) + '</span>' + (h.changed_by_name ? '<div class="muted small">' + esc(h.changed_by_name) + '</div>' : "") + (h.note ? '<div>' + esc(h.note) + '</div>' : "") + '</div>').join("") +
        '</div></details>';
    }
    if (!isAjkView && c.status === "selesai" && !c.resident_confirmed) {
      html += '<div class="divider"></div><div style="font-weight:700;font-size:0.95rem">' + esc(t("ratePrompt")) + '</div><div class="stars">' +
        [1, 2, 3, 4, 5].map((n) => '<button type="button" class="star-btn ' + (n <= draftStars ? "active" : "") + '" data-star="' + n + '" data-cid="' + esc(c.id) + '" aria-label="' + n + '">' + icon("star") + '</button>').join("") +
        '</div><div class="field" style="margin-bottom:8px"><input type="text" id="fb-' + esc(c.id) + '" placeholder="' + esc(t("feedbackPlaceholder")) + '" /></div>' +
        '<button type="button" class="btn btn-ok btn-sm btn-full" data-submit-rate="' + esc(c.id) + '">' + icon("check", "ic-sm") + esc(t("btnSubmitRating")) + '</button>';
    }
    if (c.resident_confirmed) {
      html += '<div class="divider"></div><div class="rated">' + icon("checkCircle", "ic-sm") + '<span>' + esc(t("ratedLabel")) + ':</span>' +
        Array.from({ length: c.resident_rating || 0 }, () => icon("star")).join("") + '<span>(' + c.resident_rating + '/5)</span>' + (c.resident_feedback ? '<span class="muted small">— ' + esc(c.resident_feedback) + '</span>' : "") + '</div>';
    }
    if (isAjkView) {
      html += '<div class="ajk-panel"><div class="field"><label class="small" for="ajk-st-' + esc(c.id) + '">' + esc(t("updateStatus")) + '</label><select id="ajk-st-' + esc(c.id) + '">' +
        STATUS_ORDER.map((s) => '<option value="' + s + '" ' + (c.status === s ? "selected" : "") + '>' + esc(t("st_" + s)) + '</option>').join("") +
        '</select></div><div class="field"><label class="small" for="ajk-as-' + esc(c.id) + '">' + esc(t("assignedTo")) + '</label><input type="text" id="ajk-as-' + esc(c.id) + '" value="' + esc(c.assigned_to_name || "") + '" /></div>' +
        '<div class="field"><label class="small" for="ajk-nt-' + esc(c.id) + '">' + esc(t("statusNote")) + '</label><input type="text" id="ajk-nt-' + esc(c.id) + '" /></div>' +
        '<button type="button" class="btn btn-primary btn-sm btn-full" data-ajk-save-comp="' + esc(c.id) + '">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button></div>';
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
    let html = '<div class="card notice-card ' + esc(n.kind) + '"><div class="row"><div><span class="badge ' + badgeCls + '">' + esc(t("kind_" + n.kind)) + '</span>' + (n.pinned ? ' <span class="badge badge-pin">' + esc(state.lang === "ms" ? "Disemat" : "Pinned") + '</span>' : "") + '</div><span class="muted small">' + esc(fmtDate(n.created_at)) + '</span></div>' +
      '<div class="notice-title">' + esc(n.title) + '</div>' +
      '<p class="notice-body">' + esc(n.body) + '</p>' +
      (n.event_date ? '<div class="event-line">' + icon("calendar", "ic-sm") + esc(fmtDate(n.event_date)) + '</div>' : "") +
      (n.event_location ? '<div class="event-line">' + icon("pin", "ic-sm") + esc(n.event_location) + '</div>' : "");
    if (!compact && n.kind === "aktiviti") {
      html += '<div class="rsvp-box"><div class="row" style="margin-bottom:8px"><span class="small"><strong>' + (n.rsvp_count || 0) + '</strong> ' + esc(t("rsvpTotal")) + '</span>' +
        '<label class="small">' + esc(t("paxLabel")) + ': <input class="pax-input" type="number" min="1" max="20" value="' + myPax + '" id="pax-' + esc(n.id) + '" /></label></div>' +
        '<div class="btn-row" style="margin-top:0"><button type="button" class="btn btn-sm ' + (myStatus === "hadir" ? "btn-ok" : "btn-outline") + '" data-rsvp="' + esc(n.id) + '" data-rsvp-st="hadir">' + icon("check", "ic-sm") + esc(t("rsvpGoing")) + '</button>' +
        '<button type="button" class="btn btn-sm ' + (myStatus === "tidak_hadir" ? "btn-danger" : "btn-ghost") + '" data-rsvp="' + esc(n.id) + '" data-rsvp-st="tidak_hadir">' + esc(t("rsvpNotGoing")) + '</button></div></div>';
    }
    if (!compact) {
      html += '<div class="btn-row"><a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(waText) + '">' + icon("share", "ic-sm") + esc(t("shareWa")) + '</a>' +
        (isCommittee() ? '<button type="button" class="btn btn-danger btn-sm btn-icon" data-del-notice="' + esc(n.id) + '" aria-label="Padam">' + icon("trash", "ic-sm") + '</button>' : "") + '</div>';
    }
    return html + '</div>';
  }

  function renderNotices() {
    const filtered = state.notices.filter((n) => state.noticeFilter === "all" || n.kind === state.noticeFilter);
    return pageHead(t("navNotices"), esc(t("noticesTitle")),
      isCommittee() ? '<button type="button" class="btn ' + (state.showNewNotice ? "btn-outline" : "btn-cta") + ' btn-sm" id="toggleNewNotice">' + icon(state.showNewNotice ? "x" : "plus", "ic-sm") + esc(state.showNewNotice ? t("btnCancel") : t("btnNewNotice").replace(/^\+\s*/, "")) + '</button>' : "") +
      (state.showNewNotice && isCommittee() ? (
        '<div class="card"><form id="newNoticeForm">' +
        '<div class="field"><label for="nKind">' + esc(t("catLabel")) + '</label><select id="nKind"><option value="pengumuman">' + esc(t("kind_pengumuman")) + '</option><option value="amaran">' + esc(t("kind_amaran")) + '</option><option value="aktiviti">' + esc(t("kind_aktiviti")) + '</option></select></div>' +
        '<div class="field"><label for="nTitle">' + esc(t("complaintTitle")) + '</label><input id="nTitle" type="text" required /></div>' +
        '<div class="field"><label for="nBody">' + esc(t("complaintDesc")) + '</label><textarea id="nBody" required></textarea></div>' +
        '<div class="field"><label for="nDate">' + esc(t("eventDate")) + '</label><input id="nDate" type="datetime-local" /></div>' +
        '<div class="field"><label for="nLoc">' + esc(t("eventLocation")) + '</label><input id="nLoc" type="text" /></div>' +
        '<div class="checkbox-row"><input id="nPin" type="checkbox" /><label for="nPin">' + esc(t("pinNotice")) + '</label></div>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnPostNotice")) + '</button></form></div>'
      ) : "") +
      '<div class="chips">' + ["all", "pengumuman", "amaran", "aktiviti"].map((k) =>
        '<button type="button" class="chip ' + (state.noticeFilter === k ? "active" : "") + '" data-nfilter="' + k + '">' + esc(k === "all" ? t("kindAll") : t("kind_" + k)) + '</button>'
      ).join("") + '</div>' +
      (filtered.length ? filtered.map((n) => renderNoticeCard(n, false)).join("") : emptyState("megaphone", t("noNotices")));
  }

  function renderBiz() {
    const q = state.bizSearch.toLowerCase();
    const list = state.businesses.filter((b) => {
      if (state.bizFilter !== "all" && b.category !== state.bizFilter) return false;
      if (q && !(b.name + " " + b.description + " " + (b.promo || "")).toLowerCase().includes(q)) return false;
      return true;
    });
    const catOpts = BIZ_CATS.map((c) => '<option value="' + c + '">' + esc(t("bizCat_" + c)) + '</option>').join("");
    return pageHead(t("navBiz"), esc(t("bizTitle")),
      '<button type="button" class="btn ' + (state.showNewBiz ? "btn-outline" : "btn-cta") + ' btn-sm" id="toggleNewBiz">' + icon(state.showNewBiz ? "x" : "plus", "ic-sm") + esc(state.showNewBiz ? t("btnCancel") : t("btnNewBiz").replace(/^\+\s*/, "")) + '</button>') +
      (state.showNewBiz ? (
        '<div class="card"><form id="newBizForm">' +
        '<div class="field"><label for="bName">' + esc(t("bizName")) + '</label><input id="bName" type="text" required /></div>' +
        '<div class="field"><label for="bCat">' + esc(t("catLabel")) + '</label><select id="bCat">' + catOpts + '</select></div>' +
        '<div class="field"><label for="bDesc">' + esc(t("bizDesc")) + '</label><textarea id="bDesc" required></textarea></div>' +
        '<div class="field"><label for="bPhone">' + esc(t("phone")) + '</label><input id="bPhone" type="tel" required /></div>' +
        '<div class="field"><label for="bWa">' + esc(t("bizWa")) + '</label><input id="bWa" type="tel" /></div>' +
        '<div class="field"><label for="bPromo">' + esc(t("bizPromo")) + '</label><input id="bPromo" type="text" placeholder="Diskaun 10% untuk jiran KRT" /></div>' +
        '<div class="field"><label for="bUnit">' + esc(t("bizUnit")) + '</label><input id="bUnit" type="text" /></div>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnSubmitBiz")) + '</button></form></div>'
      ) : "") +
      '<div class="search-wrap">' + icon("search") + '<input id="bizSearchInput" type="text" value="' + esc(state.bizSearch) + '" placeholder="' + esc(t("searchBiz")) + '" aria-label="' + esc(t("searchBiz")) + '" /></div>' +
      '<div class="chips">' + ["all", ...BIZ_CATS].map((c) =>
        '<button type="button" class="chip ' + (state.bizFilter === c ? "active" : "") + '" data-bfilter="' + c + '">' + esc(t("bizCat_" + c)) + '</button>'
      ).join("") + '</div>' +
      (list.length ? list.map((b) =>
        '<div class="card"><div class="biz-head"><div class="biz-avatar">' + initials(b.name) + '</div><div style="flex:1;min-width:0"><div class="biz-name">' + esc(b.name) + '</div>' +
        '<div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap"><span class="badge badge-primary badge-nodot">' + esc(t("bizCat_" + b.category)) + '</span>' +
        (b.status !== "approved" ? '<span class="badge ' + (b.status === "pending" ? "badge-warn" : "badge-danger") + '">' + esc(t(b.status === "pending" ? "statusPending" : "statusRejected")) + '</span>' : "") +
        '</div></div></div>' +
        (b.unit_location ? '<div class="event-line" style="margin-top:10px">' + icon("pin", "ic-sm") + esc(b.unit_location) + '</div>' : "") +
        '<p style="margin:8px 0;color:#334155">' + esc(b.description) + '</p>' +
        (b.promo ? '<div class="promo">' + icon("gift", "ic-sm") + esc(b.promo) + '</div>' : "") +
        '<div class="btn-row"><a class="btn btn-outline btn-sm" href="tel:' + esc(cleanTel(b.phone)) + '">' + icon("phone", "ic-sm") + esc(t("callNow")) + '</a>' +
        '<a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/' + esc(cleanWa(b.whatsapp || b.phone)) + '">' + icon("message", "ic-sm") + esc(t("whatsappNow")) + '</a></div></div>'
      ).join("") : emptyState("store", t("noBiz")));
  }

  function renderSos() {
    const krt = (state.bundle && state.bundle.krt) || state.activeMembership;
    const contacts = (state.bundle && state.bundle.sos_contacts) || [];
    const policeName = krt.emergency_police_name || "Balai Polis Tempatan";
    const policePhone = krt.emergency_police_phone || "03-21159999";
    return '<button type="button" class="btn btn-ghost btn-sm" id="sosBack" style="margin-bottom:12px">' + icon("chevronLeft", "ic-sm") + esc(t("navHome")) + '</button>' +
      '<div class="sos-hero"><span class="sh-ico">' + icon("siren") + '</span><div><h2>' + esc(t("sosTitle")) + '</h2><p>' + esc(t("sosWarn")) + '</p></div></div>' +
      '<div class="section-head" style="margin-top:6px"><span class="eyebrow">' + esc(t("emergencyNumbers")) + '</span></div>' +
      '<a class="sos-row" href="tel:999"><span class="sr-ico">' + icon("phone") + '</span><span class="sr-txt"><strong>' + esc(t("sos999")) + '</strong><span>' + esc(t("tapToCall")) + '</span></span><span class="sos-num">999</span></a>' +
      '<a class="sos-row fire" href="tel:994"><span class="sr-ico">' + icon("flame") + '</span><span class="sr-txt"><strong>' + esc(t("sos994")) + '</strong><span>' + esc(t("tapToCall")) + '</span></span><span class="sos-num">994</span></a>' +
      '<a class="sos-row police" href="tel:' + esc(cleanTel(policePhone)) + '"><span class="sr-ico">' + icon("shield") + '</span><span class="sr-txt"><strong>' + esc(policeName) + '</strong><span>' + esc(t("tapToCall")) + '</span></span><span class="sos-num">' + esc(policePhone) + '</span></a>' +
      '<div class="section-head"><span class="eyebrow">' + esc(t("sosCommittee")) + '</span></div>' +
      '<div class="card">' +
      (contacts.length ? contacts.map((c) =>
        '<div class="contact-row"><span class="avatar">' + initials(c.full_name) + '</span><div class="ci"><strong>' + esc(c.full_name) + '</strong><div class="muted small">' + esc(t("role_" + c.role)) + (c.biro ? " • " + esc(c.biro) : "") + '</div></div>' +
        '<div style="display:flex;gap:8px"><a class="icon-action" href="tel:' + esc(cleanTel(c.phone)) + '" aria-label="' + esc(t("callNow")) + '">' + icon("phone") + '</a><a class="icon-action wa" target="_blank" rel="noopener" href="https://wa.me/' + esc(cleanWa(c.phone)) + '" aria-label="WhatsApp">' + icon("message") + '</a></div></div>'
      ).join("") : '<p class="muted">' + esc(t("noCommitteeSos")) + '</p>') + '</div>';
  }

  function bindSosEvents() {
    document.getElementById("sosBack")?.addEventListener("click", () => switchTab("home"));
  }

  function renderProfile() {
    const m = state.activeMembership;
    const email = state.session?.user?.email || "";
    return pageHead(t("navProfile"), esc(t("profileTitle"))) +
      '<div class="card profile-hero"><div class="avatar">' + initials(m.full_name) + '</div>' +
      '<div style="font-size:1.2rem;font-weight:800;color:var(--navy)">' + esc(m.full_name) + '</div>' +
      '<div style="margin-top:8px;display:flex;gap:6px;justify-content:center;flex-wrap:wrap"><span class="badge badge-primary">' + esc(t("role_" + m.role)) + '</span>' + memberStatusBadge(m.status) +
      (m.krt_is_demo ? '<span class="badge badge-demo">' + esc(t("demoBadge")) + '</span>' : "") + '</div></div>' +
      '<div class="section-head"><span class="eyebrow">' + esc(t("accountInfo")) + '</span></div>' +
      '<div class="card" style="padding-top:6px;padding-bottom:6px">' +
      '<div class="info-row"><span class="k">' + icon("building", "ic-sm") + esc(t("lblKrt")) + '</span><span class="v">' + esc(m.krt_name) + '</span></div>' +
      '<div class="info-row"><span class="k">' + icon("pin", "ic-sm") + esc(t("unitAddress")) + '</span><span class="v">' + esc(m.unit_address) + '</span></div>' +
      '<div class="info-row"><span class="k">' + icon("phone", "ic-sm") + esc(t("phone")).replace(/\s*\(.*\)$/, "") + '</span><span class="v">' + esc(m.phone) + '</span></div>' +
      (email ? '<div class="info-row"><span class="k">' + icon("user", "ic-sm") + esc(t("email")) + '</span><span class="v">' + esc(email) + '</span></div>' : "") +
      '</div>' +
      '<div class="card flush">' +
      '<button type="button" class="list-action" id="profileSos"><span class="la-ico red">' + icon("siren") + '</span><span class="la-txt">' + esc(t("sosTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" id="profileLang"><span class="la-ico">' + icon("globe") + '</span><span class="la-txt">' + esc(t("lblLanguage")) + '</span><span class="muted small">' + esc(t("switchLang")) + '</span></button>' +
      (isCommittee() ? '<button type="button" class="list-action" data-go="ajk"><span class="la-ico">' + icon("shield") + '</span><span class="la-txt">' + esc(t("ajkTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' : "") +
      '<button type="button" class="list-action danger" id="profileSignout"><span class="la-ico red">' + icon("logout") + '</span><span class="la-txt">' + esc(t("btnSignout")) + '</span></button>' +
      '</div>' +
      '<p class="muted small" style="text-align:center">RT Connect v' + esc(CFG.version || "1.0.0") + '</p>';
  }

  function bindProfileEvents() {
    document.getElementById("profileSos")?.addEventListener("click", () => switchTab("sos"));
    document.getElementById("profileLang")?.addEventListener("click", () => document.getElementById("langToggle").click());
    document.getElementById("profileSignout")?.addEventListener("click", () => document.getElementById("signoutBtn").click());
    document.querySelectorAll("[data-go]").forEach((el) => el.addEventListener("click", () => switchTab(el.dataset.go)));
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

  function renderAjk() {
    const dash = (state.bundle && state.bundle.dashboard) || {};
    const krt = (state.bundle && state.bundle.krt) || state.activeMembership;
    const stat = (cls, ico, val, lbl) => '<div class="stat-card ' + cls + '"><div class="sc-top"><span class="eyebrow">' + esc(lbl) + '</span><span class="sc-ico">' + icon(ico) + '</span></div><div class="stat-val">' + val + '</div></div>';
    return pageHead(t("navAjk"), esc(t("ajkTitle"))) +
      '<div class="stats-grid">' +
      stat("", "clipboard", dash.complaints_total || 0, t("statTotalComp")) +
      stat("warn", "clock", dash.complaints_pending || 0, t("statPendingComp")) +
      stat("ok", "checkCircle", dash.complaints_resolved || 0, t("statResolvedComp")) +
      stat("warn", "users", (dash.pending_residents || 0) + (dash.pending_businesses || 0), t("statPendingRes") + " / " + t("navBiz")) +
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
        '<button type="submit" class="btn btn-primary btn-full">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button></form></div>'
      ) : "");
  }

  function renderAjkCases() {
    const list = state.allComplaints.filter((c) => state.caseFilter === "all" || c.status === state.caseFilter);
    return '<div class="chips">' + ["all", ...STATUS_ORDER].map((s) =>
      '<button type="button" class="chip ' + (state.caseFilter === s ? "active" : "") + '" data-cfilter="' + s + '">' + esc(s === "all" ? t("kindAll") : t("st_" + s)) + '</button>'
    ).join("") + '</div>' + (list.length ? list.map((c) => renderComplaintCard(c, true)).join("") : emptyState("clipboard", t("noCases")));
  }

  function renderAjkMembers() {
    if (!state.members.length) return emptyState("users", t("noMembers"));
    return state.members.map((m) =>
      '<div class="card"><div class="biz-head"><span class="avatar">' + initials(m.full_name) + '</span><div style="flex:1;min-width:0"><div class="row"><strong>' + esc(m.full_name) + '</strong>' + memberStatusBadge(m.status) + '</div>' +
      '<div class="muted small">' + esc(m.unit_address) + ' • ' + esc(m.phone) + '</div></div></div>' +
      '<div class="field" style="margin-top:12px;margin-bottom:4px"><label class="small" for="m-role-' + esc(m.id) + '">' + esc(t("lblRole")) + '</label><select id="m-role-' + esc(m.id) + '" ' + (m.role === "platform_admin" ? "disabled" : "") + '>' +
      (m.role === "platform_admin" ? ["platform_admin"] : ROLES).map((r) => '<option value="' + r + '" ' + (m.role === r ? "selected" : "") + '>' + esc(t("role_" + r)) + '</option>').join("") +
      '</select></div><div class="btn-row">' +
      (m.status !== "approved" ? '<button type="button" class="btn btn-ok btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">' + icon("check", "ic-sm") + esc(t("btnApprove")) + '</button>' : '<button type="button" class="btn btn-primary btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button>') +
      (m.status !== "rejected" && m.role !== "platform_admin" ? '<button type="button" class="btn btn-danger btn-sm" data-m-act="rejected" data-mid="' + esc(m.id) + '">' + icon("x", "ic-sm") + esc(t("btnReject")) + '</button>' : "") +
      '</div></div>'
    ).join("");
  }

  function renderAjkBiz() {
    if (!state.businesses.length) return emptyState("store", t("noBiz"));
    return state.businesses.map((b) =>
      '<div class="card"><div class="biz-head"><span class="biz-avatar">' + initials(b.name) + '</span><div style="flex:1;min-width:0"><div class="row"><strong>' + esc(b.name) + '</strong>' + memberStatusBadge(b.status) + '</div>' +
      '<div class="muted small">' + esc(t("bizCat_" + b.category)) + ' • ' + esc(b.phone) + (b.owner_name ? " • " + esc(b.owner_name) : "") + '</div></div></div><p style="margin:10px 0 0;color:#334155">' + esc(b.description) + '</p><div class="btn-row">' +
      (b.status !== "approved" ? '<button type="button" class="btn btn-ok btn-sm" data-b-act="approved" data-bid="' + esc(b.id) + '">' + icon("check", "ic-sm") + esc(t("btnApprove")) + '</button>' : "") +
      (b.status !== "rejected" ? '<button type="button" class="btn btn-danger btn-sm" data-b-act="rejected" data-bid="' + esc(b.id) + '">' + icon("x", "ic-sm") + esc(t("btnReject")) + '</button>' : "") +
      '</div></div>'
    ).join("");
  }

  function renderAjkReport() {
    const r = state.report;
    return '<div class="card"><h3 class="card-title">' + esc(t("reportTitle")) + '</h3><div class="row" style="margin-bottom:14px;flex-wrap:nowrap">' +
      '<select id="repMonth" class="input-plain" style="flex:1;min-width:0" aria-label="' + esc(t("monthLabel")) + '">' +
      Array.from({ length: 12 }, (_, i) => '<option value="' + (i + 1) + '" ' + (state.reportMonth === i + 1 ? "selected" : "") + '>' + esc(t("monthLabel")) + ' ' + (i + 1) + '</option>').join("") +
      '</select><input id="repYear" class="input-plain" type="number" value="' + state.reportYear + '" style="width:96px" aria-label="Tahun" />' +
      '<button type="button" class="btn btn-primary btn-sm" id="loadReportBtn">OK</button></div>' +
      (r ? (
        '<div class="stats-grid">' +
        '<div class="stat-card"><div class="eyebrow">' + esc(t("statTotalComp")) + '</div><div class="stat-val">' + r.total + '</div></div>' +
        '<div class="stat-card ok"><div class="eyebrow">' + esc(t("statResolvedComp")) + '</div><div class="stat-val" style="color:var(--green-dark)">' + r.resolved + '</div></div>' +
        '<div class="stat-card warn"><div class="eyebrow">' + esc(t("statPendingComp")) + '</div><div class="stat-val" style="color:var(--amber)">' + r.pending + '</div></div>' +
        '<div class="stat-card"><div class="eyebrow">' + esc(t("avgRating")) + '</div><div class="stat-val">' + (r.avg_rating != null ? r.avg_rating + "/5" : "—") + '</div></div></div>' +
        '<div class="small" style="margin-bottom:12px"><strong>' + esc(t("byCategory")) + ':</strong> ' +
        (Object.entries(r.by_category || {}).map(([k, v]) => '<span class="badge badge-neutral badge-nodot" style="margin:2px">' + esc(t("cat_" + k)) + ': ' + v + '</span>').join(" ") || "—") + '</div>' +
        '<button type="button" class="btn btn-outline btn-full" id="exportCsvBtn">' + icon("download", "ic-sm") + esc(t("btnExportCsv")) + '</button>'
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
        else if (hash === "profil") state.tab = "profile";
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