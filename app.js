/* RT Connect v1 — Main PWA Application */
(function () {
  "use strict";

  const CFG = window.RT_CONFIG;
  // Capture recovery link before supabase-js removes auth parameters from the URL.
  const initialHash = new URLSearchParams((location.hash || "").replace(/^#/, ""));
  const initialQuery = new URLSearchParams(location.search);
  const recovery = {
    active: initialHash.get("type") === "recovery" || initialQuery.get("type") === "recovery" ||
      (initialQuery.has("code") && (initialQuery.get("recovery") === "1" || localStorage.getItem("rt_recovery_requested") === "1")),
    error: "",
    done: false,
    forgot: false,
    sent: false,
    email: ""
  };
  const linkError = initialHash.get("error_code") || initialHash.get("error") || initialQuery.get("error_code") || initialQuery.get("error");
  if (linkError) {
    recovery.active = true;
    recovery.error = initialHash.get("error_description") || initialQuery.get("error_description") || linkError;
  }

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
    authMethod: "phone",
    resetResult: null,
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
    memberSearch: "",
    memberFilter: null,
    auditLog: [],
    auditFilter: "all",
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
  function normMyPhone(raw) {
    const cleaned = String(raw || "").trim().replace(/[^0-9+]/g, "");
    let d = cleaned.replace(/^\+/, "");
    if (d.startsWith("0")) d = "60" + d.slice(1);
    return /^60[1-9][0-9]{7,9}$/.test(d) ? d : null;
  }
  function phoneToSynthEmail(digits) { return digits + "@phone.rtconnect.local"; }
  function isSynthEmail(email) { return String(email || "").endsWith("@phone.rtconnect.local"); }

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
      '</div>' + (actionHtml || "") + '</div>' + (sub ? '<p class="page-sub">' + esc(sub) + '</p>' : "") + '</div>';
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
    document.getElementById("brandTitle").textContent = m && m.krt_name ? (m.krt_short_name || m.krt_name) : "KRT Kg Sg Penchala";
    document.getElementById("brandSub").textContent = m && m.krt_name ? "RT Connect • " + (m.krt_area || "") : t("appTagline");
    const langBtn = document.getElementById("langToggle");
    langBtn.innerHTML = icon("globe", "ic-sm") + "<span>" + (state.lang === "ms" ? "EN" : "BM") + "</span>";
    const signoutBtn = document.getElementById("signoutBtn");
    signoutBtn.textContent = t("btnSignout");
    signoutBtn.classList.add("hidden");
    const shell = document.querySelector(".app-shell");
    const showNav = !!(state.session && state.activeMembership && state.activeMembership.status === "approved" && !recoveryVisible());
    shell.classList.toggle("no-nav", !showNav);
  }

  function recoveryVisible() { return !!(recovery.active || recovery.done); }

  function renderNav() {
    const nav = document.getElementById("bottomNav");
    if (recoveryVisible()) { nav.classList.add("hidden"); return; }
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

  function closeForms() {
    state.showNewComplaint = false; state.showNewNotice = false; state.showNewBiz = false;
    state.srsForm = false; state.srsEdit = null;
    state.ajkForm = false; state.ajkEdit = null;
    state.gardenForm = false; state.gardenEdit = null;
    state.legalForm = false; state.legalEdit = null;
    state.pollForm = false; state.pollEdit = null;
    state.facForm = false; state.facEdit = null; state.bookForm = false;
    state.welfareForm = false; state.welfareEdit = null; state.welfareLogFor = null;
  }
  let navigationSeq = 0;
  async function switchTab(tab) {
    state.memberNotifyPrompt = null;
    const seq = ++navigationSeq;
    state.tab = tab;
    closeForms();
    state.gps = null;
    renderNav();
    document.getElementById("appMain").innerHTML = skeletonHtml();
    window.scrollTo({ top: 0, behavior: "instant" });
    await loadTabData(tab);
    if (seq !== navigationSeq) return;
    render();
  }

  async function loadTabData(tab) {
    const m = state.activeMembership;
    if (!m || m.status !== "approved") return;
    const krtId = m.krt_id;
    try {
      if (tab === "home" || tab === "sos") {
        if (tab === "home") {
          const result = await Promise.all([
            rpc("rt_get_home_bundle", { p_krt_id: krtId }),
            rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "mine" }).catch(() => [])
          ]);
          state.bundle = result[0]; state.homeComplaints = result[1];
        } else {
          state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
        }
      } else if (tab === "complaints") {
        state.complaints = await rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "mine" });
      } else if (tab === "notices") {
        state.notices = await rpc("rt_list_notices", { p_krt_id: krtId });
      } else if (tab === "biz") {
        state.businesses = await rpc("rt_list_businesses", { p_krt_id: krtId, p_include_pending: false });
      } else if (tab === "srs") {
        state.srs = await rpc("rt_list_srs_shifts", { p_krt_id: krtId });
        if (isCommittee()) { try { state.members = await rpc("rt_list_members", { p_krt_id: krtId }); } catch (e) { state.members = []; } }
      } else if (tab === "about" || tab === "pengerusi") {
        state.about = await rpc("rt_get_about", { p_krt_id: krtId });
      } else if (tab === "garden") {
        state.garden = await rpc("rt_list_garden", { p_krt_id: krtId });
      } else if (tab === "legal") {
        state.legal = await rpc("rt_list_legal", { p_krt_id: krtId });
      } else if (tab === "polls") {
        state.polls = await rpc("rt_list_polls", { p_krt_id: krtId });
      } else if (tab === "bookings") {
        state.bookings = await rpc("rt_list_bookings", { p_krt_id: krtId });
      } else if (tab === "welfare" && isCommittee()) {
        state.welfare = await rpc("rt_list_welfare", { p_krt_id: krtId });
      } else if (tab === "poster" && isCommittee()) {
        state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
      } else if (tab === "profile") {
        state.bundle = await rpc("rt_get_home_bundle", { p_krt_id: krtId });
      } else if (tab === "ajk" && isCommittee()) {
        const sub = state.ajkSub;
        let detail = Promise.resolve(null);
        if (sub === "cases") detail = rpc("rt_list_complaints", { p_krt_id: krtId, p_scope: "all" }).then((d) => { state.allComplaints = d; });
        else if (sub === "members") detail = rpc("rt_list_members", { p_krt_id: krtId }).then((d) => { state.members = d; });
        else if (sub === "log") detail = rpc("rt_list_member_audit", { p_krt_id: krtId, p_action: "all", p_limit: 200 }).then((d) => { state.auditLog = d || []; });
        else if (sub === "biz") detail = rpc("rt_list_businesses", { p_krt_id: krtId, p_include_pending: true }).then((d) => { state.businesses = d; });
        else if (sub === "report") detail = rpc("rt_monthly_summary", { p_krt_id: krtId, p_year: state.reportYear, p_month: state.reportMonth }).then((d) => { state.report = d; });
        await Promise.all([rpc("rt_get_home_bundle", { p_krt_id: krtId }).then((d) => { state.bundle = d; }), detail]);
      }
    } catch (err) {
      showToast(t("errGeneric") + err.message, "error");
    }
  }

  function L(ms, en) { return state.lang === "en" ? en : ms; }

  function newPasswordError(password) {
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      return L("Kata laluan mesti sekurang-kurangnya 8 aksara dan mengandungi huruf dan nombor.", "Password must be at least 8 characters and contain letters and numbers.");
    }
    if (password.length > 128) {
      return L("Kata laluan tidak boleh melebihi 128 aksara.", "Password cannot exceed 128 characters.");
    }
    return "";
  }

  function weakPasswordMessage(err) {
    if (!err) return "";
    const msg = String(err.message || err.error || "");
    const code = String(err.code || err.error_code || "");
    if (code === "weak_password_pwned" || (err.name === "AuthWeakPasswordError" && Array.isArray(err.reasons) && err.reasons.includes("pwned")) ||
        /known to be weak|easy to guess|pwned|leaked password/i.test(msg)) {
      return L("Kata laluan ini terlalu mudah diteka atau pernah bocor. Sila pilih kata laluan lain.", "This password is too easy to guess or has appeared in a data leak. Please choose another password.");
    }
    if (code === "weak_password" || err.name === "AuthWeakPasswordError" ||
        /weak.?password|password should be|password should contain|password is too (short|weak)/i.test(msg)) {
      return L("Kata laluan mesti sekurang-kurangnya 8 aksara dan mengandungi huruf dan nombor.", "Password must be at least 8 characters and contain letters and numbers.");
    }
    return "";
  }

  // Show the same localized password message even when native form validation stops submission.
  let passwordInvalidShown = false;
  document.addEventListener("invalid", (e) => {
    const el = e.target;
    if (!el || !["sPass", "rPass", "rPass2"].includes(el.id) || !el.validity || !el.validity.tooShort) return;
    e.preventDefault();
    if (passwordInvalidShown) return;
    passwordInvalidShown = true;
    setTimeout(() => { passwordInvalidShown = false; }, 0);
    const first = document.getElementById(el.id === "sPass" ? "sPass" : "rPass");
    let text = newPasswordError(first ? first.value : el.value);
    if (!text) text = L("Kata laluan tidak sama.", "Passwords do not match.");
    const msg = el.id !== "sPass" ? document.getElementById("recoveryMsg") : null;
    if (msg) msg.textContent = text;
    else showToast(text, "error");
    el.focus();
  }, true);


  function appBaseUrl() {
    if (location.hostname.endsWith("github.io")) return "https://mpflemedia-ux.github.io/rt-connect/";
    return location.origin + location.pathname.replace(/index\.html$/, "");
  }

  function cleanAuthUrl() {
    try {
      const u = new URL(location.href);
      ["code", "recovery", "type", "error", "error_code", "error_description"].forEach((k) => u.searchParams.delete(k));
      if (/access_token|refresh_token|type=recovery|error=|error_code=/.test(u.hash)) u.hash = "";
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    } catch (e) {}
  }

  function renderRecovery() {
    if (recovery.done) {
      return '<div class="card status-center"><div class="em-ico">' + icon("checkCircle") + '</div>' +
        '<h2 class="card-title">' + esc(L("Kata laluan berjaya dikemas kini", "Password updated successfully")) + '</h2>' +
        '<p class="muted">' + esc(L("Mengalihkan anda ke halaman utama…", "Taking you to the home page…")) + '</p></div>';
    }
    if (recovery.error || !state.session) {
      return '<div class="card status-center"><div class="em-ico red">' + icon("alert") + '</div>' +
        '<h2 class="card-title">' + esc(L("Pautan tidak sah atau telah tamat tempoh", "Link invalid or expired")) + '</h2>' +
        '<p class="muted">' + esc(L("Sila minta pautan tetapkan semula kata laluan yang baharu.", "Please request a new password reset link.")) + '</p>' +
        '<button type="button" class="btn btn-primary btn-full" id="recoveryAgain">' + esc(L("Minta pautan baharu", "Request a new link")) + '</button></div>';
    }
    return '<div class="card auth-card"><h2 class="card-title">' + esc(L("Tetapkan Kata Laluan Baru", "Set New Password")) + '</h2>' +
      '<p class="muted small">' + esc(L("Masukkan kata laluan baru (minimum 8 aksara, ada huruf & nombor).", "Enter a new password (minimum 8 characters, with letters & numbers).")) + '</p>' +
      '<form id="recoveryForm">' +
      '<div class="field"><label for="rPass">' + esc(L("Kata laluan baru", "New password")) + ' <span class="hint">(' + esc(t("passwordHint")) + ')</span></label><input id="rPass" type="password" required minlength="8" autocomplete="new-password" /></div>' +
      '<div class="field"><label for="rPass2">' + esc(L("Sahkan kata laluan baru", "Confirm new password")) + '</label><input id="rPass2" type="password" required minlength="8" autocomplete="new-password" /></div>' +
      '<p id="recoveryMsg" class="small" role="alert" style="color:var(--red-dark);margin:0 0 10px"></p>' +
      '<button type="submit" class="btn btn-cta btn-full">' + esc(L("Simpan Kata Laluan", "Save Password")) + '</button></form></div>';
  }

  function bindRecovery() {
    document.getElementById("recoveryAgain")?.addEventListener("click", async () => {
      recovery.active = false; recovery.error = ""; recovery.forgot = true;
      cleanAuthUrl();
      try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
      state.session = null; state.activeMembership = null; state.authMode = "login";
      render();
    });
    document.getElementById("recoveryForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const p1 = document.getElementById("rPass").value;
      const p2 = document.getElementById("rPass2").value;
      const msg = document.getElementById("recoveryMsg");
      const pErr = newPasswordError(p1);
      if (pErr) { msg.textContent = pErr; return; }
      if (p1 !== p2) { msg.textContent = L("Kata laluan tidak sama.", "Passwords do not match."); return; }
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true; msg.textContent = "";
      try {
        const { error } = await sb.auth.updateUser({ password: p1 });
        if (error) throw error;
        recovery.active = false; recovery.done = true; recovery.forgot = false;
        try { localStorage.removeItem("rt_recovery_requested"); } catch (e2) {}
        cleanAuthUrl();
        showToast(L("Kata laluan berjaya dikemas kini.", "Password updated successfully."), "ok");
        render();
        setTimeout(async () => {
          recovery.done = false;
          state.tab = "home";
          await bootSession();
        }, 1200);
      } catch (err) {
        msg.textContent = weakPasswordMessage(err) || (t("errGeneric") + (err.message || String(err)));
        btn.disabled = false;
      }
    });
  }

  function renderForgot() {
    return '<div class="card auth-card"><h2 class="card-title">' + esc(L("Lupa kata laluan?", "Forgot password?")) + '</h2>' +
      (recovery.sent
        ? '<p class="muted">' + esc(L("Jika e-mel ini didaftarkan, pautan untuk menetapkan semula kata laluan telah dihantar. Sila semak peti masuk dan folder spam.", "If this email is registered, a password reset link has been sent. Please check your inbox and spam folder.")) + '</p>'
        : '<p class="muted small">' + esc(L("Masukkan e-mel akaun anda.", "Enter your account email.")) + '</p>' +
          '<form id="forgotForm"><div class="field"><label for="fEmail">' + esc(t("email")) + '</label><input id="fEmail" type="email" required autocomplete="email" value="' + esc(recovery.email) + '" /></div>' +
          '<button type="submit" class="btn btn-cta btn-full">' + esc(L("Hantar Pautan", "Send Link")) + '</button></form>') +
      '<button type="button" class="btn btn-outline btn-full" id="forgotBack" style="margin-top:10px">' + esc(L("Kembali ke Log Masuk", "Back to Login")) + '</button></div>';
  }


  /* ---------- Browser / Android back navigation ---------- */
  function defaultKrtId() {
    const dl = state.deepLink && state.deepLink.krtId;
    if (dl && state.krts.some((k) => k.id === dl)) return dl;
    const main = state.krts.find((k) => k.id === PENCHALA_ID) || state.krts.find((k) => !k.is_demo) || state.krts[0];
    return main ? main.id : "";
  }

  function pendingKey(email) { return "rt_pending_reg:" + String(email || "").trim().toLowerCase(); }
  function savePendingReg(p) {
    localStorage.setItem(pendingKey(p.email), JSON.stringify(p));
  }
  function readPendingReg(email) {
    try {
      const saved = JSON.parse(localStorage.getItem(pendingKey(email)) || "null");
      if (saved && saved.email && String(saved.email).trim().toLowerCase() === String(email || "").trim().toLowerCase()) return saved;
      const old = JSON.parse(localStorage.getItem("rt_pending_reg") || "null");
      if (old && (!old.email || String(old.email).trim().toLowerCase() === String(email || "").trim().toLowerCase())) return old;
    } catch (e) {}
    return null;
  }
  function clearPendingReg(email) {
    try {
      localStorage.removeItem(pendingKey(email));
      const old = JSON.parse(localStorage.getItem("rt_pending_reg") || "null");
      if (old && (!old.email || String(old.email).trim().toLowerCase() === String(email || "").trim().toLowerCase())) localStorage.removeItem("rt_pending_reg");
    } catch (e) {}
  }

  function renderExistingEmail() {
    return '<div class="card status-center"><div class="em-ico">' + icon("info") + '</div>' +
      '<h2 class="card-title">' + esc(L("E-mel sudah berdaftar", "Email already registered")) + '</h2>' +
      '<p class="muted" style="overflow-wrap:anywhere"><strong>' + esc(state.existingEmail) + '</strong></p>' +
      '<p class="muted">' + esc(L("E-mel ini sudah berdaftar (mungkin akaun M-CORE). Sila log masuk guna kata laluan sedia ada, atau tekan Lupa kata laluan.", "This email is already registered (possibly an M-CORE account). Please log in with your existing password, or tap Forgot password.")) + '</p>' +
      '<button type="button" class="btn btn-cta btn-full" id="existingLogin" style="margin-top:16px">' + esc(L("Log Masuk", "Log In")) + '</button>' +
      '<button type="button" class="btn btn-outline btn-full" id="existingForgot" style="margin-top:10px">' + esc(L("Lupa kata laluan", "Forgot password")) + '</button></div>';
  }
  function bindExistingEmail() {
    document.getElementById("existingLogin").addEventListener("click", () => {
      const email = state.existingEmail;
      state.existingEmail = ""; state.authMode = "login"; state.authMethod = "email"; render();
      const input = document.getElementById("lEmail");
      if (input) input.value = email;
    });
    document.getElementById("existingForgot").addEventListener("click", () => {
      recovery.email = state.existingEmail;
      recovery.forgot = true; recovery.sent = false;
      render();
    });
  }

  function renderConfirmEmail() {
    return '<div class="card status-center"><div class="em-ico">' + icon("checkCircle") + '</div>' +
      '<h2 class="card-title">' + esc(L("Sahkan e-mel anda", "Confirm your email")) + '</h2>' +
      '<p class="muted" style="overflow-wrap:anywhere">' + esc(L("Sila buka e-mel pengesahan yang dihantar ke", "Please open the confirmation email sent to")) + ' <strong>' + esc(state.confirmEmail) + '</strong>. ' +
      esc(L("Semak juga folder spam.", "Also check your spam folder.")) + '</p>' +
      '<p class="muted small">' + esc(L("Selepas mengesahkan e-mel, kembali ke RT Connect dan log masuk. Jika pautan membuka halaman lain, buka semula aplikasi RT Connect; maklumat pendaftaran anda tetap disimpan.", "After confirming your email, return to RT Connect and log in. If the link opens another page, reopen RT Connect; your registration details are still saved.")) + '</p>' +
      '<button type="button" class="btn btn-cta btn-full" id="confirmLogin" style="margin-top:16px">' + esc(L("Kembali ke Log Masuk", "Back to Login")) + '</button>' +
      '<button type="button" class="btn btn-outline btn-full" id="confirmResend" style="margin-top:10px">' + esc(L("Hantar semula e-mel pengesahan", "Resend confirmation email")) + '</button>' +
      '<button type="button" class="btn btn-ghost btn-full" id="confirmSignup" style="margin-top:6px">' + esc(L("Daftar dengan e-mel lain", "Register with another email")) + '</button></div>';
  }
  function bindConfirmEmail() {
    document.getElementById("confirmLogin").addEventListener("click", () => {
      const email = state.confirmEmail;
      state.confirmEmail = ""; state.authMode = "login"; state.authMethod = "email"; render();
      const input = document.getElementById("lEmail");
      if (input) input.value = email;
    });
    document.getElementById("confirmSignup").addEventListener("click", () => {
      state.confirmEmail = ""; state.authMode = "signup"; render();
    });
    document.getElementById("confirmResend").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const { error } = await sb.auth.resend({ type: "signup", email: state.confirmEmail, options: { emailRedirectTo: appBaseUrl() } });
        if (error) throw error;
        showToast(L("E-mel pengesahan telah dihantar semula.", "Confirmation email resent."), "ok");
        setTimeout(() => { if (btn.isConnected) btn.disabled = false; }, 30000);
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
  }

  let navEpoch = Date.now();
  let navOwner = null;
  let navStack = [];
  let restoringNav = false;
  let collapsingNav = false;

  function currentRoute() {
    if (recoveryVisible()) return { screen: "recovery" };
    if (!state.session) {
      if (recovery.forgot) return { screen: "forgot" };
      if (state.confirmEmail) return { screen: "confirm" };
      if (state.existingEmail) return { screen: "existing" };
      return { screen: state.authMode === "signup" ? "signup" : "login" };
    }
    if (!state.activeMembership) return { screen: "complete" };
    if (state.activeMembership.status !== "approved") return { screen: "pending" };
    let tab = state.tab;
    if ((tab === "ajk" || tab === "poster" || tab === "welfare") && !isCommittee()) tab = "home";
    const formByTab = { complaints: "showNewComplaint", notices: "showNewNotice", biz: "showNewBiz", srs: "srsForm", about: "ajkForm", garden: "gardenForm", legal: "legalForm", polls: "pollForm", bookings: "bookForm", welfare: "welfareForm" };
    const f = formByTab[tab];
    return { screen: "app", tab: tab, sub: tab === "ajk" ? state.ajkSub : null, form: f && state[f] ? f : null };
  }
  function sameRoute(a, b) { return !!a && !!b && JSON.stringify(a) === JSON.stringify(b); }
  function rootRoute(r) {
    if (r.screen === "app") return { screen: "app", tab: "home", sub: null, form: null };
    if (["login", "signup", "forgot", "confirm", "existing"].includes(r.screen)) return { screen: "login" };
    return r;
  }
  function navUrl(r) {
    try {
      const u = new URL(location.href);
      if (/access_token|refresh_token|error=|error_code=/.test(u.hash) || u.searchParams.has("code")) return u.pathname + u.search + u.hash;
      u.hash = r.screen === "app" && r.tab !== "home" ? r.tab : "";
      return u.pathname + u.search + u.hash;
    } catch (e) { return location.href; }
  }
  function writeHistory(mode, r, index) {
    history[mode]({ rt: 1, epoch: navEpoch, index: index, route: r }, "", navUrl(r));
  }
  function syncHistory() {
    const r = currentRoute();
    const owner = state.session && state.session.user ? state.session.user.id : "guest";
    try {
      if (collapsingNav && navOwner === owner) return;
      collapsingNav = false;
      if (navOwner !== owner || !navStack.length) {
        navOwner = owner;
        navEpoch++;
        const root = rootRoute(r);
        navStack = [root];
        writeHistory("replaceState", root, 0);
        if (!sameRoute(root, r)) {
          navStack.push(r);
          writeHistory("pushState", r, 1);
        }
        return;
      }
      const top = navStack[navStack.length - 1];
      if (restoringNav || sameRoute(top, r)) return;
      const prev = navStack[navStack.length - 2];
      if (prev && sameRoute(prev, r) && ((top.form && !r.form) || r.screen === "login" || (r.screen === "app" && r.tab === "home"))) {
        collapsingNav = true;
        navStack.pop();
        history.back();
        return;
      }
      navStack.push(r);
      writeHistory("pushState", r, navStack.length - 1);
    } catch (e) { collapsingNav = false; }
  }

  async function applyRoute(r) {
    const seq = ++navigationSeq;
    try {
      if (r.screen === "app" && state.session && state.activeMembership && state.activeMembership.status === "approved") {
        let tab = r.tab;
        if ((tab === "ajk" || tab === "poster" || tab === "welfare") && !isCommittee()) tab = "home";
        const changed = state.tab !== tab || (tab === "ajk" && state.ajkSub !== r.sub);
        state.tab = tab;
        if (tab === "ajk") state.ajkSub = r.sub || "cases";
        closeForms();
        state.gps = null;
        if (changed) {
          renderNav();
          document.getElementById("appMain").innerHTML = skeletonHtml();
          await loadTabData(tab);
          if (seq !== navigationSeq) return;
        }
        if (r.form) state[r.form] = true;
      } else if (!state.session) {
        state.authMode = r.screen === "signup" ? "signup" : "login";
        recovery.forgot = r.screen === "forgot";
        if (r.screen !== "confirm") state.confirmEmail = "";
        if (r.screen !== "existing") state.existingEmail = "";
        recovery.active = false; recovery.done = false; recovery.error = "";
      } else {
        render();
        return;
      }
      restoringNav = true;
      render();
      restoringNav = false;
      window.scrollTo({ top: 0, behavior: "instant" });
    } finally { restoringNav = false; }
  }

  window.addEventListener("popstate", (e) => {
    if (galleryPopState(e)) return;
    if (collapsingNav) {
      collapsingNav = false;
      syncHistory();
      return;
    }
    const st = e.state;
    if (recoveryVisible() && (!st || !st.rt || st.route.screen !== "recovery")) {
      // Leave the recovery screen safely instead of exposing a previous session.
      exitRecovery();
      return;
    }
    if (!st || !st.rt || st.epoch !== navEpoch) {
      if (st && st.rt && st.epoch !== navEpoch) history.back();
      return;
    }
    navStack = navStack.slice(0, st.index);
    navStack[st.index] = st.route;
    applyRoute(st.route);
  });

  function goBack(fallback) {
    const st = history.state;
    if (st && st.rt && st.epoch === navEpoch && st.index > 0) history.back();
    else if (state.session && state.activeMembership && state.activeMembership.status === "approved") switchTab(fallback || "home");
    else { state.authMode = "login"; render(); }
  }

  async function exitRecovery() {
    recovery.active = false; recovery.done = false; recovery.error = ""; recovery.forgot = false; recovery.sent = false;
    try { localStorage.removeItem("rt_recovery_requested"); } catch (e) {}
    cleanAuthUrl();
    try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
    state.session = null; state.activeMembership = null; state.memberships = [];
    state.authMode = "login";
    render();
  }

  function render() {
    document.documentElement.lang = state.lang === "en" ? "en" : "ms";
    renderScreen();
    const main = document.getElementById("appMain");
    const r = currentRoute();
    const make = (label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost btn-sm no-print";
      btn.style.marginBottom = "12px";
      btn.innerHTML = icon("chevronLeft", "ic-sm") + esc(label);
      main.prepend(btn);
      return btn;
    };
    if (r.screen === "app" && r.tab !== "home") {
      const existing = main.querySelector("#sosBack, .no-print > button[data-go], :scope > button[data-go]");
      const fallback = existing ? (existing.dataset.go || "home") : "home";
      if (existing) existing.remove();
      // Community pages return directly to the screen they were opened from.
      const btn = make(L("Kembali", "Back"));
      btn.id = "appBack";
      btn.addEventListener("click", () => goBack(fallback));
    } else if (r.screen === "signup") {
      const btn = make(L("Kembali ke Log Masuk", "Back to Login"));
      btn.id = "appBack";
      btn.addEventListener("click", () => goBack(null));
    } else if (r.screen === "recovery" && !recovery.done) {
      const card = main.querySelector(".card") || main;
      const btn = document.createElement("button");
      btn.type = "button"; btn.id = "recoveryCancel";
      btn.className = "btn btn-outline btn-full"; btn.style.marginTop = "10px";
      btn.textContent = L("Kembali ke Log Masuk", "Back to Login");
      btn.addEventListener("click", exitRecovery);
      card.appendChild(btn);
    }
    renderMemberNotifyDialog();
    syncGalleryViewer();
    syncHistory();
  }

  function renderScreen() {
    updateHeader();
    renderNav();
    const main = document.getElementById("appMain");
    if (recoveryVisible()) { main.innerHTML = renderRecovery(); bindRecovery(); return; }
    if (!state.session && recovery.forgot) {
      main.innerHTML = renderForgot();
      document.getElementById("forgotBack")?.addEventListener("click", () => { recovery.forgot = false; recovery.sent = false; state.authMode = "login"; render(); });
      document.getElementById("forgotForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true;
        try {
          const email = document.getElementById("fEmail").value.trim();
          const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appBaseUrl() });
          if (error) throw error;
          try { localStorage.setItem("rt_recovery_requested", "1"); } catch (e2) {}
          recovery.sent = true;
          render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
      });
      return;
    }
    if (!state.session && state.confirmEmail) { main.innerHTML = renderConfirmEmail(); bindConfirmEmail(); return; }
    if (!state.session && state.existingEmail) { main.innerHTML = renderExistingEmail(); bindExistingEmail(); return; }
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
    else if (state.tab === "srs") { main.innerHTML = renderSrs(); bindSrsEvents(); bindGoEvents(); }
    else if (state.tab === "about") { main.innerHTML = renderAbout(); bindAboutEvents(); bindGoEvents(); }
    else if (state.tab === "pengerusi") {
      if (hasChairProfile()) { main.innerHTML = renderChairProfile(); bindGoEvents(); }
      else { state.tab = "about"; main.innerHTML = renderAbout(); bindAboutEvents(); bindGoEvents(); }
    }
    else if (state.tab === "garden") { main.innerHTML = renderGarden(); bindGardenEvents(); bindGoEvents(); }
    else if (state.tab === "legal") { main.innerHTML = renderLegal(); bindLegalEvents(); bindGoEvents(); }
    else if (state.tab === "polls") { main.innerHTML = renderPolls(); bindPollsEvents(); bindGoEvents(); }
    else if (state.tab === "bookings") { main.innerHTML = renderBookings(); bindBookingsEvents(); bindGoEvents(); }
    else if (state.tab === "welfare" && isCommittee()) { main.innerHTML = renderWelfare(); bindWelfareEvents(); bindGoEvents(); }
    else if (state.tab === "poster" && isCommittee()) { main.innerHTML = renderPoster(); bindPosterEvents(); bindGoEvents(); }
    else { main.innerHTML = renderHome(); bindHomeEvents(); }
  }

  function renderAuth() {
    const preKrt = defaultKrtId();
    const krtOptions = state.krts.map((k) =>
      '<option value="' + esc(k.id) + '"' + (k.id === preKrt ? " selected" : "") + '>' + esc(k.name) + (k.area ? " — " + esc(k.area) : "") + '</option>'
    ).join("");
    const isLogin = state.authMode === "login";
    const isPhone = state.authMethod !== "email";
    const methodBar = '<div class="chips" style="margin-bottom:12px">' +
      '<button type="button" class="chip ' + (isPhone ? "active" : "") + '" data-authmethod="phone">' + icon("phone", "ic-sm") + esc(L("No. Telefon", "Phone Number")) + '</button>' +
      '<button type="button" class="chip ' + (!isPhone ? "active" : "") + '" data-authmethod="email">' + esc(L("E-mel", "Email")) + '</button>' +
      '</div>';
    return '<div class="auth-wrap">' +
      '<div class="auth-hero"><span class="auth-logo-wrap"><img class="auth-logo" src="' + LOCKUP_SRC + '" alt="Logo Rukun Tetangga KRT Kg Sg Penchala" /></span>' +
      '<h1>' + esc(t("authHeroTitle")) + '</h1><p>' + esc(t("authHeroSub")) + '</p></div>' +
      '<div class="card auth-card">' +
      '<div class="seg-tabs">' +
      '<button type="button" class="seg-tab ' + (isLogin ? "active" : "") + '" data-authmode="login">' + esc(t("tabLogin")) + '</button>' +
      '<button type="button" class="seg-tab ' + (!isLogin ? "active" : "") + '" data-authmode="signup">' + esc(t("tabSignup")) + '</button>' +
      '</div>' +
      methodBar +
      (isLogin ? (
        '<h2 class="card-title">' + esc(t("loginTitle")) + '</h2>' +
        '<form id="loginForm">' +
        (isPhone
          ? '<div class="field"><label for="lPhone">' + esc(L("No. Telefon", "Phone Number")) + '</label><input id="lPhone" type="tel" required autocomplete="tel" placeholder="012-3456789" /></div>'
          : '<div class="field"><label for="lEmail">' + esc(t("email")) + '</label><input id="lEmail" type="email" required autocomplete="email" /></div>') +
        '<div class="field"><label for="lPass">' + esc(t("password")) + '</label><input id="lPass" type="password" required autocomplete="current-password" /></div>' +
        '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnLogin")) + '</button></form>' +
        (isPhone
          ? '<p class="muted small" style="text-align:center;margin-top:10px">' + esc(L("Lupa kata laluan? Hubungi AJK KRT untuk set semula kata laluan sementara.", "Forgot password? Contact your KRT committee to reset a temporary password.")) + '</p>'
          : '<div style="text-align:center;margin-top:8px"><button type="button" class="link-btn" id="forgotLink" style="background:none;border:none;color:var(--navy);font-weight:700;min-height:44px;cursor:pointer;text-decoration:underline">' + esc(L("Lupa kata laluan?", "Forgot password?")) + '</button></div>')
      ) : (
        '<h2 class="card-title">' + esc(t("signupTitle")) + '</h2>' +
        (isPhone ? '<p class="muted small" style="margin-top:-4px;margin-bottom:10px">' + esc(L("Daftar terus guna no. telefon — tiada SMS atau pengesahan e-mel diperlukan. AJK KRT akan sahkan keahlian anda.", "Register directly with your phone number — no SMS or email verification needed. KRT committee will approve your membership.")) + '</p>' : '') +
        '<form id="signupForm">' +
        '<div class="field"><label for="sKrt">' + esc(t("chooseKrt")) + '</label><select id="sKrt" required>' + krtOptions + '</select></div>' +
        '<div class="field"><label for="sName">' + esc(t("fullName")) + '</label><input id="sName" type="text" required autocomplete="name" /></div>' +
        '<div class="field"><label for="sUnit">' + esc(t("unitAddress")) + '</label><input id="sUnit" type="text" required placeholder="No. 12, Jalan Harmoni 2" /></div>' +
        '<div class="field"><label for="sPhone">' + esc(t("phone")) + '</label><input id="sPhone" type="tel" required autocomplete="tel" placeholder="012-3456789" /></div>' +
        (!isPhone ? '<div class="field"><label for="sEmail">' + esc(t("email")) + '</label><input id="sEmail" type="email" required autocomplete="email" /></div>' : '') +
        '<div class="field"><label for="sPass">' + esc(t("password")) + ' <span class="hint">(' + esc(t("passwordHint")) + ')</span></label><input id="sPass" type="password" required minlength="8" autocomplete="new-password" /></div>' +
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
    document.getElementById("forgotLink")?.addEventListener("click", () => {
      recovery.email = (document.getElementById("lEmail")?.value || "").trim();
      recovery.forgot = true; recovery.sent = false; render();
    });
    document.querySelectorAll("[data-authmode]").forEach((b) => {
      b.addEventListener("click", () => { state.authMode = b.dataset.authmode; render(); });
    });
    document.querySelectorAll("[data-authmethod]").forEach((b) => {
      b.addEventListener("click", () => { state.authMethod = b.dataset.authmethod; render(); });
    });
    document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        let loginEmail = "";
        if (state.authMethod !== "email") {
          const digits = normMyPhone(document.getElementById("lPhone").value);
          if (!digits) {
            showToast(L("Sila masukkan no. telefon Malaysia yang sah (cth. 012-3456789).", "Please enter a valid Malaysian phone number (e.g. 012-3456789)."), "error");
            btn.disabled = false;
            return;
          }
          loginEmail = phoneToSynthEmail(digits);
        } else {
          loginEmail = document.getElementById("lEmail").value.trim();
        }
        const { error } = await sb.auth.signInWithPassword({
          email: loginEmail,
          password: document.getElementById("lPass").value
        });
        if (error) throw error;
        await bootSession();
      } catch (err) {
        const msg = String(err.message || "");
        if (state.authMethod === "email" && (err.code === "email_not_confirmed" || /email not confirmed/i.test(msg))) {
          state.confirmEmail = document.getElementById("lEmail").value.trim();
          render();
          return;
        }
        const badCred = state.authMethod !== "email"
          ? L("No. telefon atau kata laluan tidak betul.", "Incorrect phone number or password.")
          : L("E-mel atau kata laluan tidak betul.", "Incorrect email or password.");
        showToast(t("errGeneric") + (/invalid login credentials/i.test(msg) ? badCred : msg), "error");
        btn.disabled = false;
      }
    });
    document.getElementById("signupForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const krtId = document.getElementById("sKrt").value;
      const fullName = document.getElementById("sName").value.trim();
      const unitAddress = document.getElementById("sUnit").value.trim();
      const phone = document.getElementById("sPhone").value.trim();
      const password = document.getElementById("sPass").value;
      const pdpa = document.getElementById("sPdpa").checked;
      const btn = e.target.querySelector("button[type=submit]");
      const passwordErr = newPasswordError(password);
      if (passwordErr) {
        showToast(passwordErr, "error");
        document.getElementById("sPass").focus();
        return;
      }
      btn.disabled = true;
      try {
        if (state.authMethod !== "email") {
          const digits = normMyPhone(phone);
          if (!digits) {
            showToast(L("Sila masukkan no. telefon Malaysia yang sah (cth. 012-3456789).", "Please enter a valid Malaysian phone number (e.g. 012-3456789)."), "error");
            btn.disabled = false;
            return;
          }
          const resp = await fetch(CFG.supabaseUrl + "/functions/v1/rt-phone-signup", {
            method: "POST",
            headers: { "Content-Type": "application/json", "apikey": CFG.supabaseKey },
            body: JSON.stringify({ krt_id: krtId, full_name: fullName, unit_address: unitAddress, phone, password, pdpa_consent: pdpa })
          });
          const resData = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            const weakMsg = weakPasswordMessage(resData);
            if (weakMsg) {
              showToast(weakMsg, "error");
              btn.disabled = false;
              document.getElementById("sPass")?.focus();
              return;
            }
            const signupErr = new Error(resData.error || L("Pendaftaran gagal.", "Registration failed."));
            signupErr.serverFailure = resp.status >= 500 || !resData.error || resData.error === "Pendaftaran gagal. Sila cuba lagi.";
            throw signupErr;
          }
          const { error: signInErr } = await sb.auth.signInWithPassword({ email: resData.email, password });
          if (signInErr) throw signInErr;
          showToast(L("Pendaftaran diterima! Menunggu pengesahan AJK.", "Registration received! Pending committee approval."), "ok");
          await bootSession();
          return;
        }
        const email = document.getElementById("sEmail").value.trim();
        const { data, error } = await sb.auth.signUp({
            email, password,
            options: { data: { rt_registration: { krtId, fullName, unitAddress, phone, pdpa } }, emailRedirectTo: appBaseUrl() }
          });
        if (error) throw error;
        if (data.session) {
          await rpc("rt_register_member", { p_krt_id: krtId, p_full_name: fullName, p_unit_address: unitAddress, p_phone: phone, p_pdpa_consent: pdpa });
          try { await sb.auth.updateUser({ data: { rt_registration: null } }); } catch (e2) {}
          await bootSession();
        } else {
          savePendingReg({ krtId, fullName, unitAddress, phone, pdpa, email });
          const existing = !!(data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0);
          state.existingEmail = existing ? email : "";
          state.confirmEmail = existing ? "" : email;
          state.authMode = "login";
          render();
          window.scrollTo({ top: 0, behavior: "instant" });
        }
      } catch (err) {
        const weakMsg = weakPasswordMessage(err);
        if (weakMsg) {
          showToast(weakMsg, "error");
          btn.disabled = false;
          return;
        }
        const msg = String((err && err.message) || "");
        const serverFailure = (err && (err.serverFailure || Number(err.status) >= 500 || ["25006", "53100", "57P03"].includes(err.code))) ||
          /read.only|database error|disk full|no space left|internal server error|service unavailable|failed to fetch|networkerror|load failed|Ralat pelayan/i.test(msg);
        if (serverFailure) {
          showToast(L("Pendaftaran tidak tersedia buat sementara waktu kerana sistem sedang mengalami masalah. Sila cuba lagi kemudian atau hubungi AJK KRT.", "Registration is temporarily unavailable because the system is experiencing a problem. Please try again later or contact the KRT committee."), "error");
        } else {
          showToast(t("errGeneric") + msg, "error");
        }
        btn.disabled = false;
      }
    });
  }

  function renderCompleteProfile() {
    const preKrt2 = (state.pendingProfile && state.pendingProfile.krtId) || defaultKrtId();
    const krtOptions = state.krts.map((k) => '<option value="' + esc(k.id) + '"' + (k.id === preKrt2 ? " selected" : "") + '>' + esc(k.name) + (k.area ? " — " + esc(k.area) : "") + '</option>').join("");
    const email = (state.session && state.session.user && state.session.user.email) || "";
    const account = '<div class="pending-info small" style="margin-bottom:14px;overflow-wrap:anywhere">' + esc(L("Anda log masuk sebagai", "You are signed in as")) + ' <strong>' + esc(email) + '</strong></div>';
    const exit = '<button type="button" class="btn btn-outline btn-full" id="completeRetry" style="margin-top:10px">' + icon("refresh","ic-sm") + esc(L("Semak semula keahlian", "Check membership again")) + '</button>' +
      '<button type="button" class="btn btn-outline btn-full" id="completeSignout" style="margin-top:10px">' + icon("logout","ic-sm") + esc(L("Log Keluar / Tukar Akaun", "Log Out / Switch Account")) + '</button>';
    if (state.membershipError) {
      return '<div class="card"><div class="eyebrow">RT Connect</div><h2 class="card-title" style="margin-top:4px">' + esc(L("Gagal memuatkan keahlian", "Could not load membership")) + '</h2>' + account +
        '<p class="muted">' + esc(state.membershipError) + '</p>' + exit + '</div>';
    }
    return '<div class="card"><div class="eyebrow">RT Connect</div><h2 class="card-title" style="margin-top:4px">' + esc(t("needProfile")) + '</h2>' + account +
      '<p class="muted small">' + esc(L("Akaun ini belum didaftarkan dalam mana-mana KRT. Jika anda sudah menjadi ahli, log keluar dan masuk dengan e-mel yang betul.", "This account is not registered with any KRT. If you are already a member, log out and sign in with the correct email.")) + '</p><form id="profileForm">' +
      '<div class="field"><label for="pKrt">' + esc(t("chooseKrt")) + '</label><select id="pKrt" required>' + krtOptions + '</select></div>' +
      '<div class="field"><label for="pName">' + esc(t("fullName")) + '</label><input id="pName" type="text" required value="' + esc((state.pendingProfile || {}).fullName || "") + '" /></div>' +
      '<div class="field"><label for="pUnit">' + esc(t("unitAddress")) + '</label><input id="pUnit" type="text" required value="' + esc((state.pendingProfile || {}).unitAddress || "") + '" /></div>' +
      '<div class="field"><label for="pPhone">' + esc(t("phone")) + '</label><input id="pPhone" type="tel" required value="' + esc((state.pendingProfile || {}).phone || "") + '" /></div>' +
      '<div class="checkbox-row"><input id="pPdpa" type="checkbox" required /><label for="pPdpa">' + esc(t("pdpaLabel")) + '</label></div>' +
      '<button type="submit" class="btn btn-cta btn-full">' + esc(t("btnSignup")) + '</button></form>' + exit + '</div>';
  }

  function bindCompleteProfileEvents() {
    document.getElementById("completeSignout")?.addEventListener("click", () => document.getElementById("signoutBtn").click());
    document.getElementById("completeRetry")?.addEventListener("click", () => bootSession());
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
        clearPendingReg(state.session?.user?.email);
        if (state.session?.user?.user_metadata?.rt_registration) {
          try { await sb.auth.updateUser({ data: { rt_registration: null } }); } catch (e3) {}
        }
        await bootSession();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
  }


  /* ---------- Reverse WhatsApp verification (free) ---------- */
  function waVerifyDigits(num) {
    let d = String(num || "").replace(/\D/g, "");
    if (d.startsWith("0")) d = "60" + d.slice(1);
    return d;
  }

  function waVerifyCard(m) {
    if (!m || !m.verify_code) return "";
    if (m.phone_verified) {
      return '<div class="note-box" style="margin-top:14px;text-align:left">' + icon("check", "ic-sm") + '<span><strong>' + esc(L("Nombor telefon anda telah disahkan.", "Your phone number has been verified.")) + '</strong></span></div>';
    }
    const krtNo = waVerifyDigits(m.verify_whatsapp);
    const msg = "Salam, saya " + (m.full_name || "") + " ingin mengesahkan pendaftaran RT Connect. Kod pengesahan: " + m.verify_code + ". No. telefon berdaftar: " + (m.phone || "") + ".";
    const btn = krtNo
      ? '<a class="btn btn-wa btn-full" id="waVerifyBtn" target="_blank" rel="noopener" href="https://wa.me/' + esc(krtNo) + '?text=' + encodeURIComponent(msg) + '" style="font-size:1.05rem;min-height:52px;font-weight:800">' + icon("message", "ic-sm") + esc(L("Sahkan melalui WhatsApp", "Verify via WhatsApp")) + '</a>'
      : '<p class="muted small">' + esc(L("Nombor WhatsApp KRT belum ditetapkan. Sila hubungi AJK KRT.", "The KRT WhatsApp number is not set yet. Please contact the KRT committee.")) + '</p>';
    return '<div class="card" id="waVerifyCard" style="margin-top:14px;text-align:left;border:2px solid #25D366">' +
      '<div class="row" style="justify-content:space-between;gap:8px"><strong>' + esc(L("Pengesahan Nombor Telefon", "Phone Number Verification")) + '</strong>' +
      '<span class="badge" style="background:#fef3c7;color:#92400e">' + esc(L("Belum disahkan", "Not verified")) + '</span></div>' +
      '<div style="text-align:center;margin:10px 0"><div class="muted small">' + esc(L("Kod pengesahan anda", "Your verification code")) + '</div>' +
      '<div style="font-size:1.8rem;font-weight:900;letter-spacing:0.08em">' + esc(m.verify_code) + '</div></div>' +
      btn +
      '<ol class="small muted" style="margin:10px 0 0;padding-left:18px;line-height:1.5">' +
      '<li>' + esc(L("Tekan butang di atas. WhatsApp akan dibuka dengan mesej yang telah diisi (kod, nama dan no. telefon anda).", "Tap the button above. WhatsApp opens with a prefilled message (your code, name and phone number).")) + '</li>' +
      '<li><strong>' + esc(L("Hantar mesej dari nombor telefon yang sama seperti yang anda daftarkan", "Send the message from the same phone number you registered with")) + '</strong> (' + esc(m.phone || "") + ').</li>' +
      '<li>' + esc(L("AJK KRT akan menyemak mesej WhatsApp dan mengesahkan nombor anda sebelum meluluskan keahlian.", "The KRT committee will check the WhatsApp message and verify your number before approving your membership.")) + '</li>' +
      '</ol></div>';
  }

  function renderPending() {
    const m = state.activeMembership;
    const isRej = m.status === "rejected";
    return '<div class="card status-center">' +
      '<div class="em-ico ' + (isRej ? "red" : "") + '">' + icon(isRej ? "ban" : "clock") + '</div>' +
      '<h2 class="card-title">' + esc(isRej ? t("rejectedTitle") : t("pendingTitle")) + '</h2>' +
      '<p class="muted">' + esc(isRej ? t("rejectedDesc") : t("pendingDesc")) + '</p>' +
      '<div class="pending-info small"><strong>' + esc(m.full_name) + '</strong><br/>' + esc(m.unit_address) + ' • ' + esc(m.phone) + '<br/>' + esc(m.krt_name) + '</div>' +
      (isRej ? "" : waVerifyCard(m)) +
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
      '<div class="greet-meta">' + (m.unit_address && m.unit_address.trim() !== "-" && m.role !== "platform_admin" ? '<span class="pill">' + icon("pin", "ic-sm") + esc(m.unit_address) + '</span>' : "") +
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
      '<button type="button" class="quick-tile" data-go="complaints" data-new-complaint="1"><span class="qi green">' + icon("plus") + '</span><span>' + esc(t("quickNewComplaint")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="notices"><span class="qi">' + icon("megaphone") + '</span><span>' + esc(t("quickNotices")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="biz"><span class="qi">' + icon("store") + '</span><span>' + esc(t("quickBiz")) + '</span></button>' +
      (isCommittee()
        ? '<button type="button" class="quick-tile" data-go="ajk" data-ajk-open="cases"><span class="qi">' + icon("shield") + '</span><span>' + esc(t("quickAjk")) + '</span></button>'
        : '<button type="button" class="quick-tile" data-go="profile"><span class="qi">' + icon("user") + '</span><span>' + esc(t("navProfile")) + '</span></button>') +
      '</div>' +

      (dash ? '<div class="mini-stats">' +
        '<button type="button" class="mini-stat" data-go="ajk" data-ajk-open="cases"><span class="ms-ico">' + icon("clipboard") + '</span><span><b>' + dash.complaints_pending + '</b><span>' + esc(t("statPendingComp")) + '</span></span></button>' +
        '<button type="button" class="mini-stat" data-go="ajk" data-ajk-open="members"><span class="ms-ico">' + icon("users") + '</span><span><b>' + dash.pending_residents + '</b><span>' + esc(t("statPendingRes")) + '</span></span></button>' +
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
      ).join("") + '</div>' : emptyState("clipboard", t("noComplaints"))) +
      communityTilesHtml() +
      contactCardHtml(b && b.krt);
  }

  function bindGoEvents() {
    document.querySelectorAll("[data-go]").forEach((el) => el.addEventListener("click", async () => {
      if (el.dataset.newComplaint) {
        await switchTab("complaints");
        if (state.tab === "complaints" && state.session) {
          state.showNewComplaint = true;
          const st = history.state;
          if (st && st.rt && st.epoch === navEpoch && st.index === navStack.length - 1 && !collapsingNav) {
            restoringNav = true;
            render();
            restoringNav = false;
            const r = currentRoute();
            navStack[navStack.length - 1] = r;
            writeHistory("replaceState", r, navStack.length - 1);
          } else render();
        }
        return;
      }
      if (el.dataset.ajkOpen) state.ajkSub = el.dataset.ajkOpen;
      if (el.dataset.from) state.srsFrom = el.dataset.from; else if (el.dataset.go === "srs") state.srsFrom = null; switchTab(el.dataset.go); }));
  }
  function bindHomeEvents() {
    document.getElementById("homeSosBanner")?.addEventListener("click", () => switchTab("sos"));
    bindGoEvents();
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
      btn.addEventListener("click", () => {
        state.ratingDraft[btn.dataset.cid] = Number(btn.dataset.star);
        document.querySelectorAll("[data-star]").forEach((el) => {
          if (el.dataset.cid === btn.dataset.cid) el.classList.toggle("active", Number(el.dataset.star) <= Number(btn.dataset.star));
        });
      });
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
      (function () {
        const kk = (state.bundle && state.bundle.krt) || {};
        const cc = Array.isArray(kk.complaint_contacts) ? kk.complaint_contacts.slice() : [];
        if (kk.contact_phone) cc.push({ name: kk.short_name || kk.name, phone: kk.contact_phone, label: t("pageContact") });
        if (!cc.length) return "";
        return '<div class="section-head"><span class="eyebrow">' + esc(t("krtComplaintLines")) + '</span></div><div class="card">' +
          cc.map((c) => '<div class="contact-row"><span class="avatar">' + initials(c.name || "KRT") + '</span><div class="ci"><strong>' + esc(c.name || "KRT") + '</strong><div class="muted small">' + esc(c.label || t("complaintLine")) + ' • ' + esc(c.phone) + '</div></div>' +
          '<div style="display:flex;gap:8px"><a class="icon-action" href="tel:' + esc(cleanTel(c.phone)) + '" aria-label="' + esc(t("callNow")) + '">' + icon("phone") + '</a><a class="icon-action wa" target="_blank" rel="noopener" href="https://wa.me/' + esc(cleanWa(c.phone)) + '" aria-label="WhatsApp">' + icon("message") + '</a></div></div>').join("") + '</div>';
      })() +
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
      (m.unit_address && m.unit_address.trim() !== "-" && m.role !== "platform_admin" ? '<div class="info-row"><span class="k">' + icon("pin", "ic-sm") + esc(t("unitAddress")) + '</span><span class="v">' + esc(m.unit_address) + '</span></div>' : "") +
      '<div class="info-row"><span class="k">' + icon("phone", "ic-sm") + esc(t("phone")).replace(/\s*\(.*\)$/, "") + '</span><span class="v">' + esc(m.phone) + '</span></div>' +
      (email && !isSynthEmail(email) ? '<div class="info-row"><span class="k">' + icon("user", "ic-sm") + esc(t("email")) + '</span><span class="v">' + esc(email) + '</span></div>' : "") +
      '</div>' +
      '<div class="section-head"><span class="eyebrow">' + esc(t("communitySection")) + '</span></div>' +
      '<div class="card flush">' +
      '<button type="button" class="list-action" data-go="srs"><span class="la-ico">' + icon("shieldCheck") + '</span><span class="la-txt">' + esc(t("srsTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" data-go="garden"><span class="la-ico green">' + icon("leaf") + '</span><span class="la-txt">' + esc(t("gardenTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" data-go="about"><span class="la-ico"><img src="' + LOGO_SRC + '" alt="" class="la-logo" /></span><span class="la-txt">' + esc(t("aboutKrt")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" data-go="polls"><span class="la-ico">' + icon("clipboard") + '</span><span class="la-txt">' + esc(L("Tinjauan Pendapat", "Opinion Survey")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" data-go="bookings"><span class="la-ico green">' + icon("calendar") + '</span><span class="la-txt">' + esc(L("Tempahan Dewan / Balai", "Hall / Facility Booking")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" data-go="legal"><span class="la-ico amber">' + icon("scale") + '</span><span class="la-txt">' + esc(t("legalTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '</div>' +
      contactCardHtml(krtInfo()) +
      '<div class="section-head"><span class="eyebrow">' + esc(t("settingsShort")) + '</span></div>' +
      '<div class="card flush">' +
      '<button type="button" class="list-action" id="pushToggleBtn"><span class="la-ico green">' + icon("megaphone") + '</span><span class="la-txt"><span id="pushBtnLabel">' + esc(L("Hidupkan notifikasi", "Enable notifications")) + '</span><span class="la-sub" id="pushStatus">' + esc(L("Notis KRT, status aduan & tugasan SRS", "KRT notices, complaint updates & SRS shifts")) + '</span></span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<div class="muted small" style="padding:8px 16px 12px;border-bottom:1px solid var(--border)">' + esc(L("Tip iPhone/iPad (iOS 16.4+): pasang app ke Skrin Utama dahulu (Share → Add to Home Screen) untuk terima notifikasi.", "iPhone/iPad tip (iOS 16.4+): install the app to Home Screen first (Share → Add to Home Screen) to receive notifications.")) + '</div>' +
      '<button type="button" class="list-action" id="profileSos"><span class="la-ico red">' + icon("siren") + '</span><span class="la-txt">' + esc(t("sosTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' +
      '<button type="button" class="list-action" id="profileLang"><span class="la-ico">' + icon("globe") + '</span><span class="la-txt">' + esc(t("lblLanguage")) + '</span><span class="muted small">' + esc(t("switchLang")) + '</span></button>' +
      (isCommittee() ? '<button type="button" class="list-action" data-go="ajk"><span class="la-ico">' + icon("shield") + '</span><span class="la-txt">' + esc(t("ajkTitle")) + '</span>' + icon("chevronRight", "ic-sm") + '</button><button type="button" class="list-action" data-go="welfare"><span class="la-ico amber">' + icon("users") + '</span><span class="la-txt">' + esc(L("Senarai Kebajikan (AJK)", "Welfare List (Committee)")) + '</span>' + icon("chevronRight", "ic-sm") + '</button>' : "") +
      '<button type="button" class="list-action danger" id="profileSignout"><span class="la-ico red">' + icon("logout") + '</span><span class="la-txt">' + esc(t("btnSignout")) + '</span></button>' +
      '</div>' +
      '<p class="muted small" style="text-align:center">RT Connect v' + esc(CFG.version || "1.0.0") + '</p>';
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function refreshPushUi() {
    const lbl = document.getElementById("pushBtnLabel");
    const st = document.getElementById("pushStatus");
    const btn = document.getElementById("pushToggleBtn");
    if (!lbl || !st || !btn) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      lbl.textContent = L("Notifikasi tidak disokong pelayar ini", "Notifications not supported in this browser");
      st.textContent = L("Guna Chrome/Edge atau pasang PWA di Skrin Utama", "Use Chrome/Edge or install PWA to Home Screen");
      btn.disabled = true;
      return;
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub && Notification.permission === "granted") {
        lbl.textContent = L("Notifikasi aktif (Tekan untuk matikan)", "Notifications enabled (Tap to turn off)");
        st.textContent = L("Aktif pada peranti ini", "Active on this device");
        btn.dataset.subscribed = "1";
      } else {
        lbl.textContent = L("Hidupkan notifikasi", "Enable notifications");
        st.textContent = Notification.permission === "denied"
          ? L("Notifikasi disekat dalam tetapan pelayar", "Notifications blocked in browser settings")
          : L("Notis KRT, status aduan & tugasan SRS", "KRT notices, complaint updates & SRS shifts");
        btn.dataset.subscribed = "0";
      }
    } catch (e) {}
  }

  async function togglePushSubscription() {
    const btn = document.getElementById("pushToggleBtn");
    if (!btn) return;
    btn.disabled = true;
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error(L("Pelayar tidak menyokong Web Push.", "Browser does not support Web Push."));
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        const ep = existing.endpoint;
        await existing.unsubscribe();
        await rpc("rt_delete_push_subscription", { p_endpoint: ep }).catch(() => {});
        showToast(L("Notifikasi dimatikan.", "Notifications turned off."), "ok");
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          throw new Error(L("Kebenaran notifikasi tidak dibenarkan.", "Notification permission not granted."));
        }
        if (!CFG.vapidPublicKey) throw new Error("VAPID key missing");
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(CFG.vapidPublicKey)
        });
        const j = sub.toJSON();
        await rpc("rt_save_push_subscription", {
          p_krt_id: state.activeMembership.krt_id,
          p_endpoint: sub.endpoint,
          p_p256dh: (j.keys && j.keys.p256dh) || "",
          p_auth: (j.keys && j.keys.auth) || "",
          p_user_agent: navigator.userAgent || ""
        });
        showToast(L("Notifikasi berjaya dihidupkan!", "Notifications enabled!"), "ok");
      }
    } catch (err) {
      showToast(t("errGeneric") + (err.message || String(err)), "error");
    } finally {
      btn.disabled = false;
      refreshPushUi();
    }
  }

  function bindProfileEvents() {
    document.getElementById("pushToggleBtn")?.addEventListener("click", togglePushSubscription);
    refreshPushUi();
    document.getElementById("profileSos")?.addEventListener("click", () => switchTab("sos"));
    document.getElementById("profileLang")?.addEventListener("click", () => document.getElementById("langToggle").click());
    document.getElementById("profileSignout")?.addEventListener("click", () => document.getElementById("signoutBtn").click());
    bindGoEvents();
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
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await rpc("rt_create_business", {
          p_krt_id: state.activeMembership.krt_id, p_name: document.getElementById("bName").value.trim(),
          p_category: document.getElementById("bCat").value, p_description: document.getElementById("bDesc").value.trim(),
          p_phone: document.getElementById("bPhone").value.trim(), p_whatsapp: document.getElementById("bWa").value.trim() || null,
          p_promo: document.getElementById("bPromo").value.trim() || null, p_unit_location: document.getElementById("bUnit").value.trim() || null
        });
        showToast(t("savedOk"), "ok"); state.showNewBiz = false; await loadTabData("biz"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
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
      [["cases", t("ajkTabCases")], ["members", t("ajkTabMembers")], ["log", L("Log Aktiviti", "Activity Log")], ["biz", t("ajkTabBiz")], ["report", t("ajkTabReport")], ["settings", t("ajkTabSettings")]].map(([id, lbl]) =>
        '<button type="button" class="seg-tab ' + (state.ajkSub === id ? "active" : "") + '" data-ajksub="' + id + '">' + esc(lbl) + '</button>'
      ).join("") + '</div>' +
      (state.ajkSub === "cases" ? renderAjkCases() : "") +
      (state.ajkSub === "members" ? renderAjkMembers() : "") +
      (state.ajkSub === "log" ? renderAjkLog() : "") +
      (state.ajkSub === "biz" ? renderAjkBiz() : "") +
      (state.ajkSub === "report" ? renderAjkReport() : "") +
      (state.ajkSub === "settings" ? (
        '<div class="card"><h3 class="card-title">' + esc(t("settingsPoliceTitle")) + '</h3><form id="policeForm">' +
        '<div class="field"><label for="polName">' + esc(t("policeName")) + '</label><input id="polName" type="text" required value="' + esc(krt.emergency_police_name || "") + '" /></div>' +
        '<div class="field"><label for="polPhone">' + esc(t("policePhone")) + '</label><input id="polPhone" type="tel" required value="' + esc(krt.emergency_police_phone || "") + '" /></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button></form></div>' +
        krtProfileFormHtml(krt)
      ) : "");
  }

  function renderAjkCases() {
    const list = state.allComplaints.filter((c) => state.caseFilter === "all" || c.status === state.caseFilter);
    return '<div class="chips">' + ["all", ...STATUS_ORDER].map((s) =>
      '<button type="button" class="chip ' + (state.caseFilter === s ? "active" : "") + '" data-cfilter="' + s + '">' + esc(s === "all" ? t("kindAll") : t("st_" + s)) + '</button>'
    ).join("") + '</div>' + (list.length ? list.map((c) => renderComplaintCard(c, true)).join("") : emptyState("clipboard", t("noCases")));
  }

  function memberNotifyPhone(raw) {
    const value = String(raw == null ? "" : raw).trim();
    if (!value || !/^[+0-9\s().-]+$/.test(value)) return null;
    let d = value.replace(/[^0-9]/g, "");
    if (d.startsWith("00")) d = d.slice(2);
    if (/^1[0-9]{7,9}$/.test(d) && !value.startsWith("+")) d = "60" + d;
    if (!d) return null;
    return normMyPhone(d);
  }

  function memberNotifyInfo(m) {
    if (!m || (m.status !== "approved" && m.status !== "rejected")) return null;
    const phone = memberNotifyPhone(m.phone);
    if (!phone) return null;
    const active = state.activeMembership || {};
    const bundled = state.bundle && state.bundle.krt;
    const krt = bundled && (!m.krt_id || bundled.id === m.krt_id) ? bundled : {};
    const krtName = krt.name || active.krt_name || "KRT Kampung Sungai Penchala";
    const signature = "AJK " + krtName;
    const krtContact = String(krt.contact_phone || "").trim();
    const contact = krtContact && /[0-9]/.test(krtContact) ? krtContact : "+60 12-379 2774";
    const reason = String(m.rejection_reason || m.reject_reason || m.rejected_reason || "").trim();
    const values = {
      name: m.full_name || "",
      krt: krtName,
      link: "https://mpflemedia-ux.github.io/rt-connect/",
      contact: contact,
      signature: signature,
      reason: reason ? "\n" + t("waNotifyReason").replace("{reason}", () => reason) : ""
    };
    const template = t(m.status === "approved" ? "waNotifyApprovedMsg" : "waNotifyRejectedMsg");
    const message = template.replace(/\{(name|krt|link|contact|signature|reason)\}/g, (_, key) => values[key]);
    return { phone: phone, message: message, url: "https://wa.me/" + phone + "?text=" + encodeURIComponent(message) };
  }

  function renderMemberNotifyDialog() {
    const existing = document.getElementById("memberNotifyDialog");
    const m = state.memberNotifyPrompt;
    const visible = m && state.session && state.tab === "ajk" && state.ajkSub === "members" &&
      state.activeMembership && state.activeMembership.status === "approved" && isCommittee() &&
      (!m.krt_id || m.krt_id === state.activeMembership.krt_id);
    const info = visible ? memberNotifyInfo(m) : null;
    if (!info) {
      state.memberNotifyPrompt = null;
      if (existing) existing.remove();
      return;
    }
    const html =
      '<h2 id="memberNotifyTitle" class="card-title">' + esc(t(m.status === "approved" ? "waNotifyApprovedTitle" : "waNotifyRejectedTitle")) + '</h2>' +
      '<p class="muted small">' + esc(t("waNotifyHint")) + '</p>' +
      '<p class="small member-notify-to"><strong>' + esc(m.full_name) + '</strong> • +' + esc(info.phone) + '</p>' +
      '<div class="member-notify-preview">' + esc(info.message) + '</div>' +
      '<div class="member-notify-actions"><a class="btn btn-cta btn-full" id="memberNotifySend" target="_blank" rel="noopener" href="' + esc(info.url) + '">' + icon("message", "ic-sm") + esc(t("waNotifyButton")) + '</a>' +
      '<button type="button" class="btn btn-outline btn-full" id="memberNotifyClose">' + esc(t("waNotifyLater")) + '</button></div>';
    if (existing && existing.dataset.content === html) return;
    if (existing) existing.remove();
    const dialog = document.createElement("dialog");
    dialog.id = "memberNotifyDialog";
    dialog.className = "member-notify-dialog no-print";
    dialog.dataset.content = html;
    dialog.setAttribute("aria-labelledby", "memberNotifyTitle");
    dialog.innerHTML = html;
    document.body.appendChild(dialog);
    const close = () => { state.memberNotifyPrompt = null; dialog.remove(); };
    dialog.querySelector("#memberNotifySend").addEventListener("click", () => logMemberNotify(m.id));
    dialog.querySelector("#memberNotifyClose").addEventListener("click", close);
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) close(); });
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  const MEMBER_FILTERS = ["all", "pending", "approved", "rejected", "unverified", "srs"];

  function memberFilterLabel(f) {
    return { all: t("kindAll"), pending: t("pendingShort"), approved: t("approvedShort"), rejected: t("rejectedShort"),
      unverified: L("Belum disahkan", "Not verified"), srs: "SRS" }[f] || f;
  }

  function memberMatchesFilter(m, f) {
    if (f === "all") return true;
    if (f === "unverified") return !m.phone_verified;
    if (f === "srs") return !!m.is_srs;
    return m.status === f;
  }

  function memberMatchesSearch(m, q) {
    q = String(q || "").trim().toLowerCase();
    if (!q) return true;
    const hay = [m.full_name, m.phone, m.unit_address, m.verify_code].map((x) => String(x || "").toLowerCase());
    if (hay.some((h) => h.includes(q))) return true;
    const digits = q.replace(/[^0-9]/g, "");
    if (digits.length >= 3) {
      const ph = String(m.phone || "").replace(/[^0-9]/g, "");
      const local = digits.startsWith("60") ? "0" + digits.slice(2) : digits;
      if (ph.includes(digits) || ph.includes(local) || ("0" + ph.replace(/^60/, "")).includes(local)) return true;
    }
    return false;
  }

  function currentMemberFilter() {
    if (state.memberFilter && MEMBER_FILTERS.includes(state.memberFilter)) return state.memberFilter;
    return (state.members || []).some((m) => m.status === "pending") ? "pending" : "all";
  }

  function filteredMembers() {
    const f = currentMemberFilter();
    return (state.members || []).filter((m) => memberMatchesFilter(m, f) && memberMatchesSearch(m, state.memberSearch));
  }

  function memberToolsHtml() {
    const all = state.members || [];
    const cur = currentMemberFilter();
    return '<div class="member-tools">' +
      '<label class="sr-only" for="memberSearch">' + esc(L("Cari penduduk", "Search residents")) + '</label>' +
      '<input type="search" id="memberSearch" class="member-search" autocomplete="off" placeholder="' + esc(L("Cari nama, telefon, alamat atau kod RT-xxxxxx", "Search name, phone, address or code RT-xxxxxx")) + '" value="' + esc(state.memberSearch || "") + '" />' +
      '<div class="chips member-chips" role="group" aria-label="' + esc(L("Tapis penduduk", "Filter residents")) + '">' +
      MEMBER_FILTERS.map((f) => {
        const n = all.filter((m) => memberMatchesFilter(m, f)).length;
        return '<button type="button" class="chip ' + (cur === f ? "active" : "") + '" data-mfilter="' + f + '" aria-pressed="' + (cur === f) + '">' + esc(memberFilterLabel(f)) + ' <span class="chip-count">' + n + '</span></button>';
      }).join("") + '</div>' +
      '<div class="muted small member-shown" id="memberShownCount"></div></div>';
  }

  function memberListHtml() {
    const list = filteredMembers();
    if (!state.members.length) return emptyState("users", t("noMembers"));
    if (!list.length) return emptyState("users", L("Tiada penduduk yang sepadan.", "No matching residents."));
    return renderMemberCards(list);
  }

  function refreshMemberList() {
    const box = document.getElementById("memberList");
    if (!box) return;
    box.innerHTML = memberListHtml();
    const cnt = document.getElementById("memberShownCount");
    if (cnt) cnt.textContent = L("Dipaparkan: ", "Showing: ") + filteredMembers().length + " / " + state.members.length;
    const cur = currentMemberFilter();
    document.querySelectorAll("[data-mfilter]").forEach((b) => {
      const on = b.dataset.mfilter === cur;
      b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on));
    });
    bindMemberCardEvents();
    renderMemberNotifyDialog();
  }

  function canDeleteMembers() {
    const m = state.activeMembership;
    return !!(m && m.status === "approved" && (m.role === "pengerusi" || m.role === "platform_admin"));
  }

  function renderAjkMembers() {
    return memberToolsHtml() + '<div id="memberList">' + memberListHtml() + '</div>';
  }

  function renderMemberCards(list) {
    if (!list.length) return emptyState("users", t("noMembers"));
    const viewerIsAdmin = (state.memberships || []).some((x) => x.role === "platform_admin" && x.status === "approved");
    const viewerId = state.session?.user?.id;
    const isProtectedMember = (m) => !!m && m.role === "platform_admin" && !(viewerIsAdmin && m.user_id === viewerId);
    return list.map((m) => {
    if (isProtectedMember(m)) {
      return '<div class="card" data-member-card="' + esc(m.id) + '"><div class="biz-head"><span class="avatar">' + initials(m.full_name) + '</span><div style="flex:1;min-width:0"><div class="row" style="flex-wrap:wrap;gap:6px"><strong>' + esc(m.full_name) + '</strong>' + memberStatusBadge(m.status) + '</div>' +
        '<div style="margin-top:8px"><span class="badge badge-primary" style="display:inline-flex;align-items:center;gap:5px"><svg class="ic ic-sm" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' + esc(L("Admin Platform — dilindungi", "Platform Admin — protected")) + '</span></div>' +
        '<div class="muted small" style="margin-top:6px">' + esc(L("Hanya pemilik akaun ini boleh mengubahnya.", "Only the owner of this account can change it.")) + '</div>' +
        '</div></div></div>';
    }
    const notify = memberNotifyInfo(m);
    return '<div class="card" data-member-card="' + esc(m.id) + '"><div class="biz-head"><span class="avatar">' + initials(m.full_name) + '</span><div style="flex:1;min-width:0"><div class="row"><strong>' + esc(m.full_name) + '</strong>' + memberStatusBadge(m.status) + '</div>' +
      '<div class="muted small">' + esc(m.unit_address) + ' • ' + esc(m.phone) + '</div>' +
      '<div class="row small" style="gap:6px;flex-wrap:wrap;margin-top:4px">' +
      (m.verify_code ? '<span class="pill">' + esc(L("Kod: ", "Code: ")) + '<strong>' + esc(m.verify_code) + '</strong></span>' : "") +
      '<span class="pill">' + icon("phone", "ic-sm") + esc(L("Berdaftar: ", "Registered: ")) + esc(m.phone || "-") + '</span>' +
      (m.is_phone_user ? '<span class="pill">' + esc(L("Daftar guna telefon", "Phone signup")) + '</span>' : "") +
      (m.phone_verified ? '<span class="badge" style="background:#dcfce7;color:#166534">✓ ' + esc(L("Nombor disahkan", "Number verified")) + '</span>' : '<span class="badge" style="background:#fef3c7;color:#92400e">' + esc(L("Belum disahkan", "Not verified")) + '</span>') +
      '</div></div></div>' +
      (m.status === "pending" ? '<label class="checkbox-row" style="margin-top:10px"><input type="checkbox" data-m-verify="' + esc(m.id) + '" ' + (m.phone_verified ? "checked" : "") + ' /><span>' + esc(L("Nombor disahkan (WhatsApp diterima)", "Number verified (WhatsApp received)")) + '</span></label>' : "") +
      '<div class="field" style="margin-top:12px;margin-bottom:4px"><label class="small" for="m-role-' + esc(m.id) + '">' + esc(t("lblRole")) + '</label><select id="m-role-' + esc(m.id) + '" ' + (m.role === "platform_admin" ? "disabled" : "") + '>' +
      (m.role === "platform_admin" ? ["platform_admin"] : ROLES).map((r) => '<option value="' + r + '" ' + (m.role === r ? "selected" : "") + '>' + esc(t("role_" + r)) + '</option>').join("") +
      '</select></div>' +
      (m.status === "approved" ? '<label class="checkbox-row srs-toggle"><input type="checkbox" data-m-srs="' + esc(m.id) + '" ' + (m.is_srs ? "checked" : "") + ' /><span>' + esc(t("srsMemberFlag")) + '</span></label>' : "") +
      '<div class="btn-row">' +
      (m.status !== "approved" ? '<button type="button" class="btn btn-ok btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">' + icon("check", "ic-sm") + esc(t("btnApprove")) + '</button>' : '<button type="button" class="btn btn-primary btn-sm" data-m-act="approved" data-mid="' + esc(m.id) + '">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button>') +
      (m.status !== "rejected" && m.role !== "platform_admin" ? '<button type="button" class="btn btn-danger btn-sm" data-m-act="rejected" data-mid="' + esc(m.id) + '">' + icon("x", "ic-sm") + esc(t("btnReject")) + '</button>' : "") +
      (m.is_phone_user ? '<button type="button" class="btn btn-outline btn-sm" data-m-reset="' + esc(m.id) + '">' + icon("refresh", "ic-sm") + esc(L("Set Semula Kata Laluan", "Reset Password")) + '</button>' : "") +
      '</div>' +
      (state.resetResult && state.resetResult.id === m.id ? '<div class="note-box" style="margin-top:10px;flex-direction:column;align-items:flex-start;gap:6px"><div><strong>' + esc(L("Kata laluan sementara (dipapar sekali):", "Temporary password (shown once):")) + '</strong> <code style="font-size:1.05rem;font-weight:800;letter-spacing:0.06em;padding:2px 6px;background:#fff;border-radius:6px">' + esc(state.resetResult.pw) + '</code></div><button type="button" class="btn btn-primary btn-sm" data-copy-pw="' + esc(state.resetResult.pw) + '">' + esc(L("Salin Kata Laluan", "Copy Password")) + '</button></div>' : "") +
      (canDeleteMembers() && m.role !== "platform_admin" && m.user_id !== viewerId ? '<div class="btn-row"><button type="button" class="btn btn-danger btn-sm member-delete-btn" data-m-delete="' + esc(m.id) + '">' + icon("trash", "ic-sm") + esc(L("Padam Ahli", "Delete Member")) + '</button></div>' : "") +
      (notify ? '<div class="btn-row"><a class="btn btn-wa btn-sm member-notify-resend" data-m-notify="' + esc(m.id) + '" target="_blank" rel="noopener" href="' + esc(notify.url) + '">' + icon("message", "ic-sm") + esc(t("waNotifyButton")) + '</a></div>' : "") +
      '</div>';
    }).join("");
  }

  function canManageMemberCard(mid) {
    const m = (state.members || []).find((x) => x.id === mid);
    if (!m || m.role !== "platform_admin") return true;
    const own = m.user_id === state.session?.user?.id &&
      (state.memberships || []).some((x) => x.role === "platform_admin" && x.status === "approved");
    if (!own) showToast(L("Admin Platform — dilindungi", "Platform Admin — protected"), "error");
    return own;
  }

  function auditActionLabel(a) {
    return {
      approve: L("Lulus", "Approved"), reject: L("Tolak", "Rejected"), status_change: L("Tukar status", "Status changed"),
      role_change: L("Tukar peranan", "Role changed"), srs_on: L("SRS: ditanda", "SRS: marked"), srs_off: L("SRS: dibuang", "SRS: removed"),
      phone_verified: L("Nombor disahkan", "Number verified"), phone_unverified: L("Pengesahan nombor dibatal", "Verification removed"),
      password_reset: L("Set semula kata laluan", "Password reset"), whatsapp_notify: L("Maklum WhatsApp", "WhatsApp notify"),
      delete: L("Padam ahli", "Member deleted")
    }[a] || a;
  }

  function fmtMyt(iso) {
    try {
      return new Date(iso).toLocaleString(state.lang === "en" ? "en-MY" : "ms-MY", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) + " MYT";
    } catch (e) { return String(iso || ""); }
  }

  function auditDetailText(l) {
    const d = l.details || {};
    const parts = [];
    if (l.action === "role_change" && d.from) parts.push(t("role_" + d.from) + " → " + t("role_" + d.to));
    if (l.action === "status_change" && d.from) parts.push(d.from + " → " + d.to);
    if (l.action === "delete") {
      if (d.phone) parts.push(L("Telefon: ", "Phone: ") + d.phone);
      if (d.unit_address) parts.push(d.unit_address);
    }
    return parts.join(" • ");
  }

  function renderAjkLog() {
    const filters = [["all", t("kindAll")], ["approve", L("Lulus", "Approved")], ["reject", L("Tolak", "Rejected")], ["role_change", L("Tukar peranan", "Role changed")],
      ["srs", "SRS"], ["phone", L("Pengesahan nombor", "Number verification")], ["password_reset", L("Set semula kata laluan", "Password reset")],
      ["whatsapp_notify", "WhatsApp"], ["delete", L("Padam", "Deleted")]];
    const f = state.auditFilter || "all";
    const rows = (state.auditLog || []).filter((l) => f === "all" || (f === "srs" ? ["srs_on", "srs_off"].includes(l.action) : f === "phone" ? ["phone_verified", "phone_unverified"].includes(l.action) : l.action === f));
    return '<div class="card audit-head"><h3 class="card-title">' + esc(L("Log Aktiviti AJK", "AJK Activity Log")) + '</h3>' +
      '<p class="muted small" style="margin:0">' + esc(L("Rekod siapa meluluskan, menolak, menukar atau memadam ahli. Log ini tidak boleh diubah atau dipadam.", "Record of who approved, rejected, changed or deleted members. This log cannot be edited or deleted.")) + '</p></div>' +
      '<div class="chips member-chips">' + filters.map(([id, lbl]) => '<button type="button" class="chip ' + (f === id ? "active" : "") + '" data-auditfilter="' + id + '">' + esc(lbl) + '</button>').join("") + '</div>' +
      (rows.length ? rows.map((l) => {
        const det = auditDetailText(l);
        return '<div class="card audit-row" data-audit-action="' + esc(l.action) + '"><div class="row" style="flex-wrap:wrap;gap:6px"><span class="badge ' + (l.action === "delete" || l.action === "reject" ? "badge-danger" : l.action === "approve" ? "badge-ok" : "badge-neutral") + ' badge-nodot">' + esc(auditActionLabel(l.action)) + '</span><strong>' + esc(l.target_name || "-") + '</strong></div>' +
          '<div class="small" style="margin-top:6px">' + esc(L("Oleh: ", "By: ")) + esc(l.actor_name || L("Sistem", "System")) + '</div>' +
          (det ? '<div class="muted small">' + esc(det) + '</div>' : "") +
          '<div class="muted small">' + esc(fmtMyt(l.created_at)) + '</div></div>';
      }).join("") : emptyState("clipboard", L("Tiada rekod aktiviti.", "No activity records.")));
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


  function logMemberNotify(mid) {
    if (!mid) return;
    rpc("rt_log_member_notify", { p_member_id: mid }).catch(() => {});
  }

  function openDeleteMemberDialog(mid) {
    const m = (state.members || []).find((x) => x.id === mid);
    if (!m || !canDeleteMembers() || m.role === "platform_admin") return;
    document.getElementById("memberDeleteDialog")?.remove();
    const dialog = document.createElement("dialog");
    dialog.id = "memberDeleteDialog";
    dialog.className = "member-notify-dialog member-delete-dialog no-print";
    dialog.setAttribute("aria-labelledby", "memberDeleteTitle");
    dialog.innerHTML =
      '<h2 id="memberDeleteTitle" class="card-title">' + esc(L("Padam Ahli", "Delete Member")) + '</h2>' +
      '<p>' + esc(L("Anda pasti mahu memadam ", "Are you sure you want to delete ")) + '<strong>' + esc(m.full_name) + '</strong>' + esc(m.phone && m.phone !== "-" ? " (" + m.phone + ")" : "") + '?</p>' +
      '<p class="muted small">' + esc(L("Data penduduk ini dalam RT Connect (aduan, RSVP, jawapan tinjauan, tempahan, SRS) akan dipadam. Tindakan ini tidak boleh dibatalkan.", "This resident's RT Connect data (complaints, RSVPs, poll answers, bookings, SRS) will be deleted. This action cannot be undone.")) + '</p>' +
      '<div class="member-notify-actions"><button type="button" class="btn btn-danger btn-full" id="memberDeleteConfirm">' + esc(L("Ya, Padam Ahli", "Yes, Delete Member")) + '</button>' +
      '<button type="button" class="btn btn-outline btn-full" id="memberDeleteCancel">' + esc(L("Batal", "Cancel")) + '</button></div>';
    document.body.appendChild(dialog);
    const close = () => dialog.remove();
    dialog.querySelector("#memberDeleteCancel").addEventListener("click", close);
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) close(); });
    dialog.querySelector("#memberDeleteConfirm").addEventListener("click", async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const token = state.session && state.session.access_token;
        const resp = await fetch(CFG.supabaseUrl + "/functions/v1/rt-reset-phone-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", "apikey": CFG.supabaseKey, "Authorization": "Bearer " + token },
          body: JSON.stringify({ action: "delete_member", member_id: mid })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || L("Gagal memadam ahli.", "Failed to delete member."));
        close();
        if (state.memberNotifyPrompt && state.memberNotifyPrompt.id === mid) state.memberNotifyPrompt = null;
        showToast(L("Ahli dipadam: ", "Member deleted: ") + m.full_name, "ok");
        await loadTabData("ajk"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function bindMemberCardEvents() {
    document.querySelectorAll("[data-m-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mid = btn.dataset.mid;
        if (!canManageMemberCard(mid)) return;
        let override = false;
        try {
          const mem = (state.members || []).find((x) => x.id === mid);
          if (btn.dataset.mAct === "approved" && mem && mem.status !== "approved" && !mem.phone_verified) {
            const isAdmin = state.activeMembership && state.activeMembership.role === "platform_admin";
            if (mem.is_phone_user && !isAdmin) {
              alert(L("Nombor telefon ahli ini belum disahkan melalui WhatsApp. Pendaftaran guna telefon tidak boleh diluluskan sehingga \"Nombor disahkan (WhatsApp diterima)\" ditanda.", "This member's phone number is not verified via WhatsApp yet. Phone signups cannot be approved until \"Number verified (WhatsApp received)\" is ticked."));
              return;
            }
            const msg = mem.is_phone_user
              ? L("Nombor telefon belum disahkan melalui WhatsApp. Anda platform admin — teruskan luluskan sebagai pengecualian?", "Phone number not verified via WhatsApp. You are platform admin — approve anyway as an override?")
              : L("Nombor telefon ahli ini belum disahkan melalui WhatsApp. Teruskan luluskan?", "This member's phone number is not verified via WhatsApp. Approve anyway?");
            if (!confirm(msg)) return;
            override = mem.is_phone_user && isAdmin;
          }
          const nextStatus = btn.dataset.mAct;
          const reviewed = await rpc("rt_review_member", { p_member_id: mid, p_status: nextStatus, p_role: document.getElementById("m-role-" + mid)?.value || null, p_override_unverified: override });
          showToast(t("savedOk"), "ok"); await loadTabData("ajk");
          state.memberNotifyPrompt = null;
          if (mem && mem.status !== nextStatus && (nextStatus === "approved" || nextStatus === "rejected")) {
            const current = (state.members || []).find((x) => x.id === mid);
            const saved = reviewed && typeof reviewed === "object" && reviewed.id === mid ? reviewed : {};
            const updated = Object.assign({}, mem, current || {}, saved, { status: nextStatus });
            if (memberNotifyInfo(updated)) state.memberNotifyPrompt = updated;
          }
          render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      });
    });
    document.querySelectorAll("[data-m-verify]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        if (!canManageMemberCard(cb.dataset.mVerify)) { cb.checked = !cb.checked; return; }
        cb.disabled = true;
        try {
          await rpc("rt_set_phone_verified", { p_member_id: cb.dataset.mVerify, p_verified: cb.checked });
          showToast(cb.checked ? L("Nombor ditanda disahkan.", "Number marked as verified.") : L("Pengesahan nombor dibatalkan.", "Number verification removed."), "ok");
          await loadTabData("ajk"); render();
        } catch (err) { showToast(t("errGeneric") + err.message, "error"); cb.disabled = false; cb.checked = !cb.checked; }
      });
    });
    document.querySelectorAll("[data-m-reset]").forEach((btn) => btn.addEventListener("click", async () => {
      if (!canManageMemberCard(btn.dataset.mReset)) return;
      if (!confirm(L("Set semula kata laluan sementara untuk penduduk ini?", "Reset a temporary password for this resident?"))) return;
      btn.disabled = true;
      try {
        const token = state.session && state.session.access_token;
        const resp = await fetch(CFG.supabaseUrl + "/functions/v1/rt-reset-phone-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", "apikey": CFG.supabaseKey, "Authorization": "Bearer " + token },
          body: JSON.stringify({ member_id: btn.dataset.mReset })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          const resetWeak = weakPasswordMessage(data);
          if (resetWeak) { showToast(resetWeak, "error"); btn.disabled = false; return; }
          throw new Error(data.error || L("Gagal set semula.", "Reset failed."));
        }
        state.resetResult = { id: btn.dataset.mReset, pw: data.temp_password };
        showToast(L("Kata laluan sementara dijana.", "Temporary password generated."), "ok");
        render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    }));
    document.querySelectorAll("[data-copy-pw]").forEach((btn) => btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(btn.dataset.copyPw); showToast(L("Disalin!", "Copied!"), "ok"); }
      catch (e) { showToast(btn.dataset.copyPw, "ok"); }
    }));
    document.querySelectorAll("[data-m-srs]").forEach((cb) => cb.addEventListener("change", async () => {
      if (!canManageMemberCard(cb.dataset.mSrs)) { cb.checked = !cb.checked; return; }
      try { await rpc("rt_set_member_srs", { p_member_id: cb.dataset.mSrs, p_is_srs: cb.checked }); showToast(t("savedOk"), "ok"); }
      catch (err) { showToast(t("errGeneric") + err.message, "error"); cb.checked = !cb.checked; }
    }));
    document.querySelectorAll("[data-m-delete]").forEach((btn) => btn.addEventListener("click", () => openDeleteMemberDialog(btn.dataset.mDelete)));
    document.querySelectorAll("[data-m-notify]").forEach((a) => a.addEventListener("click", () => logMemberNotify(a.dataset.mNotify)));
    const mcnt = document.getElementById("memberShownCount");
    if (mcnt) mcnt.textContent = L("Dipaparkan: ", "Showing: ") + filteredMembers().length + " / " + state.members.length;
  }

  function bindAjkEvents() {
    document.getElementById("memberSearch")?.addEventListener("input", (e) => { state.memberSearch = e.target.value; refreshMemberList(); });
    document.querySelectorAll("[data-mfilter]").forEach((b) => b.addEventListener("click", () => { state.memberFilter = b.dataset.mfilter; refreshMemberList(); }));
    document.querySelectorAll("[data-auditfilter]").forEach((b) => b.addEventListener("click", () => { state.auditFilter = b.dataset.auditfilter; render(); }));
    document.querySelectorAll("[data-ajksub]").forEach((b) => b.addEventListener("click", async () => {
      const sub = b.dataset.ajksub;
      state.ajkSub = sub;
      document.querySelectorAll("[data-ajksub]").forEach((el) => el.classList.toggle("active", el === b));
      b.setAttribute("aria-busy", "true");
      await loadTabData("ajk");
      if (state.tab === "ajk" && state.ajkSub === sub && state.session) render();
    }));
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
    document.getElementById("verifyWaForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await rpc("rt_set_verify_whatsapp", { p_krt_id: state.activeMembership.krt_id, p_verify_whatsapp: document.getElementById("vwNumber").value.trim() });
        showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render();
      } catch (err) { showToast(t("errGeneric") + (/invalid/i.test(err.message) ? L("No. telefon Malaysia tidak sah.", "Invalid Malaysian phone number.") : err.message), "error"); btn.disabled = false; }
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
      const a = document.createElement("a"); document.body.appendChild(a); setTimeout(() => a.remove(), 30000); a.href = url;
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
    bindMemberCardEvents();
    bindKrtProfileEvents();
    bindGoEvents();
    bindPhotoButtons();
  }


  /* ================= Round 3: Penchala branding + SRS + Tentang + D'Kebun + Info Undang-undang ================= */
  const PENCHALA_ID = "5022cc75-bb39-4351-86e1-7c805f71ec3a";
  const LOGO_SRC = "icons/logo-rt.png";
  const LOCKUP_SRC = "icons/logo-rt-lockup.png";

  Object.assign(ICONS, {
    shieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    facebook: '<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
    scale: '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
    qr: '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
    printer: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
    award: '<path d="m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526"/><circle cx="12" cy="8" r="6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    logIn: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" x2="3" y1="12" y2="12"/>',
    logOut: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
  });

  Object.assign(state, {
    srs: null, about: null, garden: null, legal: null, polls: null, bookings: null, welfare: null,
    pollEdit: null, pollForm: false, facEdit: null, facForm: false, bookForm: false,
    welfareEdit: null, welfareForm: false, welfareFilter: "all", welfareLogFor: null,
    srsEdit: null, srsForm: false, ajkEdit: null, ajkForm: false, gardenEdit: null, gardenForm: false, legalEdit: null, legalForm: false,
    deepLink: null
  });

  function krtInfo() {
    const b = state.bundle;
    if (b && b.krt && state.activeMembership && b.krt.id === state.activeMembership.krt_id) return b.krt;
    return null;
  }
  function fmtDay(d) {
    if (!d) return "";
    try { return new Date(d + "T00:00:00+08:00").toLocaleDateString(state.lang === "ms" ? "ms-MY" : "en-MY", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "2-digit", month: "short", year: "numeric" }); }
    catch (e) { return d; }
  }
  function fmtTime(tm) { return tm ? String(tm).slice(0, 5) : ""; }
  function fmtTimeIso(iso) {
    if (!iso) return "";
    try { return new Date(iso).toLocaleTimeString(state.lang === "ms" ? "ms-MY" : "en-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function galleryUrl(path) {
    if (!path) return "";
    if (/^assets\/ajk\/[a-z0-9-]+\.webp$/.test(String(path))) return "./" + String(path) + "?v=23";
    return CFG.supabaseUrl + "/storage/v1/object/public/rt-gallery/" + String(path).split("/").map(encodeURIComponent).join("/");
  }
  function safeUrl(u) { return /^https?:\/\//i.test(String(u || "")) ? String(u) : ""; }
  function backBtn(target) {
    return '<button type="button" class="btn btn-ghost btn-sm" data-go="' + (target || "home") + '" style="margin-bottom:12px">' + icon("chevronLeft", "ic-sm") + esc(target === "ajk" ? t("navAjk") : t("navHome")) + '</button>';
  }
  function todayStr() {
    return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
  }
  function getGps() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { timeout: 8000, maximumAge: 60000 });
    });
  }
  async function uploadGalleryFile(file, krtId) {
    if (!file) return null;
    if (file.size > 5 * 1024 * 1024) throw new Error(t("photoTooBig"));
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const path = krtId + "/" + crypto.randomUUID() + "." + ext;
    const { error } = await sb.storage.from("rt-gallery").upload(path, file, { upsert: false, contentType: file.type || "image/jpeg" });
    if (error) throw error;
    return path;
  }
  function downloadCsv(name, headers, rows) {
    const csvCell = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const lines = [headers.map(csvCell).join(",")].concat(rows.map((r) => r.map(csvCell).join(",")));
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); document.body.appendChild(a); setTimeout(() => a.remove(), 30000); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- Contact / social card ---------- */
  function contactCardHtml(k) {
    if (!k) return "";
    const cc = Array.isArray(k.complaint_contacts) ? k.complaint_contacts : [];
    const hasAny = k.contact_phone || k.email || k.facebook_url || k.tiktok_url || cc.length;
    if (!hasAny) return "";
    const row = (href, ico, cls, label, val, ext) =>
      '<a class="list-action" href="' + esc(href) + '"' + (ext ? ' target="_blank" rel="noopener"' : "") + '><span class="la-ico ' + (cls || "") + '">' + icon(ico) + '</span><span class="la-txt">' + esc(label) + '<span class="la-sub">' + esc(val) + '</span></span>' + icon(ext ? "external" : "chevronRight", "ic-sm") + '</a>';
    return '<div class="section-head"><span class="eyebrow">' + esc(t("contactSocial")) + '</span></div>' +
      '<div class="card flush">' +
      (k.contact_phone ? row("tel:" + cleanTel(k.contact_phone), "phone", "", t("pageContact"), k.contact_phone) : "") +
      cc.map((c) => row("tel:" + cleanTel(c.phone), "phone", "red", (c.label || t("complaintLine")) + (c.name ? " — " + c.name : ""), c.phone)).join("") +
      (k.email ? row("mailto:" + k.email, "mail", "", t("emailLabel"), k.email) : "") +
      (safeUrl(k.facebook_url) ? row(safeUrl(k.facebook_url), "facebook", "fb", "Facebook", t("fbPageName"), true) : "") +
      (safeUrl(k.tiktok_url) ? row(safeUrl(k.tiktok_url), "music", "tt", "TikTok", "@" + (safeUrl(k.tiktok_url).split("@")[1] || "").replace(/\/$/, ""), true) : "") +
      '</div>' +
      '<button type="button" class="card about-mini" data-go="about"><img src="' + LOGO_SRC + '" alt="" class="about-mini-logo" /><span><strong>' + esc(t("aboutKrt")) + '</strong><span class="muted small" style="display:block">' + esc(k.recognition || t("aboutShort")) + '</span></span>' + icon("chevronRight", "ic-sm") + '</button>';
  }

  function communityTilesHtml() {
    return '<div class="section-head"><span class="eyebrow">' + esc(t("communitySection")) + '</span></div>' +
      '<div class="quick-grid comm-grid">' +
      '<button type="button" class="quick-tile" data-go="srs"><span class="qi">' + icon("shieldCheck") + '</span><span>' + esc(t("srsTitle")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="garden"><span class="qi green">' + icon("leaf") + '</span><span>' + esc(t("gardenTitle")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="about"><span class="qi"><img src="' + LOGO_SRC + '" alt="" class="tile-logo" /></span><span>' + esc(t("aboutKrt")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="polls"><span class="qi">' + icon("clipboard") + '</span><span>' + esc(L("Tinjauan Pendapat", "Opinion Survey")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="bookings"><span class="qi green">' + icon("calendar") + '</span><span>' + esc(L("Tempahan Dewan", "Hall Booking")) + '</span></button>' +
      '<button type="button" class="quick-tile" data-go="legal"><span class="qi amber">' + icon("scale") + '</span><span>' + esc(t("legalTitle")) + '</span></button>' +
      '</div>';
  }

  /* ---------- SRS roster ---------- */
  function shiftShareText(s, krtName) {
    return "*" + t("srsTitle") + " — " + krtName + "*\n" + fmtDay(s.shift_date) + ", " + fmtTime(s.start_time) + "–" + fmtTime(s.end_time) + "\n" + t("srsLocation") + ": " + s.location + "\n" + t("srsType") + ": " + s.shift_type + "\n" + t("srsSlots") + ": " + s.filled + "/" + s.slots_needed + (s.notes ? "\n" + s.notes : "");
  }
  function renderSrsForm(s) {
    s = s || {};
    return '<div class="card"><h3 class="card-title">' + esc(s.id ? t("srsEditShift") : t("srsNewShift")) + '</h3><form id="srsForm">' +
      '<input type="hidden" id="srsId" value="' + esc(s.id || "") + '" />' +
      '<div class="field"><label for="srsDate">' + esc(t("srsDate")) + '</label><input id="srsDate" type="date" required value="' + esc(s.shift_date || todayStr()) + '" /></div>' +
      '<div class="two-col"><div class="field"><label for="srsStart">' + esc(t("srsStart")) + '</label><input id="srsStart" type="time" required value="' + esc(fmtTime(s.start_time) || "21:00") + '" /></div>' +
      '<div class="field"><label for="srsEnd">' + esc(t("srsEnd")) + '</label><input id="srsEnd" type="time" required value="' + esc(fmtTime(s.end_time) || "23:00") + '" /></div></div>' +
      '<div class="field"><label for="srsLoc">' + esc(t("srsLocation")) + '</label><input id="srsLoc" type="text" required list="srsLocList" value="' + esc(s.location || "") + '" placeholder="Penchala Avenue" /><datalist id="srsLocList"><option value="Penchala Avenue"></option><option value="The Agem"></option><option value="GGR x KRT"></option></datalist></div>' +
      '<div class="two-col"><div class="field"><label for="srsType">' + esc(t("srsType")) + '</label><input id="srsType" type="text" list="srsTypeList" value="' + esc(s.shift_type || "Rondaan") + '" /><datalist id="srsTypeList"><option value="Rondaan"></option><option value="Traffic"></option><option value="Rondaan Motosikal"></option></datalist></div>' +
      '<div class="field"><label for="srsSlots">' + esc(t("srsSlotsNeeded")) + '</label><input id="srsSlots" type="number" min="1" max="50" value="' + esc(s.slots_needed || 4) + '" /></div></div>' +
      '<div class="field"><label for="srsNotes">' + esc(t("srsNotes")) + '</label><textarea id="srsNotes" rows="2">' + esc(s.notes || "") + '</textarea></div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="srsCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>';
  }
  function renderSrs() {
    const d = state.srs || { shifts: [], is_committee: false, is_srs: false };
    const comm = isCommittee();
    const krtName = state.activeMembership.krt_short_name || state.activeMembership.krt_name;
    const today = todayStr();
    const shifts = d.shifts || [];
    const mine = shifts.filter((s) => s.mine);
    const upcoming = shifts.filter((s) => s.shift_date >= today && (comm || !s.mine));
    const past = shifts.filter((s) => s.shift_date < today).reverse();
    const approvedSrs = (state.members || []).filter((m) => m.status === "approved" && (m.is_srs || ["ajk", "bendahari", "setiausaha", "pengerusi"].includes(m.role)));

    const card = (s) => {
      const full = s.filled >= s.slots_needed;
      const isPast = s.shift_date < today;
      const su = s.signups || [];
      let actions = "";
      if (s.mine) {
        if (!s.mine.check_in_at) actions += '<button type="button" class="btn btn-ok btn-sm" data-srs-check="in" data-sid="' + esc(s.id) + '">' + icon("logIn", "ic-sm") + esc(t("srsCheckIn")) + '</button>';
        else if (!s.mine.check_out_at) actions += '<button type="button" class="btn btn-primary btn-sm" data-srs-check="out" data-sid="' + esc(s.id) + '">' + icon("logOut", "ic-sm") + esc(t("srsCheckOut")) + '</button>';
        if (!s.mine.check_in_at) actions += '<button type="button" class="btn btn-outline btn-sm" data-srs-cancel="' + esc(s.id) + '">' + esc(t("srsCancelSignup")) + '</button>';
      } else if (!isPast && d.is_srs && !full) {
        actions += '<button type="button" class="btn btn-cta btn-sm" data-srs-join="' + esc(s.id) + '">' + icon("plus", "ic-sm") + esc(t("srsJoin")) + '</button>';
      }
      actions += '<a class="btn btn-wa btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(shiftShareText(s, krtName)) + '">' + icon("share", "ic-sm") + esc(t("shareWa")) + '</a>';
      if (comm) {
        if (!isPast && su.length) actions += '<button type="button" class="btn btn-outline btn-sm" data-srs-remind="' + esc(s.id) + '">' + icon("megaphone", "ic-sm") + esc(L("Peringatan", "Remind")) + '</button>';
        actions += '<button type="button" class="btn btn-outline btn-sm" data-srs-edit="' + esc(s.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button>' +
          '<button type="button" class="btn btn-danger btn-sm" data-srs-del="' + esc(s.id) + '">' + icon("trash", "ic-sm") + esc(t("btnDelete")) + '</button>';
      }
      const mineStatus = s.mine ? '<div class="srs-mine">' + icon("checkCircle", "ic-sm") + esc(t("srsYouJoined")) +
        (s.mine.check_in_at ? ' • ' + esc(t("srsCheckedIn")) + ' ' + esc(fmtTimeIso(s.mine.check_in_at)) : "") +
        (s.mine.check_out_at ? ' • ' + esc(t("srsCheckedOut")) + ' ' + esc(fmtTimeIso(s.mine.check_out_at)) : "") + '</div>' : "";
      let people = "";
      if (su.length) {
        people = '<div class="srs-people">' + su.map((p) => '<div class="srs-person"><span class="avatar sm">' + initials(p.full_name) + '</span><span style="flex:1;min-width:0">' + esc(p.full_name) +
          (comm ? '<span class="muted small" style="display:block">' + (p.check_in_at ? esc(t("srsCheckedIn")) + " " + esc(fmtTimeIso(p.check_in_at)) : esc(t("srsNotCheckedIn"))) + (p.check_out_at ? " • " + esc(t("srsCheckedOut")) + " " + esc(fmtTimeIso(p.check_out_at)) : "") + (p.check_in_lat != null ? ' • <a href="https://maps.google.com/?q=' + p.check_in_lat + ',' + p.check_in_lng + '" target="_blank" rel="noopener">GPS</a>' : "") + '</span>' : "") +
          '</span>' + (comm ? '<button type="button" class="icon-action" data-srs-remove="' + esc(p.id) + '" data-sid="' + esc(s.id) + '" aria-label="' + esc(t("btnDelete")) + '">' + icon("x", "ic-sm") + '</button>' : "") + '</div>').join("") + '</div>';
      }
      let assign = "";
      if (comm && !isPast) {
        const opts = approvedSrs.filter((m) => !su.some((p) => p.full_name === m.full_name)).map((m) => '<option value="' + esc(m.id) + '">' + esc(m.full_name) + (m.is_srs ? " (SRS)" : "") + '</option>').join("");
        assign = '<div class="assign-row"><select class="input-plain" id="srs-assign-' + esc(s.id) + '" aria-label="' + esc(t("srsAssign")) + '"><option value="">' + esc(t("srsAssign")) + '</option>' + opts + '</select><button type="button" class="btn btn-primary btn-sm" data-srs-assign="' + esc(s.id) + '">' + icon("plus", "ic-sm") + '</button></div>';
      }
      return '<div class="card srs-card' + (s.mine ? " is-mine" : "") + '"><div class="row" style="align-items:flex-start"><div class="srs-date"><b>' + esc(String(s.shift_date).slice(8, 10)) + '</b><span>' + esc(fmtDay(s.shift_date).split(",")[0]) + '</span></div>' +
        '<div style="flex:1;min-width:0"><div class="row"><strong>' + esc(s.location) + '</strong><span class="badge badge-primary badge-nodot">' + esc(s.shift_type) + '</span></div>' +
        '<div class="muted small">' + esc(fmtDay(s.shift_date)) + ' • ' + esc(fmtTime(s.start_time)) + '–' + esc(fmtTime(s.end_time)) + '</div>' +
        '<div class="small" style="margin-top:4px"><span class="badge ' + (full ? "badge-ok" : "badge-warn") + '">' + s.filled + '/' + s.slots_needed + ' ' + esc(t("srsFilled")) + '</span></div>' +
        (s.notes ? '<p class="small" style="margin:6px 0 0">' + esc(s.notes) + '</p>' : "") + '</div></div>' +
        mineStatus + people + assign + '<div class="btn-row">' + actions + '</div></div>';
    };

    return backBtn(state.srsFrom === "ajk" ? "ajk" : "home") +
      pageHead(t("communitySection"), esc(t("srsTitle")), comm ? '<button type="button" class="btn btn-primary btn-sm" id="srsNewBtn">' + icon("plus", "ic-sm") + esc(t("srsNewShift")) + '</button>' : "", t("srsSub")) +
      (!d.is_srs ? '<div class="note-box">' + icon("info", "ic-sm") + '<span>' + esc(t("srsNotMember")) + '</span></div>' : "") +
      (comm && state.srsForm ? renderSrsForm(state.srsEdit) : "") +
      '<div class="section-head"><span class="eyebrow">' + esc(t("srsMyDuties")) + '</span></div>' +
      (mine.length ? mine.map(card).join("") : emptyState("shieldCheck", t("srsNoDuties"))) +
      '<div class="section-head"><span class="eyebrow">' + esc(t("srsUpcoming")) + '</span>' + (comm ? '<button type="button" class="link-btn" id="srsCsvBtn">' + icon("download", "ic-sm") + esc(t("srsExport")) + '</button>' : "") + '</div>' +
      (upcoming.length ? upcoming.map(card).join("") : emptyState("calendar", t("srsNoShifts"))) +
      (past.length ? '<div class="section-head"><span class="eyebrow">' + esc(t("srsPast")) + '</span></div>' + past.map(card).join("") : "");
  }

  function bindSrsEvents() {
    const reload = async () => { await loadTabData("srs"); render(); };
    document.getElementById("srsNewBtn")?.addEventListener("click", () => { state.srsForm = true; state.srsEdit = null; render(); window.scrollTo(0, 0); });
    document.getElementById("srsCancelForm")?.addEventListener("click", () => { state.srsForm = false; state.srsEdit = null; render(); });
    document.querySelectorAll("[data-srs-edit]").forEach((b) => b.addEventListener("click", () => {
      state.srsEdit = (state.srs.shifts || []).find((s) => s.id === b.dataset.srsEdit) || null; state.srsForm = true; render(); window.scrollTo(0, 0);
    }));
    document.getElementById("srsForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_save_srs_shift", {
          p_krt_id: state.activeMembership.krt_id, p_shift_id: document.getElementById("srsId").value || null,
          p_shift_date: document.getElementById("srsDate").value, p_start_time: document.getElementById("srsStart").value, p_end_time: document.getElementById("srsEnd").value,
          p_location: document.getElementById("srsLoc").value.trim(), p_shift_type: document.getElementById("srsType").value.trim(),
          p_slots_needed: Number(document.getElementById("srsSlots").value) || 4, p_notes: document.getElementById("srsNotes").value.trim()
        });
        state.srsForm = false; state.srsEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-srs-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_srs_shift", { p_shift_id: b.dataset.srsDel }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-srs-join]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await rpc("rt_srs_signup", { p_shift_id: b.dataset.srsJoin, p_member_id: null }); showToast(t("srsJoinedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); b.disabled = false; }
    }));
    document.querySelectorAll("[data-srs-cancel]").forEach((b) => b.addEventListener("click", async () => {
      try { await rpc("rt_srs_cancel", { p_shift_id: b.dataset.srsCancel, p_signup_id: null }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-srs-remove]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_srs_cancel", { p_shift_id: b.dataset.sid, p_signup_id: b.dataset.srsRemove }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-srs-assign]").forEach((b) => b.addEventListener("click", async () => {
      const mid = document.getElementById("srs-assign-" + b.dataset.srsAssign).value;
      if (!mid) return;
      try { await rpc("rt_srs_signup", { p_shift_id: b.dataset.srsAssign, p_member_id: mid }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-srs-check]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true; b.textContent = t("srsGettingGps");
      const gps = await getGps();
      try {
        await rpc("rt_srs_check", { p_shift_id: b.dataset.sid, p_action: b.dataset.srsCheck, p_lat: gps ? gps.lat : null, p_lng: gps ? gps.lng : null });
        showToast((b.dataset.srsCheck === "in" ? t("srsCheckedIn") : t("srsCheckedOut")) + (gps ? " (GPS)" : ""), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); await reload(); }
    }));
    document.querySelectorAll("[data-srs-remind]").forEach((b) => b.addEventListener("click", async () => {
      const sh = (state.srs.shifts || []).find((x) => x.id === b.dataset.srsRemind);
      if (!sh) return;
      b.disabled = true;
      try {
        const resp = await fetch(CFG.supabaseUrl + "/functions/v1/rt-push-send", {
          method: "POST",
          headers: { "Content-Type": "application/json", "apikey": CFG.supabaseKey, "Authorization": "Bearer " + (state.session?.access_token || "") },
          body: JSON.stringify({
            krt_id: state.activeMembership.krt_id,
            title: L("Peringatan Tugasan SRS", "SRS Duty Reminder"),
            body: fmtDay(sh.shift_date) + " " + fmtTime(sh.start_time) + " • " + sh.location,
            url: "./#srs"
          })
        });
        const r = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(r.error || "Failed");
        showToast(L("Peringatan dihantar (" + (r.sent || 0) + " peranti).", "Reminder sent (" + (r.sent || 0) + " devices)."), "ok");
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
      finally { b.disabled = false; }
    }));
    document.getElementById("srsCsvBtn")?.addEventListener("click", () => {
      const rows = [];
      for (const s of (state.srs.shifts || [])) {
        const su = s.signups || [];
        if (!su.length) rows.push([s.shift_date, fmtTime(s.start_time), fmtTime(s.end_time), s.location, s.shift_type, "", "", "", ""]);
        for (const p of su) rows.push([s.shift_date, fmtTime(s.start_time), fmtTime(s.end_time), s.location, s.shift_type, p.full_name, p.phone || "", p.check_in_at ? fmtDate(p.check_in_at) : "", p.check_out_at ? fmtDate(p.check_out_at) : ""]);
      }
      downloadCsv("kehadiran-srs-" + todayStr() + ".csv", ["Tarikh", "Mula", "Tamat", "Lokasi", "Jenis", "Nama", "Telefon", "Daftar Masuk", "Daftar Keluar"], rows);
    });
  }

  /* ---------- Profil Pengerusi KRT Kg Sungai Penchala ---------- */
  const CHAIR_KRT = "5022cc75-bb39-4351-86e1-7c805f71ec3a";
  const CHAIR_ENTRY = "22fdfcd4-4478-471c-b217-a21137e2ad66";
  const CHAIR_NAME = "Mohd Jeffry Bin Fauzi";
  function hasChairProfile() {
    return !!(state.activeMembership && state.activeMembership.status === "approved" && state.activeMembership.krt_id === CHAIR_KRT);
  }
  function isChairEntry(a) {
    return hasChairProfile() && !!a && (a.id === CHAIR_ENTRY ||
      ["mohd jeffry fauzi", "mohd jeffry bin fauzi"].includes(String(a.full_name || "").trim().toLowerCase()));
  }
  function chairPhoto() {
    const a = ((state.about && state.about.ajk) || []).find(isChairEntry);
    return galleryUrl((a && a.photo_path) || "assets/ajk/mohd-jeffry.webp");
  }
  function chairText(key, tag) {
    const el = tag || "span";
    return "<" + el + ">" + esc(t(key)) + "</" + el + ">";
  }
  function renderChairCard() {
    if (!hasChairProfile()) return "";
    return '<section class="chair-card" aria-label="' + esc(t("cpEyebrow")) + '">' +
      '<div class="chair-eyebrow">' + esc(t("cpEyebrow")) + '</div>' +
      '<div class="chair-summary"><img class="chair-summary-photo" src="' + esc(chairPhoto()) + '" alt="' + esc(CHAIR_NAME) + '" />' +
      '<div class="chair-summary-text"><h2>' + esc(CHAIR_NAME) + '</h2><p>' + esc(t("cpTitle")) + '</p></div></div>' +
      '<p class="chair-tagline">“' + esc(t("cpTagline")) + '”</p>' +
      '<button type="button" class="btn chair-view btn-full" data-chair-open>' + esc(t("cpView")) + '</button></section>';
  }
  function renderChairProfile() {
    if (!hasChairProfile()) return renderAbout();
    return backBtn("about") + '<article class="chair-profile">' +
      '<section class="chair-hero"><div class="chair-eyebrow">' + esc(t("cpIntro")) + '</div>' +
      '<img class="chair-hero-photo" src="./assets/ajk/mohd-jeffry-full.webp?v=23" alt="' + esc(CHAIR_NAME) + '" />' +
      '<h2>' + esc(CHAIR_NAME) + '</h2><p class="chair-hero-title">' + esc(t("cpTitle")) + '</p>' +
      '<p class="chair-tagline">“' + esc(t("cpTagline")) + '”</p></section>' +
      '<section class="card chair-section"><h3 class="card-title">' + esc(t("cpExperience")) + '</h3>' +
      '<dl class="chair-facts"><div><dt>' + esc(t("cpProfession")) + '</dt><dd>' + esc(t("cpProfessionValue")) + '</dd></div>' +
      '<div><dt>' + esc(t("cpEducation")) + '</dt><dd>' + esc(t("cpEducationValue")) + '</dd></div></dl>' +
      '<p>' + esc(t("cpExperienceText")) + '</p></section>' +
      '<section class="card chair-section"><h3 class="card-title">' + esc(t("cpCommunity")) + '</h3><ol class="chair-roles">' +
      [1,2,3,4,5].map((n) => '<li><span class="chair-num" aria-hidden="true">' + n + '</span><div><strong>' + esc(t("cpRole" + n)) + '</strong><p>' + esc(t("cpDesc" + n)) + '</p></div></li>').join("") +
      '</ol></section>' +
      '<section class="card chair-section"><h3 class="card-title">' + esc(t("cpSkills")) + '</h3><ul class="chair-skills">' +
      [1,2,3,4,5,6,7,8].map((n) => '<li>' + esc(t("cpSkill" + n)) + '</li>').join("") + '</ul></section>' +
      '<section class="card chair-section"><h3 class="card-title">' + esc(t("cpValues")) + '</h3>' +
      '<p>' + esc(t("cpValue1")) + '</p><p>' + esc(t("cpValue2")) + '</p>' +
      '<p class="chair-goal">' + esc(t("cpGoal")) + '</p></section></article>';
  }
  function bindChairEvents() {
    const open = () => switchTab("pengerusi");
    document.querySelectorAll("[data-chair-open]").forEach((el) => el.addEventListener("click", (e) => {
      e.stopPropagation(); open();
    }));
    document.querySelectorAll("[data-chair-entry]").forEach((el) => el.addEventListener("click", (e) => {
      if (e.target.closest(".ajk-actions")) return;
      open();
    }));
  }

  /* ---------- Tentang KRT ---------- */
  function renderAjkDirectory(list, comm) {
    const tiers = [[], [], []];
    const tierOf = (a) => {
      const roles = String(a.jawatan || "").toLowerCase().split("/").map((r) => r.trim());
      if (roles.some((r) => ["pengerusi", "yang di-pertua", "yang dipertua", "y.d.p", "ydp", "chairman"].includes(r))) return 0;
      if (roles.some((r) => /^(timbalan|naib) pengerusi$/.test(r) || /setiausaha|penolong su|bendahari|secretary|treasurer/.test(r))) return 1;
      return 2;
    };
    list.slice().sort((a, b) => (Number(a.sort_order ?? 100) - Number(b.sort_order ?? 100))).forEach((a) => tiers[tierOf(a)].push(a));
    const labels = ["", L("Jawatankuasa Utama", "Main Committee"), L("AJK dan Unit", "Committee and Units")];
    const card = (a, tier) => '<div class="card ajk-card' + (tier === 0 ? ' ajk-chair' : '') + '"' + (isChairEntry(a) ? ' data-chair-entry' : '') + '>' +
      (a.photo_path ? '<img class="ajk-photo" src="' + esc(galleryUrl(a.photo_path)) + '" alt="' + esc(a.full_name) + '" loading="lazy" />' : '<span class="avatar lg">' + initials(a.full_name) + '</span>') +
      '<div class="ajk-details"><strong>' + esc(a.full_name) + '</strong><span class="ajk-role">' + esc(a.jawatan) + '</span>' + (isChairEntry(a) ? '<button type="button" class="chair-entry-link" data-chair-open aria-label="' + esc(t("cpView") + " " + a.full_name) + '">' + esc(t("cpView")) + '</button>' : '') + '</div>' +
      (comm ? '<div class="btn-row ajk-actions"><button type="button" class="btn btn-outline btn-sm" aria-label="' + esc(L("Edit ", "Edit ") + a.full_name) + '" data-ajk-edit="' + esc(a.id) + '">' + icon("edit", "ic-sm") + '</button><button type="button" class="btn btn-danger btn-sm" aria-label="' + esc(t("btnDelete") + " " + a.full_name) + '" data-ajk-del="' + esc(a.id) + '">' + icon("trash", "ic-sm") + '</button></div>' : "") +
      '</div>';
    return '<div class="ajk-org">' + tiers.map((items, tier) => {
      if (!items.length) return "";
      const previous = tiers.slice(0, tier).some((x) => x.length);
      return (previous ? '<div class="ajk-connector" aria-hidden="true"></div>' : "") +
        '<section class="ajk-tier">' + (labels[tier] ? '<h3 class="ajk-tier-title">' + esc(labels[tier]) + '</h3>' : "") +
        '<div class="' + (tier === 0 ? 'ajk-chair-list' : 'ajk-grid ajk-org-grid') + '">' + items.map((a) => card(a, tier)).join("") + '</div></section>';
    }).join("") + '</div>';
  }

  function renderAbout() {
    const d = state.about || {};
    const k = d.krt || {};
    const comm = isCommittee();
    const ajk = d.ajk || [];
    const gal = d.gallery || [];
    const e = state.ajkEdit || {};
    return backBtn("home") + renderChairCard() +
      '<div class="about-hero"><img src="' + LOCKUP_SRC + '" alt="Logo ' + esc(k.name || "") + '" class="about-logo" />' +
      '<h2>' + esc(k.name || "") + '</h2>' +
      (k.address ? '<p class="muted small">' + icon("pin", "ic-sm") + ' ' + esc(k.address) + '</p>' : "") +
      (k.recognition ? '<div class="recog">' + icon("award", "ic-sm") + '<span>' + esc(k.recognition) + '</span></div>' : "") + '</div>' +
      (k.about_text ? '<div class="card"><h3 class="card-title">' + esc(t("aboutKrt")) + '</h3><p class="prewrap">' + esc(k.about_text) + '</p>' +
        (k.chairman_name ? '<div class="info-row"><span class="k">' + icon("user", "ic-sm") + esc(t("chairman")) + '</span><span class="v">' + esc(k.chairman_name) + '</span></div>' : "") + '</div>' : "") +
      '<div class="section-head"><span class="eyebrow">' + esc(t("ajkList")) + '</span>' + (comm ? '<button type="button" class="link-btn" id="ajkAddBtn">' + icon("plus", "ic-sm") + esc(t("btnAdd")) + '</button>' : "") + '</div>' +
      (comm && state.ajkForm ? '<div class="card"><form id="ajkDirForm"><input type="hidden" id="adId" value="' + esc(e.id || "") + '" />' +
        '<div class="field"><label for="adName">' + esc(t("fullName")) + '</label><input id="adName" type="text" required value="' + esc(e.full_name || "") + '" /></div>' +
        '<div class="field"><label for="adPos">' + esc(t("jawatan")) + '</label><input id="adPos" type="text" list="jawatanList" value="' + esc(e.jawatan || "") + '" /><datalist id="jawatanList"><option value="Pengerusi"></option><option value="Timbalan Pengerusi"></option><option value="Setiausaha"></option><option value="Bendahari"></option><option value="AJK"></option><option value="Ketua Biro"></option></datalist></div>' +
        '<div class="field"><label for="adSort">' + esc(t("sortOrder")) + '</label><input id="adSort" type="number" value="' + esc(e.sort_order || 100) + '" /></div>' +
        '<div class="field"><label for="adPhoto">' + esc(t("photoOptional")) + '</label><input id="adPhoto" type="file" accept="image/jpeg,image/png,image/webp" /></div>' +
        '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="ajkCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "") +
      (ajk.length ? renderAjkDirectory(ajk, comm) : emptyState("users", t("noAjkList"))) +
      '<div class="section-head"><span class="eyebrow">' + esc(t("activityGallery")) + '</span></div>' +
      (comm ? '<div class="card"><form id="galForm"><div class="field"><label for="galPhoto">' + esc(t("uploadPhoto")) + '</label><input id="galPhoto" type="file" accept="image/jpeg,image/png,image/webp" required /></div>' +
        '<div class="field"><label for="galCaption">' + esc(t("caption")) + '</label><input id="galCaption" type="text" maxlength="300" /></div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + icon("image", "ic-sm") + esc(t("uploadPhoto")) + '</button></form></div>' : "") +
      (gal.length ? '<div class="gallery-grid">' + gal.map((g, i) => '<figure class="gal-item"><button type="button" class="gal-open" data-gal-open="' + i + '" aria-haspopup="dialog"><img src="' + esc(galleryUrl(g.photo_path)) + '" alt="' + esc(g.caption || (t("gvOpen") + " " + (i + 1))) + '" loading="lazy" />' +
        (g.caption ? '<span class="gal-caption-wrap"><span class="gal-caption">' + esc(g.caption) + '</span></span>' : "") + '</button>' +
        (comm ? '<button type="button" class="gal-del" data-gal-del="' + esc(g.id) + '" aria-label="' + esc(t("btnDelete")) + '">' + icon("trash", "ic-sm") + '</button>' : "") + '</figure>').join("") + '</div>' : emptyState("image", t("noGallery"))) +
      contactCardHtml(k);
  }

  function bindAboutEvents() {
    bindChairEvents();
    document.querySelectorAll("[data-gal-open]").forEach((b) => b.addEventListener("click", () => openGalleryViewer(Number(b.dataset.galOpen), b)));
    const reload = async () => { await loadTabData("about"); render(); };
    const krtId = state.activeMembership.krt_id;
    document.getElementById("ajkAddBtn")?.addEventListener("click", () => { state.ajkForm = true; state.ajkEdit = null; render(); });
    document.getElementById("ajkCancelForm")?.addEventListener("click", () => { state.ajkForm = false; state.ajkEdit = null; render(); });
    document.querySelectorAll("[data-ajk-edit]").forEach((b) => b.addEventListener("click", () => {
      state.ajkEdit = (state.about.ajk || []).find((a) => a.id === b.dataset.ajkEdit) || null; state.ajkForm = true; render();
    }));
    document.getElementById("ajkDirForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        const file = document.getElementById("adPhoto").files[0];
        const path = file ? await uploadGalleryFile(file, krtId) : null;
        await rpc("rt_save_ajk_entry", { p_krt_id: krtId, p_id: document.getElementById("adId").value || null, p_full_name: document.getElementById("adName").value.trim(), p_jawatan: document.getElementById("adPos").value.trim(), p_photo_path: path, p_sort_order: Number(document.getElementById("adSort").value) || 100 });
        state.ajkForm = false; state.ajkEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    document.querySelectorAll("[data-ajk-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try {
        const r = await rpc("rt_delete_ajk_entry", { p_id: b.dataset.ajkDel });
        if (r && r.photo_path && !String(r.photo_path).startsWith("assets/ajk/")) { try { await sb.storage.from("rt-gallery").remove([r.photo_path]); } catch (e) {} }
        showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.getElementById("galForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        const path = await uploadGalleryFile(document.getElementById("galPhoto").files[0], krtId);
        await rpc("rt_add_gallery", { p_krt_id: krtId, p_photo_path: path, p_caption: document.getElementById("galCaption").value.trim() });
        showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    document.querySelectorAll("[data-gal-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try {
        const r = await rpc("rt_delete_gallery", { p_id: b.dataset.galDel });
        if (r && r.photo_path) { try { await sb.storage.from("rt-gallery").remove([r.photo_path]); } catch (e) {} }
        showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
  }

  /* ---------- Galeri Aktiviti: fullscreen photo viewer ---------- */
  let gv = null;
  let gvSeq = 0;
  let pendingGalleryPhoto = initialQuery.get("photo") || "";

  function galleryDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString(state.lang === "en" ? "en-MY" : "ms-MY", {
        timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric"
      });
    } catch (e) { return ""; }
  }

  function galleryBaseState(st) {
    if (!st || typeof st !== "object") return st;
    const copy = Object.assign({}, st);
    delete copy.rtGallery;
    return copy;
  }

  function gvPoint(x, y) {
    const r = gv.stage.getBoundingClientRect();
    return { x: x - (r.left + r.width / 2), y: y - (r.top + r.height / 2) };
  }

  function gvApply(animate, drag) {
    if (!gv) return;
    const v = gv;
    const r = v.stage.getBoundingClientRect();
    let w = r.width, h = r.height;
    if (v.img.naturalWidth && v.img.naturalHeight) {
      const fit = Math.min(r.width / v.img.naturalWidth, r.height / v.img.naturalHeight);
      w = v.img.naturalWidth * fit;
      h = v.img.naturalHeight * fit;
    }
    if (v.scale <= 1.001) { v.scale = 1; v.x = 0; v.y = 0; }
    const mx = Math.max(0, (w * v.scale - r.width) / 2);
    const my = Math.max(0, (h * v.scale - r.height) / 2);
    v.x = Math.max(-mx, Math.min(mx, v.x));
    v.y = Math.max(-my, Math.min(my, v.y));
    v.img.classList.toggle("gv-animate", !!animate);
    v.img.style.transform = "translate3d(" + (v.x + (drag || 0)) + "px," + v.y + "px,0) scale(" + v.scale + ")";
    v.root.classList.toggle("is-zoomed", v.scale > 1);
  }

  function gvZoomAt(next, point, animate) {
    const v = gv;
    const s = Math.max(1, Math.min(4, next));
    const ratio = s / v.scale;
    v.x = point.x - (point.x - v.x) * ratio;
    v.y = point.y - (point.y - v.y) * ratio;
    v.scale = s;
    gvApply(animate);
  }

  function gvPinchInfo() {
    const a = Array.from(gv.points.values());
    return {
      dist: Math.max(1, Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y)),
      mid: gvPoint((a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2)
    };
  }

  function gvRebasePinch() {
    gv.pinch = Object.assign(gvPinchInfo(), { scale: gv.scale, x: gv.x, y: gv.y });
  }

  function gvLabel() {
    if (!gv) return;
    const v = gv;
    const g = v.items[v.index];
    const q = (s) => v.root.querySelector(s);
    v.root.setAttribute("aria-label", t("activityGallery") + " — " + (v.index + 1) + " / " + v.items.length);
    q(".gv-close").setAttribute("aria-label", t("gvClose"));
    q(".gv-close").title = t("gvClose");
    q(".gv-prev").setAttribute("aria-label", t("gvPrev"));
    q(".gv-prev").title = t("gvPrev");
    q(".gv-next").setAttribute("aria-label", t("gvNext"));
    q(".gv-next").title = t("gvNext");
    q(".gv-share-text").textContent = t("gvShare");
    q(".gv-title").textContent = t("activityGallery");
    v.img.alt = g.caption || t("activityGallery");
    q(".gv-date").textContent = galleryDate(g.created_at);
    q(".gv-error").textContent = t("gvError");
    q(".gv-hint").textContent = v.items.length > 1 ? t("gvHintMulti") : t("gvHint");
    v.lang = state.lang;
  }

  function gvShow(index) {
    if (!gv || index < 0 || index >= gv.items.length) return;
    const v = gv;
    v.index = index;
    v.scale = 1; v.x = 0; v.y = 0;
    v.points.clear(); v.gesture = null; v.pinch = null; v.lastTap = null;
    const g = v.items[index];
    const q = (s) => v.root.querySelector(s);
    q(".gv-count").textContent = (index + 1) + " / " + v.items.length;
    q(".gv-prev").hidden = v.items.length < 2;
    q(".gv-next").hidden = v.items.length < 2;
    q(".gv-prev").disabled = index === 0;
    q(".gv-next").disabled = index === v.items.length - 1;
    const caption = q(".gv-caption");
    caption.textContent = g.caption || "";
    caption.hidden = !g.caption;
    const date = q(".gv-date");
    date.hidden = !galleryDate(g.created_at);
    if (!date.hidden) date.setAttribute("datetime", g.created_at);
    else date.removeAttribute("datetime");
    q(".gv-status").textContent = "";
    q(".gv-copy").hidden = true;
    q(".gv-copy").value = "";
    q(".gv-info").scrollTop = 0;
    q(".gv-error").hidden = true;
    v.img.hidden = false;
    gvLabel();
    gvApply(false);
    v.img.src = galleryUrl(g.photo_path);
    [index - 1, index + 1].forEach((i) => {
      if (v.items[i]) { const pre = new Image(); pre.src = galleryUrl(v.items[i].photo_path); }
    });
  }

  async function gvShare() {
    const v = gv;
    if (!v || v.sharing) return;
    v.sharing = true;
    const index = v.index;
    const g = v.items[index];
    const u = new URL(appBaseUrl(), location.href);
    u.search = ""; u.hash = "about";
    if (g.id) u.searchParams.set("photo", g.id);
    const link = u.href;
    const current = () => gv === v && v.index === index;
    const status = v.root.querySelector(".gv-status");
    try {
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({ title: t("activityGallery"), text: g.caption || t("activityGallery"), url: link });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
      let copied = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(link);
          copied = true;
        }
      } catch (e) {}
      if (!current()) return;
      if (!copied) {
        const ta = document.createElement("textarea");
        ta.value = link;
        ta.setAttribute("readonly", "");
        ta.className = "gv-temp-copy";
        v.root.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        try { copied = document.execCommand("copy"); } catch (e) {}
        ta.remove();
        v.root.querySelector(".gv-share").focus({ preventScroll: true });
      }
      if (copied) {
        status.textContent = t("gvCopied");
      } else {
        status.textContent = t("gvCopyManual");
        const input = v.root.querySelector(".gv-copy");
        input.hidden = false;
        input.value = link;
        input.setAttribute("aria-label", t("gvCopyManual"));
        input.focus({ preventScroll: true });
        input.select();
      }
    } finally { v.sharing = false; }
  }

  function openGalleryViewer(index, trigger) {
    const items = ((state.about && state.about.gallery) || []).slice();
    if (gv || collapsingNav || !items[index] || !state.session) return;
    const root = document.createElement("div");
    root.className = "gv";
    root.id = "galleryViewer";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.tabIndex = -1;
    root.innerHTML =
      '<div class="gv-top"><div class="gv-heading"><span class="gv-title"></span><span class="gv-count" aria-live="polite"></span></div>' +
      '<button type="button" class="gv-btn gv-share">' + icon("share", "ic-sm") + '<span class="gv-share-text"></span></button>' +
      '<button type="button" class="gv-btn gv-close">' + icon("x", "ic-lg") + '</button></div>' +
      '<div class="gv-stage"><img class="gv-image" draggable="false" alt="" /><p class="gv-error" role="status" hidden></p>' +
      '<button type="button" class="gv-btn gv-arrow gv-prev">' + icon("chevronLeft", "ic-lg") + '</button>' +
      '<button type="button" class="gv-btn gv-arrow gv-next">' + icon("chevronRight", "ic-lg") + '</button></div>' +
      '<div class="gv-info"><p class="gv-caption"></p><time class="gv-date" hidden></time><p class="gv-hint"></p>' +
      '<div class="gv-status" role="status" aria-live="polite"></div><input class="gv-copy" type="text" readonly hidden /></div>';

    const shell = document.querySelector(".app-shell");
    const token = Date.now() + "-" + (++gvSeq);
    gv = {
      root: root, stage: root.querySelector(".gv-stage"), img: root.querySelector(".gv-image"),
      items: items, index: index, scale: 1, x: 0, y: 0, points: new Map(),
      gesture: null, pinch: null, lastTap: null, token: token, pushed: false,
      scrollY: window.scrollY, openerIndex: index, trigger: trigger,
      shell: shell, shellInert: shell ? shell.inert : false,
      krtId: state.activeMembership && state.activeMembership.krt_id,
      userId: state.session.user && state.session.user.id,
      closing: false, sharing: false, lang: state.lang
    };
    const v = gv;
    try {
      history.pushState(Object.assign({}, galleryBaseState(history.state) || {}, { rtGallery: token }), "", location.href);
      v.pushed = true;
    } catch (e) {}
    document.body.appendChild(root);
    document.documentElement.classList.add("gv-locked");
    document.body.classList.add("gv-locked");
    if (shell) shell.inert = true;

    root.querySelector(".gv-close").addEventListener("click", closeGalleryViewer);
    root.querySelector(".gv-share").addEventListener("click", gvShare);
    root.querySelector(".gv-prev").addEventListener("click", () => gvShow(v.index - 1));
    root.querySelector(".gv-next").addEventListener("click", () => gvShow(v.index + 1));
    v.img.addEventListener("load", () => { if (gv === v) gvApply(false); });
    v.img.addEventListener("error", () => {
      if (gv !== v) return;
      v.img.hidden = true;
      root.querySelector(".gv-error").hidden = false;
    });

    const stage = v.stage;
    stage.addEventListener("pointerdown", (e) => {
      if (gv !== v || e.target.closest("button")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      v.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      if (v.points.size === 1) {
        v.gesture = { startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false, multi: false };
      } else if (v.points.size >= 2) {
        if (v.gesture) v.gesture.multi = true;
        v.lastTap = null;
        gvRebasePinch();
      }
    });
    stage.addEventListener("pointermove", (e) => {
      if (gv !== v || !v.points.has(e.pointerId) || !v.gesture) return;
      v.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const gs = v.gesture;
      if (Math.hypot(e.clientX - gs.startX, e.clientY - gs.startY) > 10) gs.moved = true;
      if (v.points.size >= 2 && v.pinch) {
        const now = gvPinchInfo();
        const p0 = v.pinch;
        const s = Math.max(1, Math.min(4, p0.scale * now.dist / p0.dist));
        const lx = (p0.mid.x - p0.x) / p0.scale;
        const ly = (p0.mid.y - p0.y) / p0.scale;
        v.scale = s;
        v.x = now.mid.x - lx * s;
        v.y = now.mid.y - ly * s;
        gvApply(false);
      } else if (v.scale > 1) {
        v.x += e.clientX - gs.lastX;
        v.y += e.clientY - gs.lastY;
        gvApply(false);
      } else if (!gs.multi) {
        const dx = e.clientX - gs.startX;
        const dy = e.clientY - gs.startY;
        if (Math.abs(dx) > Math.abs(dy)) {
          const edge = (dx > 0 && v.index === 0) || (dx < 0 && v.index === v.items.length - 1);
          gvApply(false, dx * (edge ? 0.2 : 0.65));
        }
      }
      gs.lastX = e.clientX;
      gs.lastY = e.clientY;
    });
    const finish = (e) => {
      if (gv !== v || !v.points.has(e.pointerId)) return;
      v.points.delete(e.pointerId);
      const gs = v.gesture;
      if (!gs) return;
      if (e.type === "pointercancel") { gs.multi = true; v.lastTap = null; }
      if (v.points.size > 0) {
        const remaining = Array.from(v.points.values())[0];
        gs.lastX = remaining.x; gs.lastY = remaining.y;
        if (v.points.size >= 2) gvRebasePinch();
        else v.pinch = null;
        return;
      }
      v.gesture = null;
      v.pinch = null;
      if (!gs.multi) {
        const dx = e.clientX - gs.startX;
        const dy = e.clientY - gs.startY;
        if (v.scale <= 1 && Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          const next = v.index + (dx < 0 ? 1 : -1);
          v.lastTap = null;
          if (next >= 0 && next < v.items.length) { gvShow(next); return; }
        } else if (!gs.moved) {
          const now = Date.now();
          const last = v.lastTap;
          if (last && now - last.time < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 35) {
            v.lastTap = null;
            gvZoomAt(v.scale > 1 ? 1 : 2.5, gvPoint(e.clientX, e.clientY), true);
            return;
          }
          v.lastTap = { time: now, x: e.clientX, y: e.clientY };
        }
      }
      gvApply(true);
    };
    stage.addEventListener("pointerup", finish);
    stage.addEventListener("pointercancel", finish);
    stage.addEventListener("lostpointercapture", (e) => {
      if (gv === v && v.points.has(e.pointerId)) finish({ type: "pointercancel", pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY });
    });
    stage.addEventListener("wheel", (e) => {
      if (gv !== v) return;
      e.preventDefault();
      gvZoomAt(v.scale * Math.exp(-e.deltaY * 0.002), gvPoint(e.clientX, e.clientY), false);
    }, { passive: false });

    gvShow(index);
    root.querySelector(".gv-close").focus({ preventScroll: true });
  }

  function destroyGalleryViewer() {
    if (!gv) return;
    const v = gv;
    gv = null;
    v.root.remove();
    document.documentElement.classList.remove("gv-locked");
    document.body.classList.remove("gv-locked");
    if (v.shell) v.shell.inert = !!v.shellInert;
    if (state.session && state.tab === "about") {
      const target = document.querySelector('[data-gal-open="' + v.index + '"]') || v.trigger;
      if (target && document.documentElement.contains(target)) target.focus({ preventScroll: true });
      window.scrollTo({ top: v.scrollY, behavior: "instant" });
    }
  }

  function closeGalleryViewer() {
    if (!gv || gv.closing) return;
    if (gv.pushed && history.state && history.state.rtGallery === gv.token) {
      gv.closing = true;
      history.back();
    } else {
      destroyGalleryViewer();
    }
  }

  function galleryPopState(e) {
    const st = e.state;
    if (gv) {
      if (st && st.rtGallery === gv.token) return true;
      destroyGalleryViewer();
      if (st && st.rtGallery) { history.back(); return true; }
      if (!st) return true;
      if (st.rt && st.epoch === navEpoch && sameRoute(st.route, currentRoute())) return true;
      return false;
    }
    if (st && st.rtGallery) {
      // Forward navigation must not reopen an empty viewer entry.
      history.back();
      return true;
    }
    return false;
  }

  function syncGalleryViewer(beforeHistory) {
    if (!gv) {
      if (pendingGalleryPhoto && state.session && state.activeMembership && state.activeMembership.status === "approved" && state.tab === "about") {
        // Open after the current render has finished synchronizing history.
        setTimeout(() => {
          if (!pendingGalleryPhoto || gv || !state.session || state.tab !== "about") return;
          const id = pendingGalleryPhoto;
          const items = (state.about && state.about.gallery) || [];
          pendingGalleryPhoto = "";
          const u = new URL(location.href);
          if (u.searchParams.has("photo")) {
            u.searchParams.delete("photo");
            history.replaceState(history.state, "", u.pathname + u.search + u.hash);
          }
          const i = items.findIndex((g) => String(g.id) === String(id));
          if (i >= 0) openGalleryViewer(i, document.querySelector('[data-gal-open="' + i + '"]'));
          else {
            const grid = document.querySelector(".gallery-grid");
            if (grid) grid.scrollIntoView({ block: "center" });
          }
        }, 0);
      }
      return;
    }
    const uid = state.session && state.session.user && state.session.user.id;
    const valid = state.session && uid === gv.userId && state.activeMembership &&
      state.activeMembership.status === "approved" && state.activeMembership.krt_id === gv.krtId && state.tab === "about";
    if (!valid) {
      const v = gv;
      if (history.state && history.state.rtGallery === v.token) {
        history.replaceState(galleryBaseState(history.state), "", location.href);
      }
      destroyGalleryViewer();
      return;
    }
    const items = (state.about && state.about.gallery) || [];
    const sig = (a) => a.map((g) => [g.id, g.photo_path, g.caption, g.created_at].join("|")).join("\n");
    if (sig(items) !== sig(gv.items)) {
      if (!items.length) { closeGalleryViewer(); return; }
      const id = gv.items[gv.index].id;
      gv.items = items.slice();
      const i = items.findIndex((g) => g.id === id);
      gvShow(i >= 0 ? i : Math.min(gv.index, items.length - 1));
    } else if (gv.lang !== state.lang) {
      gv.root.querySelector(".gv-status").textContent = "";
      gvLabel();
    }
  }

  document.addEventListener("keydown", (e) => {
    if (!gv) return;
    if (e.key === "Escape") { e.preventDefault(); closeGalleryViewer(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); gvShow(gv.index - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); gvShow(gv.index + 1); }
    else if ((e.key === "+" || e.key === "=") && !(e.target && e.target.matches("input"))) { e.preventDefault(); gvZoomAt(gv.scale + 0.5, { x: 0, y: 0 }, true); }
    else if (e.key === "-" && !(e.target && e.target.matches("input"))) { e.preventDefault(); gvZoomAt(gv.scale - 0.5, { x: 0, y: 0 }, true); }
    else if (e.key === "Tab") {
      const focusable = Array.from(gv.root.querySelectorAll("button, input")).filter((el) => !el.disabled && el.getClientRects().length);
      if (!focusable.length) { e.preventDefault(); return; }
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || !gv.root.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !gv.root.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
  });
  window.addEventListener("resize", () => { if (gv) gvApply(false); });

  /* ---------- D'Kebun Komuniti ---------- */
  function toLocalInput(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const s = d.toLocaleString("sv-SE", { timeZone: "Asia/Kuala_Lumpur" });
    return s.slice(0, 16).replace(" ", "T");
  }
  function renderGarden() {
    const d = state.garden || { posts: [] };
    const comm = isCommittee();
    const e = state.gardenEdit || {};
    const posts = d.posts || [];
    const form = comm && state.gardenForm ? '<div class="card"><h3 class="card-title">' + esc(e.id ? t("gardenEditPost") : t("gardenNewPost")) + '</h3><form id="gardenForm"><input type="hidden" id="gId" value="' + esc(e.id || "") + '" />' +
      '<div class="field"><label for="gCrop">' + esc(t("gardenCrop")) + '</label><input id="gCrop" type="text" required list="cropList" value="' + esc(e.crop || "") + '" /><datalist id="cropList"><option value="Timun Jepun"></option><option value="Terung"></option><option value="Serai"></option><option value="Tebu Hitam"></option><option value="Kangkung"></option></datalist></div>' +
      '<div class="field"><label for="gQty">' + esc(t("gardenQty")) + '</label><input id="gQty" type="text" value="' + esc(e.quantity || "") + '" placeholder="cth. 5 kg / 20 ikat" /></div>' +
      '<div class="field"><label for="gPickup">' + esc(t("gardenPickup")) + '</label><input id="gPickup" type="datetime-local" value="' + esc(toLocalInput(e.pickup_at)) + '" /></div>' +
      '<div class="field"><label for="gLoc">' + esc(t("gardenLocation")) + '</label><input id="gLoc" type="text" value="' + esc(e.location || t("gardenDefaultLoc")) + '" /></div>' +
      '<div class="field"><label for="gNotes">' + esc(t("srsNotes")) + '</label><textarea id="gNotes" rows="2">' + esc(e.notes || "") + '</textarea></div>' +
      (e.id ? '<div class="field"><label for="gStatus">' + esc(t("lblStatus")) + '</label><select id="gStatus"><option value="open" ' + (e.status !== "closed" ? "selected" : "") + '>' + esc(t("gardenOpen")) + '</option><option value="closed" ' + (e.status === "closed" ? "selected" : "") + '>' + esc(t("gardenClosed")) + '</option></select></div>' : "") +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="gardenCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";
    const card = (p) => {
      const reqs = p.requests || [];
      let act = "";
      if (p.my_status === "requested") act = '<span class="badge badge-warn">' + esc(t("gardenRequested")) + '</span><button type="button" class="btn btn-outline btn-sm" data-g-cancel="' + esc(p.id) + '">' + esc(t("btnCancel")) + '</button>';
      else if (p.my_status === "given") act = '<span class="badge badge-ok">' + esc(t("gardenGiven")) + '</span>';
      else if (p.status === "open") act = '<button type="button" class="btn btn-cta btn-sm" data-g-req="' + esc(p.id) + '">' + icon("leaf", "ic-sm") + esc(t("gardenRequest")) + '</button>';
      if (comm) act += '<button type="button" class="btn btn-outline btn-sm" data-g-edit="' + esc(p.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button><button type="button" class="btn btn-danger btn-sm" data-g-del="' + esc(p.id) + '">' + icon("trash", "ic-sm") + '</button>';
      return '<div class="card garden-card"><div class="row"><strong style="font-size:1.05rem">' + icon("leaf", "ic-sm") + ' ' + esc(p.crop) + '</strong><span class="badge ' + (p.status === "open" ? "badge-ok" : "badge-neutral") + '">' + esc(p.status === "open" ? t("gardenOpen") : t("gardenClosed")) + '</span></div>' +
        (p.quantity ? '<div class="small" style="margin-top:4px"><b>' + esc(t("gardenQty")) + ':</b> ' + esc(p.quantity) + '</div>' : "") +
        (p.pickup_at ? '<div class="small"><b>' + esc(t("gardenPickup")) + ':</b> ' + esc(fmtDate(p.pickup_at)) + '</div>' : "") +
        '<div class="small muted">' + icon("pin", "ic-sm") + ' ' + esc(p.location) + '</div>' +
        (p.notes ? '<p class="small" style="margin:6px 0 0">' + esc(p.notes) + '</p>' : "") +
        '<div class="small muted" style="margin-top:4px">' + p.request_count + ' ' + esc(t("gardenRequestsCount")) + '</div>' +
        (comm && reqs.length ? '<div class="srs-people">' + reqs.map((r) => '<div class="srs-person"><span class="avatar sm">' + initials(r.full_name) + '</span><span style="flex:1;min-width:0">' + esc(r.full_name || "—") + '<span class="muted small" style="display:block">' + esc(r.unit_address || "") + (r.phone ? " • " + esc(r.phone) : "") + '</span></span>' +
          (r.status === "given" ? '<span class="badge badge-ok">' + esc(t("gardenGiven")) + '</span><button type="button" class="btn btn-ghost btn-sm" data-g-mark="requested" data-rid="' + esc(r.id) + '">' + esc(t("gardenUndo")) + '</button>'
            : '<button type="button" class="btn btn-ok btn-sm" data-g-mark="given" data-rid="' + esc(r.id) + '">' + icon("check", "ic-sm") + esc(t("gardenMarkGiven")) + '</button>') + '</div>').join("") + '</div>' : "") +
        '<div class="btn-row" style="align-items:center">' + act + '</div></div>';
    };
    return backBtn("home") +
      pageHead(t("communitySection"), esc(t("gardenTitle")), comm ? '<button type="button" class="btn btn-primary btn-sm" id="gardenNewBtn">' + icon("plus", "ic-sm") + esc(t("gardenNewPost")) + '</button>' : "") +
      '<div class="card garden-about"><div class="ga-ico">' + icon("leaf") + '</div><p class="prewrap" style="margin:0">' + esc(d.garden_about || t("gardenAboutFallback")) + '</p></div>' +
      form +
      '<div class="section-head"><span class="eyebrow">' + esc(t("gardenHarvests")) + '</span></div>' +
      (posts.length ? posts.map(card).join("") : emptyState("leaf", t("gardenNoPosts")));
  }
  function bindGardenEvents() {
    const reload = async () => { await loadTabData("garden"); render(); };
    const krtId = state.activeMembership.krt_id;
    document.getElementById("gardenNewBtn")?.addEventListener("click", () => { state.gardenForm = true; state.gardenEdit = null; render(); });
    document.getElementById("gardenCancelForm")?.addEventListener("click", () => { state.gardenForm = false; state.gardenEdit = null; render(); });
    document.querySelectorAll("[data-g-edit]").forEach((b) => b.addEventListener("click", () => { state.gardenEdit = (state.garden.posts || []).find((p) => p.id === b.dataset.gEdit) || null; state.gardenForm = true; render(); window.scrollTo(0, 0); }));
    document.getElementById("gardenForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pk = document.getElementById("gPickup").value;
      try {
        await rpc("rt_save_garden_post", { p_krt_id: krtId, p_id: document.getElementById("gId").value || null, p_crop: document.getElementById("gCrop").value.trim(), p_quantity: document.getElementById("gQty").value.trim(),
          p_pickup_at: pk ? new Date(pk + ":00+08:00").toISOString() : null, p_location: document.getElementById("gLoc").value.trim(), p_notes: document.getElementById("gNotes").value.trim(), p_status: document.getElementById("gStatus")?.value || null });
        state.gardenForm = false; state.gardenEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-g-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_garden_post", { p_id: b.dataset.gDel }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-g-req]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await rpc("rt_request_garden_share", { p_post_id: b.dataset.gReq, p_cancel: false }); showToast(t("gardenRequestedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); b.disabled = false; }
    }));
    document.querySelectorAll("[data-g-cancel]").forEach((b) => b.addEventListener("click", async () => {
      try { await rpc("rt_request_garden_share", { p_post_id: b.dataset.gCancel, p_cancel: true }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-g-mark]").forEach((b) => b.addEventListener("click", async () => {
      try { await rpc("rt_mark_garden_request", { p_request_id: b.dataset.rid, p_status: b.dataset.gMark }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
  }

  /* ---------- Info Undang-undang ---------- */
  function renderLegal() {
    const d = state.legal || { cards: [] };
    const comm = isCommittee();
    const e = state.legalEdit || {};
    const form = comm && state.legalForm ? '<div class="card"><form id="legalForm"><input type="hidden" id="lgId" value="' + esc(e.id || "") + '" />' +
      '<div class="field"><label for="lgTitle">' + esc(t("legalCardTitle")) + '</label><input id="lgTitle" type="text" required value="' + esc(e.title || "") + '" /></div>' +
      '<div class="field"><label for="lgBody">' + esc(t("legalCardBody")) + '</label><textarea id="lgBody" rows="6" required>' + esc(e.body || "") + '</textarea></div>' +
      '<div class="field"><label for="lgSrc">' + esc(t("legalSource")) + '</label><input id="lgSrc" type="text" value="' + esc(e.source_label || "") + '" /></div>' +
      '<div class="field"><label for="lgUrl">' + esc(t("legalSourceUrl")) + '</label><input id="lgUrl" type="url" value="' + esc(e.source_url || "") + '" placeholder="https://" /></div>' +
      '<div class="field"><label for="lgSort">' + esc(t("sortOrder")) + '</label><input id="lgSort" type="number" value="' + esc(e.sort_order || 100) + '" /></div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="legalCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";
    return backBtn("home") +
      pageHead(t("communitySection"), esc(t("legalTitle")), comm ? '<button type="button" class="btn btn-primary btn-sm" id="legalNewBtn">' + icon("plus", "ic-sm") + esc(t("btnAdd")) + '</button>' : "") +
      '<div class="note-box amber">' + icon("info", "ic-sm") + '<span>' + esc(t("legalDisclaimer")) + '</span></div>' +
      form +
      ((d.cards || []).length ? d.cards.map((c) => '<div class="card legal-card"><div class="row" style="align-items:flex-start"><h3 class="card-title" style="margin:0">' + esc(c.title) + '</h3><span class="legal-ico">' + icon(/bakar/i.test(c.title) ? "flame" : /sampah/i.test(c.title) ? "trash" : "scale") + '</span></div>' +
        '<p class="prewrap" style="margin:8px 0 0">' + esc(c.body) + '</p>' +
        (c.source_label || safeUrl(c.source_url) ? '<div class="small muted" style="margin-top:8px">' + esc(t("legalSource")) + ': ' + (safeUrl(c.source_url) ? '<a href="' + esc(safeUrl(c.source_url)) + '" target="_blank" rel="noopener">' + esc(c.source_label || c.source_url) + '</a>' : esc(c.source_label)) + '</div>' : "") +
        (comm ? '<div class="btn-row"><button type="button" class="btn btn-outline btn-sm" data-lg-edit="' + esc(c.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button><button type="button" class="btn btn-danger btn-sm" data-lg-del="' + esc(c.id) + '">' + icon("trash", "ic-sm") + '</button></div>' : "") +
        '</div>').join("") : emptyState("scale", t("legalNoCards")));
  }
  function bindLegalEvents() {
    const reload = async () => { await loadTabData("legal"); render(); };
    document.getElementById("legalNewBtn")?.addEventListener("click", () => { state.legalForm = true; state.legalEdit = null; render(); });
    document.getElementById("legalCancelForm")?.addEventListener("click", () => { state.legalForm = false; state.legalEdit = null; render(); });
    document.querySelectorAll("[data-lg-edit]").forEach((b) => b.addEventListener("click", () => { state.legalEdit = (state.legal.cards || []).find((c) => c.id === b.dataset.lgEdit) || null; state.legalForm = true; render(); window.scrollTo(0, 0); }));
    document.getElementById("legalForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_save_legal_card", { p_krt_id: state.activeMembership.krt_id, p_id: document.getElementById("lgId").value || null, p_title: document.getElementById("lgTitle").value.trim(), p_body: document.getElementById("lgBody").value.trim(),
          p_source_label: document.getElementById("lgSrc").value.trim(), p_source_url: document.getElementById("lgUrl").value.trim(), p_sort_order: Number(document.getElementById("lgSort").value) || 100 });
        state.legalForm = false; state.legalEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-lg-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_legal_card", { p_id: b.dataset.lgDel }); showToast(t("savedOk"), "ok"); await reload(); } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
  }


  /* ---------- Tinjauan / Surveys ---------- */
  function renderPolls() {
    const d = state.polls || { polls: [] };
    const comm = isCommittee();
    const e = state.pollEdit || {};
    const optText = Array.isArray(e.options) ? e.options.join("\n") : "";
    const form = comm && state.pollForm ? '<div class="card"><h3 class="card-title">' + esc(e.id ? L("Sunting Tinjauan", "Edit Survey") : L("Cipta Tinjauan Baru", "Create New Survey")) + '</h3><form id="pollForm"><input type="hidden" id="plId" value="' + esc(e.id || "") + '" />' +
      '<div class="field"><label for="plQ">' + esc(L("Soalan Tinjauan", "Survey Question")) + '</label><input id="plQ" type="text" required minlength="3" value="' + esc(e.question || "") + '" placeholder="' + esc(L("cth. Tarikh Gotong-Royong Perdana?", "e.g. Gotong-Royong date?")) + '" /></div>' +
      '<div class="field"><label for="plOpts">' + esc(L("Pilihan Jawapan (satu pilihan setiap baris, min 2)", "Options (one per line, min 2)")) + '</label><textarea id="plOpts" rows="4" required placeholder="Ahad 8 pagi&#10;Sabtu 8 pagi&#10;Ahad 5 petang">' + esc(optText) + '</textarea></div>' +
      '<div class="two-col"><div class="field"><label for="plOpen">' + esc(L("Tarikh Buka", "Opens At")) + '</label><input id="plOpen" type="datetime-local" value="' + esc(toLocalInput(e.opens_at)) + '" /></div>' +
      '<div class="field"><label for="plClose">' + esc(L("Tarikh Tutup (pilihan)", "Closes At (optional)")) + '</label><input id="plClose" type="datetime-local" value="' + esc(toLocalInput(e.closes_at)) + '" /></div></div>' +
      '<div class="two-col"><div class="field"><label for="plVis">' + esc(L("Papar Keputusan", "Results Visibility")) + '</label><select id="plVis">' +
        '<option value="always" ' + ((e.show_results || "always") === "always" ? "selected" : "") + '>' + esc(L("Sentiasa papar", "Always visible")) + '</option>' +
        '<option value="after_vote" ' + (e.show_results === "after_vote" ? "selected" : "") + '>' + esc(L("Selepas menjawab", "After responding")) + '</option>' +
        '<option value="after_close" ' + (e.show_results === "after_close" ? "selected" : "") + '>' + esc(L("Selepas ditutup", "After closing")) + '</option>' +
        '<option value="committee_only" ' + (e.show_results === "committee_only" ? "selected" : "") + '>' + esc(L("AJK sahaja", "Committee only")) + '</option>' +
      '</select></div>' +
      (e.id ? '<div class="field"><label for="plSt">' + esc(t("lblStatus")) + '</label><select id="plSt"><option value="open" ' + (e.status !== "closed" ? "selected" : "") + '>' + esc(L("Dibuka", "Open")) + '</option><option value="closed" ' + (e.status === "closed" ? "selected" : "") + '>' + esc(L("Ditutup", "Closed")) + '</option></select></div>' : '<div></div>') + '</div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(e.id ? t("btnSave") : L("Buat Tinjauan", "Create Survey")) + '</button><button type="button" class="btn btn-outline" id="pollCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";

    const card = (p) => {
      const opts = Array.isArray(p.options) ? p.options : [];
      const counts = Array.isArray(p.counts) ? p.counts : null;
      const tot = p.total_votes || 0;
      const canVote = p.is_active && p.my_vote === null;
      const rows = opts.map((opt, idx) => {
        const c = counts ? (counts[idx] || 0) : null;
        const pct = c !== null && tot > 0 ? Math.round((c / tot) * 100) : 0;
        const mine = p.my_vote === idx;
        if (canVote) {
          return '<button type="button" class="poll-opt-btn" data-vote-poll="' + esc(p.id) + '" data-vote-idx="' + idx + '"><span>' + esc(opt) + '</span>' + (c !== null ? '<span class="muted small">' + c + ' (' + pct + '%)</span>' : '') + '</button>';
        }
        return '<div class="poll-bar-row' + (mine ? ' mine' : '') + '"><div class="poll-bar-top"><span>' + (mine ? icon("checkCircle", "ic-sm") + ' ' : '') + esc(opt) + '</span>' +
          (c !== null ? '<strong>' + c + ' (' + pct + '%)</strong>' : '') + '</div>' +
          (c !== null ? '<div class="poll-bar-track"><div class="poll-bar-fill" style="width:' + pct + '%"></div></div>' : '') + '</div>';
      }).join("");
      return '<div class="card poll-card"><div class="row" style="align-items:flex-start"><strong style="font-size:1.05rem;flex:1">' + esc(p.question) + '</strong>' +
        '<span class="badge ' + (p.is_active ? "badge-ok" : "badge-neutral") + '">' + esc(p.is_active ? L("Dibuka", "Open") : L("Ditutup", "Closed")) + '</span></div>' +
        '<div class="muted small" style="margin:4px 0 10px">' + tot + ' ' + esc(L("jawapan", tot === 1 ? "response" : "responses")) + (p.closes_at ? ' • ' + esc(L("Tutup", "Closes")) + ' ' + esc(fmtDate(p.closes_at)) : '') + '</div>' +
        (canVote ? '<div class="muted small" style="margin-bottom:8px">' + esc(L("Jawab dengan memilih satu pilihan:", "Respond by selecting one option:")) + '</div>' : '') +
        rows +
        (p.my_vote !== null && !counts ? '<div class="muted small" style="margin-top:6px">' + esc(L("Jawapan anda direkodkan. Keputusan disembunyikan mengikut tetapan AJK.", "Your response is recorded. Results are hidden per committee setting.")) + '</div>' : '') +
        (comm ? '<div class="btn-row"><button type="button" class="btn btn-outline btn-sm" data-pl-csv="' + esc(p.id) + '">' + icon("download", "ic-sm") + 'CSV</button>' +
          '<button type="button" class="btn btn-outline btn-sm" data-pl-edit="' + esc(p.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button>' +
          '<button type="button" class="btn btn-danger btn-sm" data-pl-del="' + esc(p.id) + '">' + icon("trash", "ic-sm") + esc(t("btnDelete")) + '</button></div>' : '') + '</div>';
    };

    return backBtn("home") +
      pageHead(t("communitySection"), esc(L("Tinjauan Pendapat", "Opinion Survey")), comm ? '<button type="button" class="btn btn-primary btn-sm" id="pollNewBtn">' + icon("plus", "ic-sm") + esc(L("Buat Tinjauan", "New Survey")) + '</button>' : "", L("Kongsi pendapat anda — setiap penduduk berdaftar boleh menjawab sekali.", "Share your opinion — each registered resident can respond once.")) +
      form +
      ((d.polls || []).length ? d.polls.map(card).join("") : emptyState("clipboard", L("Belum ada tinjauan buat masa ini.", "No surveys yet.")));
  }

  function surveyError(err) {
    const msg = err && err.message ? err.message : "";
    if (msg === "Poll not found") return L("Tinjauan tidak ditemui.", "Survey not found.");
    if (msg === "Poll is closed") return L("Tinjauan ini telah ditutup atau belum dibuka.", "This survey is closed or not yet open.");
    if (msg === "Anda sudah mengundi untuk undian ini." || msg === "Anda sudah menjawab tinjauan ini.") return L("Anda sudah menjawab tinjauan ini.", "You have already responded to this survey.");
    return msg;
  }

  function bindPollsEvents() {
    const reload = async () => { await loadTabData("polls"); render(); };
    document.getElementById("pollNewBtn")?.addEventListener("click", () => { state.pollForm = true; state.pollEdit = null; render(); });
    document.getElementById("pollCancelForm")?.addEventListener("click", () => { state.pollForm = false; state.pollEdit = null; render(); });
    document.querySelectorAll("[data-pl-edit]").forEach((b) => b.addEventListener("click", () => {
      state.pollEdit = (state.polls.polls || []).find((p) => p.id === b.dataset.plEdit) || null;
      state.pollForm = true; render(); window.scrollTo(0, 0);
    }));
    document.getElementById("pollForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const opts = document.getElementById("plOpts").value.split("\n").map((x) => x.trim()).filter(Boolean);
      if (opts.length < 2) { showToast(L("Masukkan sekurang-kurangnya 2 pilihan.", "Enter at least 2 options."), "error"); return; }
      const op = document.getElementById("plOpen").value;
      const cl = document.getElementById("plClose").value;
      try {
        await rpc("rt_save_poll", {
          p_krt_id: state.activeMembership.krt_id,
          p_id: document.getElementById("plId").value || null,
          p_question: document.getElementById("plQ").value.trim(),
          p_options: opts,
          p_opens_at: op ? new Date(op + ":00+08:00").toISOString() : null,
          p_closes_at: cl ? new Date(cl + ":00+08:00").toISOString() : null,
          p_show_results: document.getElementById("plVis").value,
          p_status: document.getElementById("plSt")?.value || "open"
        });
        state.pollForm = false; state.pollEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + surveyError(err), "error"); }
    });
    document.querySelectorAll("[data-vote-poll]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await rpc("rt_vote_poll", { p_poll_id: b.dataset.votePoll, p_option_index: Number(b.dataset.voteIdx) });
        showToast(L("Jawapan anda telah direkodkan!", "Your response has been recorded!"), "ok");
        await reload();
      } catch (err) { showToast(t("errGeneric") + surveyError(err), "error"); b.disabled = false; }
    }));
    document.querySelectorAll("[data-pl-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_poll", { p_id: b.dataset.plDel }); showToast(t("savedOk"), "ok"); await reload(); }
      catch (err) { showToast(t("errGeneric") + surveyError(err), "error"); }
    }));
    document.querySelectorAll("[data-pl-csv]").forEach((b) => b.addEventListener("click", () => {
      const p = (state.polls.polls || []).find((x) => x.id === b.dataset.plCsv);
      if (!p) return;
      const tot = p.total_votes || 0;
      const rows = (p.options || []).map((opt, i) => {
        const c = (p.counts && p.counts[i]) || 0;
        return [p.question, opt, c, tot > 0 ? Math.round((c / tot) * 100) + "%" : "0%"];
      });
      downloadCsv("tinjauan-" + todayStr() + ".csv", ["Soalan", "Pilihan", "Jawapan", "Peratus"], rows);
    }));
  }

  /* ---------- Tempahan Dewan / Balai ---------- */
  function renderBookings() {
    const d = state.bookings || { facilities: [], bookings: [] };
    const comm = isCommittee();
    const facs = d.facilities || [];
    const activeFacs = facs.filter((f) => f.active);
    const books = d.bookings || [];
    const fe = state.facEdit || {};

    const facForm = comm && state.facForm ? '<div class="card"><h3 class="card-title">' + esc(fe.id ? L("Sunting Kemudahan", "Edit Facility") : L("Tambah Dewan / Balai", "Add Hall / Facility")) + '</h3><form id="facForm"><input type="hidden" id="fcId" value="' + esc(fe.id || "") + '" />' +
      '<div class="field"><label for="fcName">' + esc(L("Nama Kemudahan", "Facility Name")) + '</label><input id="fcName" type="text" required value="' + esc(fe.name || "") + '" placeholder="cth. Balai Raya KRT / Dewan Serbaguna" /></div>' +
      '<div class="two-col"><div class="field"><label for="fcCap">' + esc(L("Kapasiti (orang)", "Capacity")) + '</label><input id="fcCap" type="number" min="1" value="' + esc(fe.capacity || "") + '" /></div>' +
      '<div class="field"><label for="fcLoc">' + esc(L("Lokasi", "Location")) + '</label><input id="fcLoc" type="text" value="' + esc(fe.location || "") + '" /></div></div>' +
      '<div class="field"><label for="fcDesc">' + esc(L("Penerangan / Peraturan", "Description / Rules")) + '</label><textarea id="fcDesc" rows="2">' + esc(fe.description || "") + '</textarea></div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="facCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";

    const bookForm = state.bookForm && activeFacs.length ? '<div class="card"><h3 class="card-title">' + esc(L("Mohon Tempahan", "Request Booking")) + '</h3><form id="bookForm">' +
      '<div class="field"><label for="bkFac">' + esc(L("Kemudahan", "Facility")) + '</label><select id="bkFac" required>' + activeFacs.map((f) => '<option value="' + esc(f.id) + '">' + esc(f.name) + (f.capacity ? " (" + f.capacity + " pax)" : "") + '</option>').join("") + '</select></div>' +
      '<div class="field"><label for="bkDate">' + esc(L("Tarikh", "Date")) + '</label><input id="bkDate" type="date" required value="' + esc(todayStr()) + '" min="' + esc(todayStr()) + '" /></div>' +
      '<div class="two-col"><div class="field"><label for="bkStart">' + esc(L("Masa Mula", "Start Time")) + '</label><input id="bkStart" type="time" required value="09:00" /></div>' +
      '<div class="field"><label for="bkEnd">' + esc(L("Masa Tamat", "End Time")) + '</label><input id="bkEnd" type="time" required value="12:00" /></div></div>' +
      '<div class="field"><label for="bkPurp">' + esc(L("Tujuan Tempahan", "Purpose")) + '</label><input id="bkPurp" type="text" required minlength="3" placeholder="' + esc(L("cth. Kenduri kesyukuran / Mesyuarat", "e.g. Family event / Meeting")) + '" /></div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-cta">' + icon("check", "ic-sm") + esc(L("Hantar Permohonan", "Submit Request")) + '</button><button type="button" class="btn btn-outline" id="bookCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";

    const bBadge = (st) => st === "approved" ? '<span class="badge badge-ok">' + esc(L("Diluluskan", "Approved")) + '</span>'
      : st === "rejected" ? '<span class="badge badge-danger">' + esc(L("Ditolak", "Rejected")) + '</span>'
      : st === "cancelled" ? '<span class="badge badge-neutral">' + esc(L("Dibatalkan", "Cancelled")) + '</span>'
      : '<span class="badge badge-warn">' + esc(L("Menunggu", "Pending")) + '</span>';

    const bCard = (b) => '<div class="card"><div class="row"><strong>' + esc(b.facility_name) + '</strong>' + bBadge(b.status) + '</div>' +
      '<div class="small" style="margin-top:4px">' + icon("calendar", "ic-sm") + ' ' + esc(fmtDay(b.booking_date)) + ' • ' + esc(fmtTime(b.start_time)) + '–' + esc(fmtTime(b.end_time)) + '</div>' +
      '<div class="small" style="margin-top:4px">' + esc(b.purpose) + '</div>' +
      (b.requester_name ? '<div class="muted small" style="margin-top:4px">' + esc(b.requester_name) + (b.requester_unit ? ' (' + esc(b.requester_unit) + ')' : '') + (b.requester_phone ? ' • ' + esc(b.requester_phone) : '') + '</div>' : '') +
      (b.admin_note ? '<div class="muted small" style="margin-top:4px"><em>' + esc(b.admin_note) + '</em></div>' : '') +
      '<div class="btn-row">' +
      (comm && b.status === "pending" ? '<button type="button" class="btn btn-ok btn-sm" data-bk-rev="approved" data-bid="' + esc(b.id) + '">' + icon("check", "ic-sm") + esc(t("btnApprove")) + '</button><button type="button" class="btn btn-danger btn-sm" data-bk-rev="rejected" data-bid="' + esc(b.id) + '">' + icon("x", "ic-sm") + esc(t("btnReject")) + '</button>' : '') +
      (!comm && b.is_mine && b.status === "pending" ? '<button type="button" class="btn btn-outline btn-sm" data-bk-rev="cancelled" data-bid="' + esc(b.id) + '">' + esc(t("btnCancel")) + '</button>' : '') +
      '</div></div>';

    const pending = books.filter((b) => b.status === "pending");
    const approved = books.filter((b) => b.status === "approved");
    const mine = books.filter((b) => b.is_mine);

    return backBtn("home") +
      pageHead(t("communitySection"), esc(L("Tempahan Dewan / Balai", "Hall / Facility Booking")),
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
        (activeFacs.length ? '<button type="button" class="btn btn-cta btn-sm" id="bookNewBtn">' + icon("plus", "ic-sm") + esc(L("Tempah", "Book")) + '</button>' : '') +
        (comm ? '<button type="button" class="btn btn-outline btn-sm" id="facNewBtn">' + icon("plus", "ic-sm") + esc(L("Kemudahan", "Facility")) + '</button>' : '') + '</div>',
        L("Semak jadual dan mohon tempahan kemudahan KRT. Slot diluluskan tidak boleh bertindih.", "Check schedule and request KRT facilities. Approved slots cannot double-book.")) +
      facForm + bookForm +
      '<div class="section-head"><span class="eyebrow">' + esc(L("Senarai Kemudahan", "Facilities")) + '</span></div>' +
      (facs.length ? facs.map((f) => '<div class="card"><div class="row"><strong>' + esc(f.name) + '</strong>' + (f.capacity ? '<span class="badge badge-primary badge-nodot">' + f.capacity + ' pax</span>' : '') + '</div>' +
        (f.location ? '<div class="muted small">' + icon("pin", "ic-sm") + ' ' + esc(f.location) + '</div>' : '') +
        (f.description ? '<p class="small" style="margin:6px 0 0">' + esc(f.description) + '</p>' : '') +
        (comm ? '<div class="btn-row"><button type="button" class="btn btn-outline btn-sm" data-fc-edit="' + esc(f.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button><button type="button" class="btn btn-danger btn-sm" data-fc-del="' + esc(f.id) + '">' + icon("trash", "ic-sm") + esc(t("btnDelete")) + '</button></div>' : '') + '</div>').join("")
        : emptyState("building", L("Belum ada kemudahan didaftarkan oleh AJK.", "No facilities added by committee yet."))) +
      (comm && pending.length ? '<div class="section-head"><span class="eyebrow">' + esc(L("Permohonan Menunggu Kelulusan", "Pending Requests")) + ' (' + pending.length + ')</span></div>' + pending.map(bCard).join("") : '') +
      '<div class="section-head"><span class="eyebrow">' + esc(L("Jadual Tempahan Diluluskan", "Approved Schedule")) + '</span></div>' +
      (approved.length ? approved.map(bCard).join("") : emptyState("calendar", L("Tiada tempahan diluluskan buat masa ini.", "No approved bookings yet."))) +
      (!comm && mine.length ? '<div class="section-head"><span class="eyebrow">' + esc(L("Tempahan Saya", "My Bookings")) + '</span></div>' + mine.map(bCard).join("") : '');
  }

  function bindBookingsEvents() {
    const reload = async () => { await loadTabData("bookings"); render(); };
    document.getElementById("facNewBtn")?.addEventListener("click", () => { state.facForm = true; state.facEdit = null; state.bookForm = false; render(); });
    document.getElementById("facCancelForm")?.addEventListener("click", () => { state.facForm = false; state.facEdit = null; render(); });
    document.getElementById("bookNewBtn")?.addEventListener("click", () => { state.bookForm = true; state.facForm = false; render(); });
    document.getElementById("bookCancelForm")?.addEventListener("click", () => { state.bookForm = false; render(); });
    document.querySelectorAll("[data-fc-edit]").forEach((b) => b.addEventListener("click", () => {
      state.facEdit = (state.bookings.facilities || []).find((f) => f.id === b.dataset.fcEdit) || null;
      state.facForm = true; state.bookForm = false; render(); window.scrollTo(0, 0);
    }));
    document.getElementById("facForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_save_facility", {
          p_krt_id: state.activeMembership.krt_id,
          p_id: document.getElementById("fcId").value || null,
          p_name: document.getElementById("fcName").value.trim(),
          p_description: document.getElementById("fcDesc").value.trim(),
          p_capacity: document.getElementById("fcCap").value ? Number(document.getElementById("fcCap").value) : null,
          p_location: document.getElementById("fcLoc").value.trim(),
          p_active: true
        });
        state.facForm = false; state.facEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-fc-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_facility", { p_id: b.dataset.fcDel }); showToast(t("savedOk"), "ok"); await reload(); }
      catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.getElementById("bookForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        await rpc("rt_create_booking", {
          p_facility_id: document.getElementById("bkFac").value,
          p_booking_date: document.getElementById("bkDate").value,
          p_start_time: document.getElementById("bkStart").value,
          p_end_time: document.getElementById("bkEnd").value,
          p_purpose: document.getElementById("bkPurp").value.trim()
        });
        state.bookForm = false; showToast(L("Permohonan tempahan dihantar!", "Booking request submitted!"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); btn.disabled = false; }
    });
    document.querySelectorAll("[data-bk-rev]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await rpc("rt_review_booking", { p_booking_id: b.dataset.bid, p_status: b.dataset.bkRev, p_admin_note: null });
        showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); b.disabled = false; }
    }));
  }

  /* ---------- Senarai Kebajikan (AJK Sahaja) ---------- */
  const WELFARE_CATS = [
    ["oku", "OKU", "OKU / PWD"],
    ["warga_emas", "Warga Emas", "Senior Citizen"],
    ["ibu_tunggal", "Ibu Tunggal", "Single Mother"],
    ["b40", "B40", "B40"],
    ["lain-lain", "Lain-lain", "Others"]
  ];
  function welfareCatLabel(cat) {
    const f = WELFARE_CATS.find((x) => x[0] === cat);
    return f ? L(f[1], f[2]) : cat;
  }

  function renderWelfare() {
    if (!isCommittee()) return backBtn("home") + emptyState("shield", L("Akses AJK sahaja.", "Committee access only."));
    const d = state.welfare || { households: [] };
    const all = d.households || [];
    const filter = state.welfareFilter || "all";
    const list = all.filter((h) => filter === "all" || h.category === filter);
    const e = state.welfareEdit || {};

    const form = state.welfareForm ? '<div class="card"><h3 class="card-title">' + esc(e.id ? L("Sunting Isi Rumah", "Edit Household") : L("Tambah Isi Rumah Kebajikan", "Add Welfare Household")) + '</h3><form id="welfareForm"><input type="hidden" id="wfId" value="' + esc(e.id || "") + '" />' +
      '<div class="field"><label for="wfName">' + esc(L("Nama Ketua Isi Rumah / Penerima", "Household / Recipient Name")) + '</label><input id="wfName" type="text" required value="' + esc(e.household_name || "") + '" /></div>' +
      '<div class="field"><label for="wfAddr">' + esc(L("Alamat", "Address")) + '</label><input id="wfAddr" type="text" required value="' + esc(e.address || "") + '" /></div>' +
      '<div class="two-col"><div class="field"><label for="wfPhone">' + esc(t("phone")) + '</label><input id="wfPhone" type="tel" value="' + esc(e.phone || "") + '" /></div>' +
      '<div class="field"><label for="wfCat">' + esc(t("catLabel")) + '</label><select id="wfCat">' + WELFARE_CATS.map(([k, ms, en]) => '<option value="' + k + '" ' + ((e.category || "b40") === k ? "selected" : "") + '>' + esc(L(ms, en)) + '</option>').join("") + '</select></div></div>' +
      '<div class="field"><label for="wfNeeds">' + esc(L("Keperluan Utama", "Primary Needs")) + '</label><input id="wfNeeds" type="text" value="' + esc(e.needs || "") + '" placeholder="' + esc(L("cth. Bakul makanan, lampin, ubat", "e.g. Food basket, medicine")) + '" /></div>' +
      '<div class="field"><label for="wfLast">' + esc(L("Tarikh Bantuan Terakhir", "Last Assistance Date")) + '</label><input id="wfLast" type="date" value="' + esc(e.last_assistance_date || "") + '" /></div>' +
      '<div class="field"><label for="wfNotes">' + esc(L("Catatan Sulit AJK", "Committee Notes")) + '</label><textarea id="wfNotes" rows="2">' + esc(e.notes || "") + '</textarea></div>' +
      '<div class="btn-row"><button type="submit" class="btn btn-primary">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline" id="wfCancelForm">' + esc(t("btnCancel")) + '</button></div></form></div>' : "";

    const card = (h) => {
      const logs = h.logs || [];
      const logging = state.welfareLogFor === h.id;
      return '<div class="card"><div class="row"><strong>' + esc(h.household_name) + '</strong><span class="badge badge-primary badge-nodot">' + esc(welfareCatLabel(h.category)) + '</span></div>' +
        '<div class="muted small" style="margin-top:4px">' + icon("pin", "ic-sm") + ' ' + esc(h.address) + (h.phone ? ' • <a href="tel:' + esc(cleanTel(h.phone)) + '">' + esc(h.phone) + '</a>' : '') + '</div>' +
        (h.needs ? '<div class="small" style="margin-top:6px"><strong>' + esc(L("Keperluan", "Needs")) + ':</strong> ' + esc(h.needs) + '</div>' : '') +
        (h.notes ? '<div class="muted small" style="margin-top:4px">' + esc(h.notes) + '</div>' : '') +
        '<div class="small" style="margin-top:6px"><strong>' + esc(L("Bantuan Terakhir", "Last Assistance")) + ':</strong> ' + (h.last_assistance_date ? esc(fmtDay(h.last_assistance_date)) : '—') + '</div>' +
        (logging ? '<form class="ajk-panel" data-wf-log-form="' + esc(h.id) + '" style="margin-top:10px">' +
          '<div class="two-col"><div class="field"><label class="small">' + esc(L("Tarikh", "Date")) + '</label><input type="date" name="dt" required value="' + esc(todayStr()) + '" /></div>' +
          '<div class="field"><label class="small">' + esc(L("Bantuan / Jumlah", "Item / Amount")) + '</label><input type="text" name="item" required placeholder="Bakul makanan / RM200" /></div></div>' +
          '<div class="field"><label class="small">' + esc(L("Catatan", "Notes")) + '</label><input type="text" name="notes" /></div>' +
          '<div class="btn-row"><button type="submit" class="btn btn-ok btn-sm">' + icon("check", "ic-sm") + esc(t("btnSave")) + '</button><button type="button" class="btn btn-outline btn-sm" id="wfLogCancel">' + esc(t("btnCancel")) + '</button></div></form>' : '') +
        (logs.length ? '<details class="hist" style="margin-top:8px"><summary>' + icon("history", "ic-sm") + esc(L("Log Bantuan", "Assistance Log")) + ' (' + logs.length + ')</summary><div style="margin-top:6px">' +
          logs.map((l) => '<div class="history-item"><strong>' + esc(l.item_or_amount) + '</strong> <span class="muted small">• ' + esc(fmtDay(l.assistance_date)) + (l.recorded_by_name ? ' • ' + esc(l.recorded_by_name) : '') + '</span>' + (l.notes ? '<div>' + esc(l.notes) + '</div>' : '') + '</div>').join("") + '</div></details>' : '') +
        '<div class="btn-row">' +
        '<button type="button" class="btn btn-ok btn-sm" data-wf-log="' + esc(h.id) + '">' + icon("plus", "ic-sm") + esc(L("Rekod Bantuan", "Log Assistance")) + '</button>' +
        '<button type="button" class="btn btn-outline btn-sm" data-wf-edit="' + esc(h.id) + '">' + icon("edit", "ic-sm") + esc(t("btnEdit")) + '</button>' +
        '<button type="button" class="btn btn-danger btn-sm" data-wf-del="' + esc(h.id) + '">' + icon("trash", "ic-sm") + esc(t("btnDelete")) + '</button></div></div>';
    };

    return backBtn("ajk") +
      pageHead(t("navAjk"), esc(L("Senarai Kebajikan", "Welfare List")),
        '<div style="display:flex;gap:6px"><button type="button" class="btn btn-primary btn-sm" id="wfNewBtn">' + icon("plus", "ic-sm") + esc(t("btnAdd")) + '</button>' +
        (all.length ? '<button type="button" class="btn btn-outline btn-sm" id="wfCsvBtn">' + icon("download", "ic-sm") + 'CSV</button>' : '') + '</div>',
        L("Sulit — Akses AJK KRT sahaja.", "Confidential — KRT committee access only.")) +
      '<div class="note-box amber">' + icon("info", "ic-sm") + '<span>' + esc(L("Notis PDPA: Rekod kebajikan ini mengandungi data peribadi sensitif. Hanya untuk kegunaan penyaluran bantuan oleh AJK KRT dan dilarang dikongsi secara umum.", "PDPA Notice: This welfare register contains sensitive personal data. Strictly for committee assistance coordination and must not be shared publicly.")) + '</span></div>' +
      form +
      '<div class="chips">' + [["all", "Semua", "All"], ...WELFARE_CATS].map(([k, ms, en]) =>
        '<button type="button" class="chip ' + (filter === k ? "active" : "") + '" data-wfilter="' + k + '">' + esc(L(ms, en)) + '</button>'
      ).join("") + '</div>' +
      (list.length ? list.map(card).join("") : emptyState("users", L("Tiada rekod kebajikan.", "No welfare records.")));
  }

  function bindWelfareEvents() {
    const reload = async () => { await loadTabData("welfare"); render(); };
    document.getElementById("wfNewBtn")?.addEventListener("click", () => { state.welfareForm = true; state.welfareEdit = null; render(); });
    document.getElementById("wfCancelForm")?.addEventListener("click", () => { state.welfareForm = false; state.welfareEdit = null; render(); });
    document.querySelectorAll("[data-wfilter]").forEach((b) => b.addEventListener("click", () => { state.welfareFilter = b.dataset.wfilter; render(); }));
    document.querySelectorAll("[data-wf-edit]").forEach((b) => b.addEventListener("click", () => {
      state.welfareEdit = (state.welfare.households || []).find((h) => h.id === b.dataset.wfEdit) || null;
      state.welfareForm = true; render(); window.scrollTo(0, 0);
    }));
    document.getElementById("welfareForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_save_welfare_household", {
          p_krt_id: state.activeMembership.krt_id,
          p_id: document.getElementById("wfId").value || null,
          p_household_name: document.getElementById("wfName").value.trim(),
          p_address: document.getElementById("wfAddr").value.trim(),
          p_phone: document.getElementById("wfPhone").value.trim(),
          p_category: document.getElementById("wfCat").value,
          p_needs: document.getElementById("wfNeeds").value.trim(),
          p_notes: document.getElementById("wfNotes").value.trim(),
          p_last_assistance_date: document.getElementById("wfLast").value || null
        });
        state.welfareForm = false; state.welfareEdit = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
    document.querySelectorAll("[data-wf-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(t("confirmDelete"))) return;
      try { await rpc("rt_delete_welfare_household", { p_id: b.dataset.wfDel }); showToast(t("savedOk"), "ok"); await reload(); }
      catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.querySelectorAll("[data-wf-log]").forEach((b) => b.addEventListener("click", () => {
      state.welfareLogFor = b.dataset.wfLog; render();
    }));
    document.getElementById("wfLogCancel")?.addEventListener("click", () => { state.welfareLogFor = null; render(); });
    document.querySelectorAll("[data-wf-log-form]").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await rpc("rt_add_welfare_log", {
          p_household_id: f.dataset.wfLogForm,
          p_assistance_date: f.querySelector('[name="dt"]').value || todayStr(),
          p_item_or_amount: f.querySelector('[name="item"]').value.trim(),
          p_notes: f.querySelector('[name="notes"]').value.trim()
        });
        state.welfareLogFor = null; showToast(t("savedOk"), "ok"); await reload();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    }));
    document.getElementById("wfCsvBtn")?.addEventListener("click", () => {
      const rows = (state.welfare.households || []).map((h) => [
        h.household_name, h.address, h.phone || "", welfareCatLabel(h.category), h.needs || "", h.notes || "", h.last_assistance_date || "", (h.logs || []).length
      ]);
      downloadCsv("kebajikan-krt-" + todayStr() + ".csv", ["Nama", "Alamat", "Telefon", "Kategori", "Keperluan", "Catatan", "Bantuan Terakhir", "Bil. Log"], rows);
    });
  }

  /* ---------- QR registration poster ---------- */
  function registerUrl(krtId) {
    const base = location.origin + location.pathname.replace(/index\.html$/, "");
    return base + "?krt=" + encodeURIComponent(krtId) + "&register=1";
  }
  function qrSvg(text, px) {
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const quiet = 4;
    let path = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += "M" + (c + quiet) + " " + (r + quiet) + "h1v1h-1z";
    const size = n + quiet * 2;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" width="' + px + '" height="' + px + '" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#1E1B4B"/></svg>';
  }
  function posterHtml(k) {
    const url = registerUrl(k.id);
    const name = k.name || state.activeMembership.krt_name;
    const benefits = [t("posterB1"), t("posterB2"), t("posterB3"), t("posterB4")];
    return '<div class="poster" id="posterSheet"><div class="poster-top"><img src="' + LOCKUP_SRC + '" alt="" crossorigin="anonymous" /></div>' +
      '<div class="poster-title">' + esc(t("posterTitle")) + '<br/><span>' + esc(k.short_name || name) + '</span></div>' +
      '<div class="poster-qr">' + qrSvg(url, 260) + '</div>' +
      '<div class="poster-scan">' + esc(t("posterScan")) + '</div>' +
      '<ul class="poster-benefits">' + benefits.map((b) => '<li>' + esc(b) + '</li>').join("") + '</ul>' +
      '<div class="poster-url">' + esc(url.replace(/^https?:\/\//, "")) + '</div>' +
      (k.contact_phone ? '<div class="poster-foot">' + esc(t("pageContact")) + ': ' + esc(k.contact_phone) + '</div>' : "") + '</div>';
  }
  function renderPoster() {
    const k = (state.bundle && state.bundle.krt) || {};
    let body;
    try { body = posterHtml(k); } catch (err) { body = '<div class="card">' + esc(t("errGeneric") + err.message) + '</div>'; }
    return '<div class="no-print">' + backBtn("ajk") +
      pageHead(t("ajkTabSettings"), esc(t("posterMenu")), "", t("posterSub")) +
      '<div class="btn-row" style="margin-bottom:12px"><button type="button" class="btn btn-primary" id="posterPrint">' + icon("printer", "ic-sm") + esc(t("posterPrint")) + '</button>' +
      '<button type="button" class="btn btn-outline" id="posterPng">' + icon("download", "ic-sm") + esc(t("posterPng")) + '</button></div></div>' + body;
  }
  function loadImg(src) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; }); }
  async function posterToPng() {
    const k = (state.bundle && state.bundle.krt) || {};
    const W = 1240, H = 1754; // A4 @150dpi
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
    x.fillStyle = "#312E71"; x.fillRect(0, 0, W, 40); x.fillStyle = "#E83322"; x.fillRect(0, 40, W, 14);
    const logo = await loadImg(LOCKUP_SRC);
    const lh = Math.min(280, 440 * logo.height / logo.width), lw = lh * logo.width / logo.height;
    x.drawImage(logo, (W - lw) / 2, 80, lw, lh);
    x.textAlign = "center"; x.fillStyle = "#312E71";
    x.font = "800 64px 'Plus Jakarta Sans', Arial, sans-serif";
    x.fillText(t("posterTitle"), W / 2, 80 + lh + 110);
    x.fillStyle = "#E83322"; x.font = "800 58px 'Plus Jakarta Sans', Arial, sans-serif";
    x.fillText(k.short_name || k.name || "", W / 2, 80 + lh + 185);
    const qr = window.qrcode(0, "M"); qr.addData(registerUrl(k.id)); qr.make();
    const n = qr.getModuleCount(), quiet = 4, qpx = 560, cell = qpx / (n + quiet * 2);
    const qx = (W - qpx) / 2, qy = 80 + lh + 240;
    x.fillStyle = "#fff"; x.fillRect(qx, qy, qpx, qpx);
    x.strokeStyle = "#312E71"; x.lineWidth = 6; x.strokeRect(qx, qy, qpx, qpx);
    x.fillStyle = "#1E1B4B";
    for (let r = 0; r < n; r++) for (let cc = 0; cc < n; cc++) if (qr.isDark(r, cc)) x.fillRect(qx + (cc + quiet) * cell, qy + (r + quiet) * cell, Math.ceil(cell), Math.ceil(cell));
    let y = qy + qpx + 80;
    x.fillStyle = "#312E71"; x.font = "700 44px 'Plus Jakarta Sans', Arial, sans-serif";
    x.fillText(t("posterScan"), W / 2, y);
    y += 70; x.textAlign = "left"; x.font = "600 40px 'Plus Jakarta Sans', Arial, sans-serif"; x.fillStyle = "#1F2937";
    [t("posterB1"), t("posterB2"), t("posterB3"), t("posterB4")].forEach((b) => {
      x.fillStyle = "#16A34A"; x.beginPath(); x.arc(190, y - 14, 12, 0, Math.PI * 2); x.fill();
      x.fillStyle = "#1F2937"; x.fillText(b, 225, y); y += 62;
    });
    x.textAlign = "center"; x.fillStyle = "#5B6B80";
    const footerUrl = registerUrl(k.id).replace(/^https?:\/\//, "");
    const splitAt = footerUrl.indexOf("?");
    const footerLines = splitAt > 0 ? [footerUrl.slice(0, splitAt), footerUrl.slice(splitAt)] : [footerUrl];
    footerLines.forEach((line, i) => {
      let size = 27;
      x.font = "500 " + size + "px Arial, sans-serif";
      while (x.measureText(line).width > W - 140 && size > 14) { size--; x.font = "500 " + size + "px Arial, sans-serif"; }
      x.fillText(line, W / 2, H - 145 + i * 34);
    });
    if (k.contact_phone) { x.fillStyle = "#312E71"; x.font = "700 34px Arial, sans-serif"; x.fillText(t("pageContact") + ": " + k.contact_phone, W / 2, H - 60); }
    x.fillStyle = "#312E71"; x.fillRect(0, H - 24, W, 24);
    return c;
  }
  function bindPosterEvents() {
    document.getElementById("posterPrint")?.addEventListener("click", () => window.print());
    document.getElementById("posterPng")?.addEventListener("click", async () => {
      try {
        const c = await posterToPng();
        const a = document.createElement("a"); document.body.appendChild(a); setTimeout(() => a.remove(), 30000); a.href = c.toDataURL("image/png"); a.download = "poster-qr-daftar-rt.png"; a.click();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
  }

  /* ---------- AJK settings: KRT profile ---------- */
  function krtProfileFormHtml(k) {
    k = k || {};
    const cc = Array.isArray(k.complaint_contacts) ? k.complaint_contacts : [];
    const ccText = cc.map((c) => (c.name ? c.name + " | " : "") + c.phone).join("\n");
    const f = (id, label, val, type) => '<div class="field"><label for="' + id + '">' + esc(label) + '</label><input id="' + id + '" type="' + (type || "text") + '" value="' + esc(val || "") + '" /></div>';
    return '<div class="card"><h3 class="card-title">' + esc(t("krtProfileTitle")) + '</h3><form id="krtProfileForm">' +
      f("kpShort", t("shortName"), k.short_name) + f("kpAddress", t("addressLabel"), k.address) + f("kpRecog", t("recognitionLabel"), k.recognition) + f("kpChair", t("chairman"), k.chairman_name) +
      f("kpContact", t("pageContact"), k.contact_phone, "tel") +
      '<div class="field"><label for="kpLines">' + esc(t("complaintLines")) + ' <span class="hint">(' + esc(t("complaintLinesHint")) + ')</span></label><textarea id="kpLines" rows="2">' + esc(ccText) + '</textarea></div>' +
      f("kpEmail", t("emailLabel"), k.email, "email") + f("kpFb", "Facebook URL", k.facebook_url, "url") + f("kpTt", "TikTok URL", k.tiktok_url, "url") +
      '<div class="field"><label for="kpAbout">' + esc(t("aboutKrt")) + '</label><textarea id="kpAbout" rows="5">' + esc(k.about_text || "") + '</textarea></div>' +
      '<div class="field"><label for="kpGarden">' + esc(t("gardenAboutLabel")) + '</label><textarea id="kpGarden" rows="3">' + esc(k.garden_about || "") + '</textarea></div>' +
      '<button type="submit" class="btn btn-primary btn-full">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button></form></div>' +
      '<div class="card"><h3 class="card-title">' + esc(L("Pengesahan WhatsApp Ahli", "Member WhatsApp Verification")) + '</h3>' +
      '<p class="muted small">' + esc(L("Nombor WhatsApp KRT yang menerima mesej pengesahan daripada penduduk baru.", "The KRT WhatsApp number that receives verification messages from new residents.")) + '</p>' +
      '<form id="verifyWaForm"><div class="field"><label for="vwNumber">' + esc(L("No. WhatsApp Pengesahan", "Verification WhatsApp No.")) + '</label><input id="vwNumber" type="tel" value="' + esc(k.verify_whatsapp || "") + '" placeholder="+60 12-207 3140" /></div>' +
      '<button type="submit" class="btn btn-primary btn-full">' + icon("save", "ic-sm") + esc(t("btnSave")) + '</button></form></div>' +
      '<div class="card"><h3 class="card-title">' + esc(t("posterMenu")) + '</h3><p class="muted small">' + esc(t("posterSub")) + '</p><button type="button" class="btn btn-outline btn-full" id="openPosterBtn">' + icon("qr", "ic-sm") + esc(t("posterMenu")) + '</button></div>' +
      '<div class="card"><h3 class="card-title">' + esc(t("srsTitle")) + '</h3><button type="button" class="btn btn-outline btn-full" data-go="srs" data-from="ajk">' + icon("shieldCheck", "ic-sm") + esc(t("srsManage")) + '</button></div>' +
      '<div class="card"><h3 class="card-title">' + esc(L("Senarai Kebajikan", "Welfare List")) + '</h3><p class="muted small">' + esc(L("Rekod isi rumah OKU, warga emas, ibu tunggal & B40 (akses AJK sahaja).", "Confidential household welfare register (committee access only).")) + '</p><button type="button" class="btn btn-outline btn-full" data-go="welfare">' + icon("users", "ic-sm") + esc(L("Buka Senarai Kebajikan", "Open Welfare List")) + '</button></div>';
  }
  function bindKrtProfileEvents() {
    document.getElementById("openPosterBtn")?.addEventListener("click", () => switchTab("poster"));
    document.getElementById("krtProfileForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = (id) => document.getElementById(id).value.trim();
      const previousContacts = (state.bundle && state.bundle.krt && Array.isArray(state.bundle.krt.complaint_contacts)) ? state.bundle.krt.complaint_contacts : [];
      const cc = v("kpLines").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const parts = l.split("|").map((s) => s.trim());
        const name = parts.length > 1 ? parts[0] : "";
        const phone = parts.length > 1 ? parts[1] : parts[0];
        const old = previousContacts.find((c) => (c.name || "") === name && c.phone === phone);
        return { name: name, phone: phone, label: old && old.label ? old.label : "Talian Aduan" };
      });
      try {
        await rpc("rt_update_krt_profile", { p_krt_id: state.activeMembership.krt_id, p_short_name: v("kpShort"), p_address: v("kpAddress"), p_recognition: v("kpRecog"), p_chairman_name: v("kpChair"),
          p_contact_phone: v("kpContact"), p_complaint_contacts: cc, p_email: v("kpEmail"), p_facebook_url: v("kpFb"), p_tiktok_url: v("kpTt"), p_about_text: v("kpAbout"), p_garden_about: v("kpGarden") });
        showToast(t("savedOk"), "ok"); await loadTabData("ajk"); render();
      } catch (err) { showToast(t("errGeneric") + err.message, "error"); }
    });
  }

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      setTimeout(() => {
        if (recovery.done) return;
        recovery.active = true; recovery.error = "";
        state.session = session || state.session;
        if (!document.getElementById("recoveryForm")) render();
      }, 0);
    }
  });

  let pkceDone = false;
  let confirmationAnnounced = false;
  async function exchangePkce() {
    if (pkceDone) return;
    pkceDone = true;
    const code = initialQuery.get("code");
    if (!code) return;
    // getSession waits for the client's automatic URL detection / exchange.
    const { data: first } = await sb.auth.getSession();
    if (first && first.session) return;
    try {
      const { data, error } = await sb.auth.exchangeCodeForSession(code);
      if (error) throw error;
      if (data && data.session) state.session = data.session;
    } catch (err) {
      if (recovery.active) recovery.error = err.message || "PKCE";
    }
  }

  async function bootSession() {
    await exchangePkce();
    const { data } = await sb.auth.getSession();
    state.session = data.session || null;
    if (recoveryVisible()) { render(); return; }
    if (!state.krts.length) { try { state.krts = await rpc("rt_list_krts"); } catch (e) { state.krts = []; } }
    try {
      const qs = new URLSearchParams(location.search);
      const qk = qs.get("krt");
      if (qk && state.krts.some((k) => k.id === qk || k.slug === qk)) {
        const kk = state.krts.find((k) => k.id === qk || k.slug === qk);
        state.deepLink = { krtId: kk.id, register: qs.get("register") === "1" };
        localStorage.setItem("rt_deeplink_krt", kk.id);
        if (state.deepLink.register && !state.session) state.authMode = "signup";
      } else if (!state.session && localStorage.getItem("rt_deeplink_krt")) {
        state.deepLink = { krtId: localStorage.getItem("rt_deeplink_krt"), register: false };
      }
    } catch (e) {}
    if (state.session) {
      try {
        const expectedUid = state.session.user && state.session.user.id;
        let me;
        try { me = await rpc("rt_get_me"); }
        catch (firstErr) { await new Promise((r) => setTimeout(r, 700)); me = await rpc("rt_get_me"); }
        if (!me || !Array.isArray(me.memberships)) throw new Error(L("Respons keahlian tidak sah.", "Invalid membership response."));
        if (expectedUid && me.user_id && me.user_id !== expectedUid) throw new Error(L("Sesi tidak sepadan. Sila log keluar dan log masuk semula.", "Session mismatch. Please log out and log in again."));
        state.pendingProfile = null;
        if (me.memberships.length === 0) {
          const u = state.session.user || {};
          let local = null;
          try { local = readPendingReg(u.email); } catch (e) {}
          const matching = local && local.email && String(local.email).toLowerCase() === String(u.email || "").toLowerCase();
          const p = (u.user_metadata && u.user_metadata.rt_registration) || (matching ? local : null);
          if (p && p.krtId) {
            state.pendingProfile = p;
            try {
              await rpc("rt_register_member", { p_krt_id: p.krtId, p_full_name: p.fullName, p_unit_address: p.unitAddress, p_phone: p.phone, p_pdpa_consent: p.pdpa });
              clearPendingReg(u.email);
              me = await rpc("rt_get_me");
              state.pendingProfile = null;
              try { await sb.auth.updateUser({ data: { rt_registration: null } }); } catch (e) {}
            } catch (regErr) { showToast(t("errGeneric") + regErr.message, "error"); }
          } else if (local && !local.email) {
            state.pendingProfile = local;
          }
        }
        state.membershipError = "";
        state.memberships = me.memberships;
        const prevId = state.activeMembership && state.activeMembership.id;
        state.activeMembership =
          state.memberships.find((m) => m.id === prevId && m.status === "approved") ||
          state.memberships.find((m) => m.status === "approved" && m.role === "platform_admin") ||
          state.memberships.find((m) => m.status === "approved") ||
          state.memberships[0] || null;
      } catch (err) {
        state.memberships = []; state.activeMembership = null;
        state.membershipError = err.message || String(err);
        showToast(t("errGeneric") + err.message, "error");
      }
      if (state.activeMembership && state.activeMembership.status === "approved") {
        const hash = (location.hash || "").replace("#", "");
        if (pendingGalleryPhoto) state.tab = "about";
        else if (["aduan", "complaints"].includes(hash)) state.tab = "complaints";
        else if (["notis", "notices"].includes(hash)) state.tab = "notices";
        else if (hash === "sos") state.tab = "sos";
        else if (["bisnes", "biz"].includes(hash)) state.tab = "biz";
        else if (["profil", "profile"].includes(hash)) state.tab = "profile";
        else if (["tinjauan", "polls", "undian"].includes(hash)) state.tab = "polls";
        else if (["tempahan", "bookings"].includes(hash)) state.tab = "bookings";
        else if (["kebajikan", "welfare"].includes(hash) && isCommittee()) state.tab = "welfare";
        else if (["ajk", "poster"].includes(hash) && isCommittee()) state.tab = hash;
        else if (["ajk-members", "penduduk"].includes(hash) && isCommittee()) { state.tab = "ajk"; state.ajkSub = "members"; }
        else if (["pengerusi"].includes(hash)) state.tab = "pengerusi";
        else if (["srs", "tentang", "about", "kebun", "garden", "undang", "legal"].includes(hash)) state.tab = { srs: "srs", tentang: "about", about: "about", kebun: "garden", garden: "garden", undang: "legal", legal: "legal" }[hash];
        await loadTabData(state.tab);
      }
    } else { state.memberships = []; state.activeMembership = null; state.bundle = null; }
    render();
    if (initialHash.get("type") === "signup" && state.session && !confirmationAnnounced) {
      confirmationAnnounced = true;
      showToast(L("E-mel berjaya disahkan.", "Email confirmed successfully."), "ok");
    }
  }

  document.getElementById("langToggle").addEventListener("click", () => {
    state.lang = state.lang === "ms" ? "en" : "ms";
    localStorage.setItem("rt_lang", state.lang);
    render();
  });

  document.getElementById("signoutBtn").addEventListener("click", async () => {
    try {
      const { error } = await sb.auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch (e) {
      try { Object.keys(localStorage).filter((k) => /^sb-.*-auth-token$/.test(k)).forEach((k) => localStorage.removeItem(k)); } catch (e2) {}
    }
    try { localStorage.removeItem("rt_deeplink_krt"); } catch (e) {}
    state.session = null; state.memberships = []; state.activeMembership = null; state.bundle = null; state.tab = "home";
    state.membershipError = ""; state.authMode = "login";
    navigationSeq++;
    closeForms();
    Object.assign(state, { complaints: [], allComplaints: [], notices: [], businesses: [], members: [], report: null,
      homeComplaints: [], srs: null, about: null, garden: null, legal: null, polls: null, bookings: null, welfare: null, gps: null,
      ajkSub: "cases", memberSearch: "", memberFilter: null, auditFilter: "all", auditLog: [], noticeFilter: "all", bizFilter: "all", bizSearch: "", caseFilter: "all",
      ratingDraft: {}, confirmEmail: "", existingEmail: "", pendingProfile: null, resetResult: null });
    recovery.active = false; recovery.done = false; recovery.error = ""; recovery.forgot = false; recovery.sent = false;
    try {
      const u = new URL(location.href);
      if (u.searchParams.has("register")) { u.searchParams.delete("register"); u.searchParams.delete("krt"); state.deepLink = null; }
      u.hash = "";
      history.replaceState(null, "", u.pathname + u.search);
    } catch (e) {}
    render();
  });

  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let swReloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || swReloading) return;
      // Reload only on the login screen so an in-progress form is not lost.
      const blocked = state.session && (!state.activeMembership || state.activeMembership.status !== "approved");
      if ((!state.session || blocked) && !recoveryVisible() && !recovery.forgot && state.authMode === "login") {
        const typing = Array.from(document.querySelectorAll("#appMain input")).some((i) => i.value);
        if (!typing) { swReloading = true; location.reload(); }
      }
    });
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => reg.update()).catch(() => {});
    });
  }

  window.addEventListener("hashchange", async () => {
    const hash = (location.hash || "").replace("#", "");
    if (["ajk-members", "penduduk"].includes(hash) && state.session && isCommittee()) {
      state.tab = "ajk"; state.ajkSub = "members";
      await loadTabData("ajk"); render();
    }
  });

  bootSession();
})();