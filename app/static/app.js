/* Mississippi Delta Rural Health & Telehealth Grant Advisor */

const IV_COLORS = {
  mobile_clinic_van: "#d97706",
  wireline_broadband_subsidy: "#2563eb",
  telehealth_kiosk: "#0d9488",
  cellular_tablet_kit: "#7c3aed",
  unfunded: "#94a3b8",
};

const state = {
  tracts: [],
  facilities: [],
  closures: [],
  plan: null,
  diagnostics: null,
  memoMarkdown: "",
  selectedGeoid: null,
  sessionId: null,
  map: null,
  geoLayer: null,
  closureLayer: null,
  ringLayer: null,
  facilityLayer: null,
};

function fmtUSD(n) {
  return "$" + Number(n || 0).toLocaleString("en-US");
}

function renderMarkdown(md) {
  if (window.marked && typeof window.marked.parse === "function") {
    return window.marked.parse(md || "");
  }
  return `<pre style="white-space:pre-wrap">${(md || "").replace(/</g, "&lt;")}</pre>`;
}

async function init() {
  setupChat();
  setupControls();
  setupDeepDiveToggle();
  initMap();

  try {
    const res = await fetch("/api/bootstrap");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.tracts = data.tracts || [];
    state.facilities = data.facilities || [];
    state.closures = data.closures || [];
    state.plan = data.plan;
    state.diagnostics = data.diagnostics;
    state.memoMarkdown = data.memo_markdown || "";

    const pill = document.getElementById("live-status-pill");
    if (pill) pill.textContent = `● BigQuery Active (${state.tracts.length} Tracts)`;

    renderAll();
    if (state.plan && state.plan.allocations && state.plan.allocations.length > 0) {
      selectTract(state.plan.allocations[0].census_tract_geoid, false);
    }
  } catch (err) {
    console.error("Bootstrap error:", err);
    const pill = document.getElementById("live-status-pill");
    if (pill) pill.textContent = "⚠ Connecting to BigQuery...";
  }
}

function initMap() {
  const mapEl = document.getElementById("delta-map");
  if (!mapEl || !window.L) return;

  state.map = L.map("delta-map", { preferCanvas: true }).setView([33.58, -90.62], 8);
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    {
      attribution: "Tiles &copy; Esri &middot; US Census",
      maxZoom: 16,
    }
  ).addTo(state.map);
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 16,
      pane: "overlayPane",
    }
  ).addTo(state.map);

  state.ringLayer = L.layerGroup().addTo(state.map);
  state.geoLayer = L.layerGroup().addTo(state.map);
  state.facilityLayer = L.layerGroup().addTo(state.map);
  state.closureLayer = L.layerGroup().addTo(state.map);

  const toggleRings = document.getElementById("toggle-25km-rings");
  if (toggleRings) {
    toggleRings.addEventListener("change", () => {
      renderMapLayers();
    });
  }

  setTimeout(() => {
    if (state.map) state.map.invalidateSize();
  }, 250);
}

function renderAll() {
  renderKPIs();
  renderMapLayers();
  renderAllocationTable();
  renderCountiesTable();
}

function renderKPIs() {
  const p = state.plan;
  if (!p) return;

  const sp = p.spend_by_intervention || {};
  const allocs = p.allocations || [];

  let vanSpend = Number(sp.mobile_clinic_van || 0);
  let wireSpend = Number(sp.wireline_broadband_subsidy || 0);
  let kioskSpend = Number(sp.telehealth_kiosk || 0);
  let tabSpend = Number(sp.cellular_tablet_kit || 0);

  if (vanSpend + wireSpend + kioskSpend + tabSpend === 0 && allocs.length > 0) {
    allocs.forEach((a) => {
      if (a.intervention === "mobile_clinic_van") vanSpend += a.cost_usd || 0;
      else if (a.intervention === "wireline_broadband_subsidy") wireSpend += a.cost_usd || 0;
      else if (a.intervention === "telehealth_kiosk") kioskSpend += a.cost_usd || 0;
      else if (a.intervention === "cellular_tablet_kit") tabSpend += a.cost_usd || 0;
    });
  }

  const total = Math.max(1, vanSpend + wireSpend + kioskSpend + tabSpend);
  const vanPct = Math.round((vanSpend / total) * 100);
  const wirePct = Math.round((wireSpend / total) * 100);
  const kioskPct = Math.round((kioskSpend / total) * 100);
  const tabPct = Math.max(0, 100 - vanPct - wirePct - kioskPct);

  const titleEl = document.getElementById("calc-budget-title");
  if (titleEl) {
    const budgetM = (Number(p.budget_usd || 1800000) / 1000000).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
    titleEl.textContent = `📊 Live Budget Allocation Breakdown ($${budgetM}M Total)`;
  }

  const segVan = document.getElementById("seg-van");
  const segWire = document.getElementById("seg-wire");
  const segKiosk = document.getElementById("seg-kiosk");
  const segTab = document.getElementById("seg-tablet");

  if (segVan) {
    segVan.style.width = `${vanPct}%`;
    segVan.textContent = vanPct > 8 ? `Vans (${vanPct}%)` : "";
  }
  if (segWire) {
    segWire.style.width = `${wirePct}%`;
    segWire.textContent = wirePct > 8 ? `Wireline (${wirePct}%)` : "";
  }
  if (segKiosk) {
    segKiosk.style.width = `${kioskPct}%`;
    segKiosk.textContent = kioskPct > 8 ? `Kiosks (${kioskPct}%)` : "";
  }
  if (segTab) {
    segTab.style.width = `${tabPct}%`;
    segTab.textContent = tabPct > 8 ? `Tablets (${tabPct}%)` : "";
  }

  const legVan = document.getElementById("leg-van");
  const legWire = document.getElementById("leg-wire");
  const legKiosk = document.getElementById("leg-kiosk");
  const legTab = document.getElementById("leg-tablet");
  const calcSum = document.getElementById("calc-summary-stat");

  if (legVan) legVan.textContent = `${fmtUSD(vanSpend)} (${vanPct}%)`;
  if (legWire) legWire.textContent = `${fmtUSD(wireSpend)} (${wirePct}%)`;
  if (legKiosk) legKiosk.textContent = `${fmtUSD(kioskSpend)} (${kioskPct}%)`;
  if (legTab) legTab.textContent = `${fmtUSD(tabSpend)} (${tabPct}%)`;
  if (calcSum) {
    const fundedCount = p.funded_tract_count ?? allocs.length;
    calcSum.textContent = `${fundedCount} Tracts Funded · ${fmtUSD(p.remaining_budget_usd || 0)} Remaining`;
  }
}

function renderMapLayers() {
  if (!state.map) return;
  state.geoLayer.clearLayers();
  state.ringLayer.clearLayers();
  state.facilityLayer.clearLayers();
  state.closureLayer.clearLayers();

  const allocMap = {};
  (state.plan?.allocations || []).forEach((a) => {
    allocMap[a.census_tract_geoid] = a;
  });

  const toggleRings = document.getElementById("toggle-25km-rings");
  const showRings = toggleRings ? toggleRings.checked : true;

  if (showRings) {
    state.closures.forEach((c) => {
      if (!c.latitude || !c.longitude) return;
      const isDeltaHospital =
        (c.facility_name || "").includes("Greenwood") ||
        (c.facility_name || "").includes("Quitman") ||
        (c.county_name || "").match(/(Leflore|Coahoma|Bolivar|Sunflower|Washington)/);

      L.circle([c.latitude, c.longitude], {
        radius: 25000,
        color: isDeltaHospital ? "#dc2626" : "#f87171",
        weight: isDeltaHospital ? 1.5 : 0.8,
        dashArray: "5,5",
        fillColor: "#fecaca",
        fillOpacity: isDeltaHospital ? 0.12 : 0.04,
        interactive: false,
      }).addTo(state.ringLayer);
    });
  }

  state.tracts.forEach((t) => {
    if (!t.tract_geojson) return;
    const alloc = allocMap[t.census_tract_geoid];
    const iv = alloc ? alloc.intervention : "unfunded";
    const fillColor = IV_COLORS[iv] || IV_COLORS.unfunded;
    const isSelected = state.selectedGeoid === t.census_tract_geoid;
    const isUrban = t.rural_urban_context !== "Rural";

    try {
      const geom = JSON.parse(t.tract_geojson);
      const layer = L.geoJSON(geom, {
        style: {
          color: isSelected ? "#0f172a" : (isUrban ? "#94a3b8" : "#334155"),
          weight: isSelected ? 3 : 1.1,
          fillColor,
          fillOpacity: alloc ? 0.72 : (isUrban ? 0.18 : 0.30),
        },
      });
      layer.bindTooltip(
        `<strong>Tract ${t.census_tract_geoid}</strong> (${t.county_name})<br/>` +
        `Population: <strong>${Number(t.total_population || 0).toLocaleString()}</strong><br/>` +
        `Unserved Broadband: <strong>${(t.unserved_bsl_share * 100).toFixed(1)}%</strong><br/>` +
        `Nearest Closure: ${t.nearest_closure_km} km<br/>` +
        `Matched: <strong>${alloc ? alloc.intervention_label : "Unfunded at Current Budget"}</strong>`,
        { sticky: true }
      );
      layer.on("click", () => selectTract(t.census_tract_geoid, false));
      layer.addTo(state.geoLayer);
    } catch (_e) {}
  });

  state.facilities.filter((f) => f.is_statutory_safety_net_clinic).forEach((f) => {
    if (!f.latitude || !f.longitude) return;
    L.circleMarker([f.latitude, f.longitude], {
      radius: 4.5,
      color: "#065f46",
      weight: 1,
      fillColor: "#10b981",
      fillOpacity: 0.9,
    })
      .bindPopup(
        `<strong>🏥 ${f.facility_name}</strong><br/>` +
        `${f.facility_type} · ${f.city} (${f.county_name})`
      )
      .addTo(state.facilityLayer);
  });

  state.closures.forEach((c) => {
    if (!c.latitude || !c.longitude) return;
    const isHosp = (c.facility_name || "").includes("Hospital");
    L.circleMarker([c.latitude, c.longitude], {
      radius: isHosp ? 8 : 5.5,
      color: "#7f1d1d",
      weight: 2,
      fillColor: "#dc2626",
      fillOpacity: 0.95,
    })
      .bindPopup(
        `<strong>🚨 CLOSED (${c.closure_year}): ${c.facility_name}</strong><br/>` +
        `Type: ${c.prior_facility_type}<br/>` +
        `Location: ${c.city}, ${c.county_name}`
      )
      .addTo(state.closureLayer);
  });
}

function selectTract(geoid, panMap = true) {
  state.selectedGeoid = geoid;
  const t = state.tracts.find((x) => x.census_tract_geoid === geoid);
  if (!t) return;

  if (panMap && state.map && t.latitude && t.longitude) {
    state.map.setView([t.latitude, t.longitude], 10);
  }
  renderMapLayers();

  document.querySelectorAll("#alloc-tbody tr").forEach((tr) => {
    tr.classList.toggle("selected", tr.dataset.geoid === geoid);
  });

  const alloc = (state.plan?.allocations || []).find((a) => a.census_tract_geoid === geoid);
  const badge = document.getElementById("insp-badge");
  if (badge) {
    if (alloc) {
      badge.className = `iv-badge iv-${alloc.intervention}`;
      badge.textContent = `#${alloc.rank} · ${alloc.intervention_label} (${fmtUSD(alloc.cost_usd)})`;
    } else {
      badge.className = "iv-badge iv-unfunded";
      badge.textContent = t.rural_urban_context === "Rural" ? "Unfunded at Current Budget" : "Hinds Urban Comparator";
    }
  }

  const inspBody = document.getElementById("insp-body");
  if (inspBody) {
    inspBody.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:baseline; margin-bottom:8px;">
        <div>
          <strong style="font-size:15px;">Tract ${t.census_tract_geoid}</strong>
          <span style="color:var(--ink-muted);"> · ${t.county_name} (${t.rural_urban_context})</span>
        </div>
        <div style="font-size:12px; color:var(--ink-muted);">${Number(t.total_population).toLocaleString()} residents</div>
      </div>
      <div style="font-size:12.5px; line-height: 1.5;">
        <div><strong>Routine Checkup Rate:</strong> ${t.routine_checkup_pct}% (MS Average: ${t.state_mean_checkup_pct}%)</div>
        <div><strong>Unserved Broadband:</strong> ${(t.unserved_bsl_share * 100).toFixed(1)}% of locations lack 25/3 Mbps</div>
        <div><strong>Nearest Closed Hospital:</strong> ${t.nearest_closure_km} km (${t.nearest_closure_name})</div>
        <div><strong>Nearest Safety-Net Clinic:</strong> ${t.nearest_safety_net_km} km (${t.nearest_safety_net_name})</div>
        ${alloc ? `<div style="background:#eff6ff; border-left:4px solid #2563eb; padding:8px 10px; border-radius:4px; margin-top:8px;"><strong>Intervention Assigned:</strong> ${alloc.intervention_label} (${fmtUSD(alloc.cost_usd)})<br/><em>${alloc.rationale}</em></div>` : ""}
      </div>
    `;
  }
}

function renderAllocationTable() {
  const tbody = document.getElementById("alloc-tbody");
  if (!tbody) return;
  const allocs = state.plan?.allocations || [];

  const titleEl = document.getElementById("alloc-table-title");
  if (titleEl) {
    titleEl.textContent = `Ranked Intervention Allocation Plan (${allocs.length} Funded Tracts · ${fmtUSD(state.plan?.total_allocated_usd)})`;
  }

  tbody.innerHTML = allocs
    .map((a) => {
      const sel = state.selectedGeoid === a.census_tract_geoid ? "selected" : "";
      const topDriver = a.top_attributions && a.top_attributions[0]
        ? (a.top_attributions[0].label || a.top_attributions[0].feature)
        : "—";
      return `
        <tr data-geoid="${a.census_tract_geoid}" class="${sel}" style="cursor:pointer;">
          <td><strong>#${a.rank}</strong></td>
          <td><code>${a.census_tract_geoid}</code></td>
          <td>${a.county_name.replace(" County", "")}</td>
          <td><strong>${a.predicted_checkup_gap_pct_pts >= 0 ? "+" : ""}${a.predicted_checkup_gap_pct_pts.toFixed(2)}</strong> pts</td>
          <td>${topDriver}</td>
          <td>${a.unserved_bsl_pct}%</td>
          <td>${a.no_device_pct}%</td>
          <td>${a.nearest_safety_net_km} km / ${a.nearest_closure_km} km</td>
          <td>
            <span class="iv-badge iv-${a.intervention}">${a.intervention_label}</span>
            <div class="committee-row-why">${a.rationale}</div>
          </td>
          <td><strong>${fmtUSD(a.cost_usd)}</strong></td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("click", () => selectTract(tr.dataset.geoid, true));
  });
}

function renderCountiesTable() {
  const ctbody = document.getElementById("county-tbody");
  if (!ctbody) return;
  const byCounty = state.plan?.by_county || state.plan?.county_summary || [];
  ctbody.innerHTML = byCounty
    .map((row) => {
      const iv = row.interventions || {};
      const name = row.county_name || row.county || "";
      const vans = row.vans ?? iv.mobile_clinic_van ?? 0;
      const wire = row.wireline ?? iv.wireline_broadband_subsidy ?? 0;
      const kiosks = row.kiosks ?? iv.telehealth_kiosk ?? 0;
      const tablets = row.tablets ?? iv.cellular_tablet_kit ?? 0;
      const spend = row.total_spend_usd ?? row.spend_usd ?? 0;
      return `
        <tr>
          <td><strong>${name}</strong></td>
          <td>${row.funded_tracts || 0}</td>
          <td>${vans}</td>
          <td>${wire}</td>
          <td>${kiosks}</td>
          <td>${tablets}</td>
          <td><strong>${fmtUSD(spend)}</strong></td>
        </tr>
      `;
    })
    .join("");
}

function setupControls() {
  const budgetSlider = document.getElementById("ctrl-budget");
  const budgetVal = document.getElementById("budget-val");
  const scopeSel = document.getElementById("ctrl-scope");
  const capSel = document.getElementById("ctrl-tablet-cap");

  if (!budgetSlider) return;

  async function recompute() {
    const budget = Number(budgetSlider.value);
    if (budgetVal) budgetVal.textContent = fmtUSD(budget);
    const scope = scopeSel ? scopeSel.value : "all_rural";
    const cap = capSel ? Number(capSel.value) : -1;

    const payload = {
      budget_usd: budget,
      include_urban_comparator: scope === "include_urban",
      counties: ["Leflore", "Coahoma", "Bolivar", "Washington", "Sunflower"].includes(scope) ? [scope] : null,
      max_closure_distance_km: scope === "closure_25km" ? 25.0 : null,
      max_tablet_tracts: cap >= 0 ? cap : null,
    };

    try {
      const res = await fetch("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        state.plan = data.plan;
        renderAll();
      }
    } catch (_err) {}
  }

  budgetSlider.addEventListener("input", () => {
    if (budgetVal) budgetVal.textContent = fmtUSD(budgetSlider.value);
  });
  budgetSlider.addEventListener("change", recompute);
  if (scopeSel) scopeSel.addEventListener("change", recompute);
  if (capSel) capSel.addEventListener("change", recompute);

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.preset;
      if (p === "default") {
        budgetSlider.value = 1800000;
        if (scopeSel) scopeSel.value = "all_rural";
        if (capSel) capSel.value = "-1";
      } else if (p === "cap15") {
        budgetSlider.value = 1800000;
        if (scopeSel) scopeSel.value = "all_rural";
        if (capSel) capSel.value = "15";
      } else if (p === "closure500k") {
        budgetSlider.value = 500000;
        if (scopeSel) scopeSel.value = "closure_25km";
        if (capSel) capSel.value = "-1";
      }
      recompute();
    });
  });
}

function setupDeepDiveToggle() {
  const toggleBtn = document.getElementById("btn-toggle-deep-dive");
  const deepDiveSec = document.getElementById("detailed-investigation-section");
  if (!toggleBtn || !deepDiveSec) return;

  toggleBtn.addEventListener("click", () => {
    const isHidden = deepDiveSec.style.display === "none" || !deepDiveSec.style.display;
    if (isHidden) {
      deepDiveSec.style.display = "block";
      toggleBtn.innerHTML = "<span>▲ Hide Detailed Data &amp; Tables</span>";
      deepDiveSec.scrollIntoView({ behavior: "smooth" });
    } else {
      deepDiveSec.style.display = "none";
      toggleBtn.innerHTML = "<span>📊 View Detailed Budget &amp; Tract Data ▼</span>";
    }
  });
}

function setupChat() {
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const box = document.getElementById("chat-messages");
  const sendBtn = document.getElementById("chat-send");
  if (!form || !input || !box) return;

  async function sendQuestion(q) {
    if (!q.trim()) return;
    const uDiv = document.createElement("div");
    uDiv.className = "msg user";
    uDiv.textContent = q;
    box.appendChild(uDiv);

    const loadingDiv = document.createElement("div");
    loadingDiv.className = "msg agent";
    loadingDiv.innerHTML = `<span style="color:var(--ink-muted)">🔄 Planning Advisor analyzing query...</span>`;
    box.appendChild(loadingDiv);
    box.scrollTop = box.scrollHeight;

    input.value = "";
    if (sendBtn) sendBtn.disabled = true;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: q, session_id: state.sessionId }),
      });
      const data = await res.json();
      if (data.session_id) state.sessionId = data.session_id;

      loadingDiv.innerHTML = renderMarkdown(data.reply || "");
    } catch (err) {
      loadingDiv.innerHTML = `<span style="color:var(--danger)">Error contacting advisor: ${err.message}</span>`;
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      box.scrollTop = box.scrollHeight;
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    sendQuestion(input.value);
  });

  document.querySelectorAll(".chip-btn").forEach((chip) => {
    chip.addEventListener("click", () => sendQuestion(chip.dataset.q));
  });
}

document.addEventListener("DOMContentLoaded", init);
