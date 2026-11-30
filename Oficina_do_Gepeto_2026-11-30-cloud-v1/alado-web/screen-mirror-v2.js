(function () {
  "use strict";

  const SESSION_KEY = "gepeto_mirror_v2_sid";
  function getSid() {
    try {
      let id = sessionStorage.getItem(SESSION_KEY);
      if (!id) {
        id = "M2-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
        sessionStorage.setItem(SESSION_KEY, id);
      }
      return id;
    } catch (_) {
      return "M2-" + Math.random().toString(36).slice(2, 9);
    }
  }

  const sid = getSid();
  const cfg = window.GEPETO_CLOUD_CONFIG || {};
  const apiBase = String(cfg.apiBase || "").trim().replace(/\/$/, "");
  if (!cfg.enabled || !apiBase) return;

  let applying = false;
  let lastLocalAt = 0;
  let lastSeenSeq = 0;
  let lastActionSeqSent = 0;
  let seqCounter = 0;
  let pendingAction = null;
  let timer = null;

  function norm(v) {
    return String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
  }

  function getView() {
    const b = document.querySelector(".nav button.active");
    if (b && b.dataset && b.dataset.view) return b.dataset.view;
    const v = document.querySelector(".view.active");
    return v ? v.id : "";
  }

  function getBiPage() {
    const t = document.querySelector(".bi-page-tab.active");
    return t && t.dataset && t.dataset.biPage != null ? String(t.dataset.biPage) : "";
  }

  function selectorOf(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + CSS.escape(el.id);
    if (el.dataset && el.dataset.view) return '.nav button[data-view="' + el.dataset.view.replace(/"/g, "") + '"]';
    if (el.dataset && el.dataset.biPage != null) return '.bi-page-tab[data-bi-page="' + String(el.dataset.biPage).replace(/"/g, "") + '"]';
    if (el.dataset && el.dataset.biQuick != null) return '[data-bi-quick="' + String(el.dataset.biQuick).replace(/"/g, "") + '"]';
    if (el.dataset && el.dataset.liveSlot) return '[data-live-slot="' + String(el.dataset.liveSlot).replace(/"/g, "") + '"]';
    return "";
  }

  function snapshot() {
    return {
      sid: sid,
      ts: Date.now(),
      activeView: getView(),
      biPage: getBiPage(),
      scenarioSelect: document.getElementById("allocationScenario")?.value ?? "",
      campusFilter: document.getElementById("scenarioAllocationCampus")?.value ?? "",
      statusFilter: document.getElementById("scenarioAllocationStatus")?.value ?? "",
      searchQuery: document.getElementById("scenarioAllocationSearch")?.value ?? "",
      slotValue: document.getElementById("scenario4LiveSlot")?.value ?? "",
      professorValue: document.getElementById("scenario4LiveProfessor")?.value ?? "",
      responsibleValue: document.getElementById("scenario4LiveResponsible")?.value ?? "",
      reasonValue: document.getElementById("scenario4LiveReason")?.value ?? "",
      action: pendingAction
    };
  }

  async function pushState() {
    if (applying) return;
    const payload = snapshot();
    pendingAction = null;
    try {
      const r = await fetch(apiBase + "/screen-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && j.state) applyRemote(j.state);
      }
    } catch (_) {}
  }

  function queuePush(act) {
    if (applying) return;
    lastLocalAt = Date.now();
    if (act) {
      seqCounter += 1;
      pendingAction = Object.assign({ seq: seqCounter, at: Date.now() }, act);
    }
    clearTimeout(timer);
    timer = setTimeout(pushState, 100);
  }

  function applyRemote(state) {
    if (!state || !state.sid || state.sid === sid) return;
    const actionSeq = Number(state.action && state.action.seq || 0);
    const stateKey = String(state.ts || 0) + ":" + actionSeq;
    if (stateKey === String(lastSeenSeq)) return;
    lastSeenSeq = stateKey;

    const editingNow = (Date.now() - lastLocalAt < 1800) && (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));

    applying = true;
    try {
      if (state.activeView && getView() !== state.activeView) {
        const nav = document.querySelector('.nav button[data-view="' + String(state.activeView).replace(/"/g, "") + '"]');
        if (nav) nav.click();
      }

      if (state.biPage !== "" && getBiPage() !== String(state.biPage)) {
        const tab = document.querySelector('.bi-page-tab[data-bi-page="' + String(state.biPage).replace(/"/g, "") + '"]');
        if (tab) tab.click();
      }

      const scen = document.getElementById("allocationScenario");
      if (scen && state.scenarioSelect !== undefined && scen.value !== state.scenarioSelect) {
        scen.value = state.scenarioSelect;
        scen.dispatchEvent(new Event("change", { bubbles: true }));
      }

      if (state.action && state.action.seq && state.action.seq !== lastActionSeqSent) {
        lastActionSeqSent = state.action.seq;
        if (state.action.type === "click" && state.action.selector) {
          const target = document.querySelector(state.action.selector);
          if (target && !target.closest(".nav") && !target.classList.contains("bi-page-tab")) {
            target.click();
          }
        }
      }

      if (!editingNow) {
        const setSel = (id, val) => {
          const el = document.getElementById(id);
          if (!el || val === undefined) return;
          const opt = !val ? el.options[0] : Array.from(el.options).find(o => o.value === val || norm(o.value) === norm(val));
          if (opt && el.value !== opt.value) {
            el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        };
        const setInp = (id, val) => {
          const el = document.getElementById(id);
          if (!el || val === undefined || document.activeElement === el) return;
          if (el.value !== String(val)) {
            el.value = String(val);
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        };

        setSel("scenarioAllocationCampus", state.campusFilter);
        setSel("scenarioAllocationStatus", state.statusFilter);
        setInp("scenarioAllocationSearch", state.searchQuery);
        setInp("scenario4LiveSlot", state.slotValue);
        setInp("scenario4LiveProfessor", state.professorValue);
      }
    } finally {
      setTimeout(() => { applying = false; }, 50);
    }
  }

  async function poll() {
    if (document.hidden || applying) return;
    try {
      const r = await fetch(apiBase + "/screen-state", { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json().catch(() => null);
      if (j && j.state) applyRemote(j.state);
    } catch (_) {}
  }

  document.addEventListener("click", (e) => {
    if (applying) return;
    const el = e.target.closest("button, a, [data-view], [data-bi-page], [data-bi-quick], [data-live-slot]");
    if (!el) return;
    const sel = selectorOf(el);
    queuePush(sel ? { type: "click", selector: sel } : null);
  }, true);

  document.addEventListener("change", (e) => {
    if (applying) return;
    const sel = selectorOf(e.target);
    queuePush(sel ? { type: "change", selector: sel, value: e.target.value } : null);
  }, true);

  document.addEventListener("input", (e) => {
    if (applying) return;
    const sel = selectorOf(e.target);
    queuePush(sel ? { type: "input", selector: sel, value: e.target.value } : null);
  }, true);

  setInterval(poll, 1200);
  setTimeout(poll, 400);
})();