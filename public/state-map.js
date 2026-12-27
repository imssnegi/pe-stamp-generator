(() => {
  function fnv1a(str) {
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function ringArea(ring) {
    let area = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      area += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
    }
    return Math.abs(area * 0.5);
  }

  function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersects = ((yi > lat) !== (yj > lat)) &&
        (lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function pointInPolygon(lng, lat, rings) {
    if (!pointInRing(lng, lat, rings[0])) return false;
    for (let i = 1; i < rings.length; i++) {
      if (pointInRing(lng, lat, rings[i])) return false;
    }
    return true;
  }

  function prepareStateGeometry(feature) {
    const code = feature.properties?.code;
    const name = feature.properties?.name || code;
    const geom = feature.geometry;
    if (!code || !geom || !["Polygon", "MultiPolygon"].includes(geom.type)) return null;

    const rawPolys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    const polygons = [];
    let totalArea = 0;

    for (const rings of rawPolys) {
      const outer = rings[0];
      if (!outer || outer.length < 3) continue;
      let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
      let sumLng = 0, sumLat = 0;
      for (const [lng, lat] of outer) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        sumLng += lng;
        sumLat += lat;
      }
      if (maxLng - minLng > 180) continue;
      const midLat = (minLat + maxLat) * 0.5;
      const area = Math.max(1e-8, ringArea(outer) * Math.max(0.15, Math.cos((midLat * Math.PI) / 180)));
      totalArea += area;
      polygons.push({
        rings,
        minLng,
        maxLng,
        minLat,
        maxLat,
        area,
        centroid: { lat: sumLat / outer.length, lng: sumLng / outer.length }
      });
    }

    if (polygons.length === 0) return null;
    polygons.sort((a, b) => b.area - a.area);
    const stateGeo = { code, name, polygons, totalArea };
    stateGeo.center = samplePinPosition(stateGeo, -1);
    return stateGeo;
  }

  // Try deterministic rejection sampling, then find a verified interior point.
  // A polygon's average of vertices is not necessarily inside a concave ring.
  function interiorPoint(poly) {
    const latitudes = [...new Set(poly.rings.flatMap(ring => ring.map(p => p[1])))].sort((a, b) => a - b);
    for (let i = 1; i < latitudes.length; i++) {
      const lat = (latitudes[i - 1] + latitudes[i]) / 2;
      const crossings = [];
      for (const ring of poly.rings) {
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
          const [x1, y1] = ring[a], [x2, y2] = ring[b];
          if ((y1 > lat) !== (y2 > lat)) crossings.push(x1 + (x2 - x1) * (lat - y1) / (y2 - y1));
        }
      }
      crossings.sort((a, b) => a - b);
      for (let j = 1; j < crossings.length; j++) {
        if (crossings[j] === crossings[j - 1]) continue;
        const lng = (crossings[j] + crossings[j - 1]) / 2;
        if (pointInPolygon(lng, lat, poly.rings)) return { lat, lng };
      }
    }
    return null;
  }

  function samplePinPosition(stateGeo, index) {
    const rand = mulberry32(fnv1a(`${stateGeo.code}:${index}`));
    let threshold = rand() * stateGeo.totalArea;
    let chosen = stateGeo.polygons[0];
    for (const poly of stateGeo.polygons) {
      threshold -= poly.area;
      if (threshold <= 0) {
        chosen = poly;
        break;
      }
    }
    for (let attempt = 0; attempt < 64; attempt++) {
      const lng = chosen.minLng + rand() * (chosen.maxLng - chosen.minLng);
      const lat = chosen.minLat + rand() * (chosen.maxLat - chosen.minLat);
      if (pointInPolygon(lng, lat, chosen.rings)) return { lat, lng };
    }
    const fallback = interiorPoint(chosen) || interiorPoint(stateGeo.polygons[0]);
    if (fallback) return fallback;
    throw new Error("No interior pin position for " + stateGeo.code);
  }

  function rawPinsForDownloads(count) {
    if (!Number.isFinite(count) || count <= 0) return 0;
    count = Math.trunc(count);
    if (count <= 25) return count;
    return Math.min(140, Math.round(25 + Math.sqrt(count - 25) * 4.2));
  }

  function computePinTargets(stateFeatures, stateCounts) {
    const targets = new Map();
    const active = [];
    let totalRaw = 0;
    for (const code of stateFeatures.keys()) {
      const pins = rawPinsForDownloads(stateCounts[code] || 0);
      targets.set(code, pins);
      totalRaw += pins;
      if (pins > 0) active.push([code, pins]);
    }
    if (totalRaw <= 1200) return targets;

    // Reserve one pin for every active state, then apportion the remainder
    // proportionally. Largest remainders ensure an exact global cap.
    const remaining = 1200 - active.length;
    const scale = remaining / (totalRaw - active.length);
    let allocated = active.length;
    const fractions = [];
    for (const [code, raw] of active) {
      const quota = (raw - 1) * scale;
      const whole = Math.floor(quota);
      targets.set(code, 1 + whole);
      allocated += whole;
      fractions.push({ code, remainder: quota - whole });
    }
    fractions.sort((a, b) => b.remainder - a.remainder || a.code.localeCompare(b.code));
    for (let i = 0; allocated < 1200 && i < fractions.length; i++, allocated++) {
      const code = fractions[i].code;
      targets.set(code, targets.get(code) + 1);
    }
    return targets;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { prepareStateGeometry, pointInPolygon, samplePinPosition, rawPinsForDownloads, computePinTargets };
    return;
  }

  const mapEl = document.getElementById("stateMap");
  const errorEl = document.getElementById("stateMapError");
  const summaryEl = document.getElementById("stateMapSummary");
  const detailEl = document.getElementById("stateMapDetail");
  const viewAllBtn = document.getElementById("mapViewAllBtn");
  const viewLowerBtn = document.getElementById("mapViewLowerBtn");
  const licenseSelectEl = document.getElementById("licenseTypeSelect");

  if (!mapEl) return;

  const LICENSE_NOUNS = {
    pe: { label: "PE", singular: "PE seal", plural: "PE seals" },
    architect: { label: "Architect", singular: "Architect seal", plural: "Architect seals" },
    landscape_architect: { label: "Landscape Architect", singular: "Landscape Architect seal", plural: "Landscape Architect seals" },
    land_surveyor: { label: "Land Surveyor", singular: "Land Surveyor seal", plural: "Land Surveyor seals" }
  };

  function resolveInitialLicenseType() {
    if (typeof window !== "undefined" && window.location && window.location.search) {
      const param = new URLSearchParams(window.location.search).get("type");
      if (param && Object.hasOwn(LICENSE_NOUNS, param)) return param;
    }
    const domVal = licenseSelectEl && licenseSelectEl.value;
    if (domVal && Object.hasOwn(LICENSE_NOUNS, domVal)) return domVal;
    return "pe";
  }

  function stateDownloadsUrl(type) {
    return type && type !== "pe"
      ? `/api/state-downloads?type=${encodeURIComponent(type)}`
      : "/api/state-downloads";
  }

  const VIEW_ALL_BOUNDS = [[18.7, -179.2], [71.5, -66.8]];
  const VIEW_LOWER48_BOUNDS = [[24.4, -124.9], [49.5, -66.8]];
  const FIT_OPTIONS = { padding: [8, 8], animate: false };

  let activeLicenseType = resolveInitialLicenseType();
  const countsByType = {
    pe: {},
    architect: {},
    landscape_architect: {},
    land_surveyor: {}
  };
  const stateFeatures = new Map(); // code -> { name, code, polygons, totalArea, center }
  const markersByState = new Map(); // code -> L.Marker[]
  let latestHighlight = null; // { code, index }
  let map = null;
  let geoLayer = null;
  let activeView = "lower48";
  let userPanned = false;

  function activeCounts() {
    return countsByType[activeLicenseType] || countsByType.pe;
  }

  function showError(message) {
    if (!errorEl) return;
    errorEl.textContent = message;
    errorEl.classList.remove("hidden");
  }

  function hideError() {
    if (!errorEl) return;
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }

  function updateSummary() {
    const stateCounts = activeCounts();
    let activeStates = 0;
    let totalPins = 0;
    const targets = computePinTargets(stateFeatures, stateCounts);
    for (const code of stateFeatures.keys()) {
      const count = stateCounts[code] || 0;
      if (count > 0) {
        activeStates++;
      }
      totalPins += targets.get(code) || 0;
    }
    if (summaryEl) {
      summaryEl.textContent = `${activeStates} / 51 boards active · ${totalPins.toLocaleString("en-US")} ${totalPins === 1 ? "pin" : "pins"}`;
    }
    if (detailEl && !detailEl.dataset.locked) {
      detailEl.textContent = "";
    }
  }

  function formatStateInfo(code) {
    const stateCounts = activeCounts();
    const noun = LICENSE_NOUNS[activeLicenseType] || LICENSE_NOUNS.pe;
    const geo = stateFeatures.get(code);
    const name = geo?.name || code;
    const count = stateCounts[code] || 0;
    return `${name} (${code}): ${count.toLocaleString("en-US")} ${noun.label} ${count === 1 ? "download" : "downloads"}`;
  }

  function popupHtml(code) {
    const stateCounts = activeCounts();
    const noun = LICENSE_NOUNS[activeLicenseType] || LICENSE_NOUNS.pe;
    const geo = stateFeatures.get(code);
    const name = geo?.name || code;
    const count = stateCounts[code] || 0;
    const wrapper = document.createElement("div");
    wrapper.style.fontFamily = "system-ui, -apple-system, sans-serif";
    wrapper.style.fontSize = "13px";
    wrapper.style.lineHeight = "1.4";
    wrapper.style.color = "#0f172a";

    const title = document.createElement("div");
    title.style.fontWeight = "700";
    title.textContent = `${name} (${code})`;

    const body = document.createElement("div");
    body.style.color = "#475569";
    body.textContent = `${count.toLocaleString("en-US")} ${count === 1 ? noun.singular : noun.plural} downloaded`;

    wrapper.appendChild(title);
    wrapper.appendChild(body);
    return wrapper;
  }

  function openStatePopup(code, latlng) {
    if (!map || typeof L === "undefined") return;
    const geo = stateFeatures.get(code);
    const pos = latlng || (geo ? [geo.center.lat, geo.center.lng] : null);
    if (!pos) return;
    L.popup()
      .setLatLng(pos)
      .setContent(popupHtml(code))
      .openOn(map);

    if (detailEl) {
      detailEl.dataset.locked = "true";
      detailEl.textContent = formatStateInfo(code);
    }
  }

  function styleFeature(feature) {
    const stateCounts = activeCounts();
    const code = feature?.properties?.code;
    const count = stateCounts[code] || 0;
    if (count <= 0) {
      return {
        color: "#64748b",
        weight: 1,
        opacity: 0.7,
        fillColor: "#ffffff",
        fillOpacity: 0.45
      };
    }
    return {
      color: "#0f4c81",
      weight: 1.5,
      opacity: 0.9,
      fillColor: "#0f4c81",
      fillOpacity: Math.min(0.45, 0.14 + Math.log10(count + 1) * 0.16)
    };
  }

  function createPinIcon(isLatest) {
    const color = isLatest ? "#d97706" : "#0f4c81";
    const w = isLatest ? 13 : 9;
    const h = w;
    return L.divIcon({
      className: isLatest ? "seal-pin-icon is-latest" : "seal-pin-icon",
      html: `<svg width="${w}" height="${h}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="${color}" fill-opacity="0.9" stroke="#ffffff" stroke-width="2"/></svg>`,
      iconSize: [w, h],
      iconAnchor: [w / 2, h / 2],
      popupAnchor: [0, -h / 2]
    });
  }

  function syncPins() {
    updateSummary();
    if (!map || typeof L === "undefined") return;
    if (geoLayer) geoLayer.setStyle(styleFeature);

    const stateCounts = activeCounts();
    const targets = computePinTargets(stateFeatures, stateCounts);
    if (latestHighlight) {
      latestHighlight.index = Math.max(0, (targets.get(latestHighlight.code) || 1) - 1);
    }
    for (const [code, geo] of stateFeatures.entries()) {
      const targetCount = targets.get(code) || 0;
      let existing = markersByState.get(code);
      if (!existing) {
        existing = [];
        markersByState.set(code, existing);
      }

      while (existing.length > targetCount) {
        const removed = existing.pop();
        removed.remove();
      }

      for (let i = 0; i < existing.length; i++) {
        const marker = existing[i];
        const isLatest = Boolean(latestHighlight && latestHighlight.code === code && latestHighlight.index === i);
        if (marker.__isLatest !== isLatest) {
          marker.setIcon(createPinIcon(isLatest));
          marker.setZIndexOffset(isLatest ? 500 : 0);
          marker.__isLatest = isLatest;
        }
        const el = marker.getElement();
        if (el) el.title = formatStateInfo(code);
      }

      while (existing.length < targetCount) {
        const idx = existing.length;
        const position = samplePinPosition(geo, idx);
        const isLatest = Boolean(latestHighlight && latestHighlight.code === code && latestHighlight.index === idx);
        const marker = L.marker([position.lat, position.lng], {
          icon: createPinIcon(isLatest),
          title: formatStateInfo(code),
          zIndexOffset: isLatest ? 500 : 0
        }).addTo(map);
        marker.__isLatest = isLatest;
        marker.on("click", () => {
          openStatePopup(code, [position.lat, position.lng]);
        });
        existing.push(marker);
      }
    }
  }

  function mergeLoadedCounts(type, incoming) {
    const bucket = countsByType[type];
    if (!bucket || !incoming || typeof incoming !== "object") return;
    for (const [code, val] of Object.entries(incoming)) {
      if (stateFeatures.has(code) && Number.isFinite(val) && val >= 0) {
        bucket[code] = Math.max(bucket[code] || 0, Math.trunc(val));
      }
    }
  }

  async function loadCountsForType(type) {
    try {
      const response = await fetch(stateDownloadsUrl(type), { cache: "no-store", credentials: "omit" });
      if (!response.ok) {
        if (activeLicenseType === type) showError("Unable to load saved state download counts.");
        return;
      }
      const countsData = await response.json();
      mergeLoadedCounts(type, countsData?.counts);
      if (activeLicenseType === type) {
        hideError();
        syncPins();
      }
    } catch {
      if (activeLicenseType === type) showError("Unable to load saved state download counts.");
    }
  }

  async function recordStateDownload(stateCode, requestedType) {
    if (!/^[A-Z]{2}$/.test(stateCode) || (stateFeatures.size && !stateFeatures.has(stateCode))) return;
    const type = requestedType && Object.hasOwn(LICENSE_NOUNS, requestedType) ? requestedType : activeLicenseType;
    const bucket = countsByType[type];
    bucket[stateCode] = (bucket[stateCode] || 0) + 1;
    if (type === activeLicenseType) {
      const targetPins = computePinTargets(stateFeatures, bucket).get(stateCode) || 1;
      latestHighlight = { code: stateCode, index: Math.max(0, targetPins - 1) };
      syncPins();
    }

    try {
      const payload = type === "pe" ? { stateCode } : { stateCode, licenseType: type };
      const response = await fetch(stateDownloadsUrl(type), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
        credentials: "omit",
        keepalive: true
      });
      if (!response.ok) {
        if (type === activeLicenseType) {
          showError("Unable to save the state download count. Your seal download is unaffected.");
        }
        return;
      }
      const data = await response.json();
      if (data?.stateCode === stateCode && Number.isFinite(data.count) && data.count >= 0) {
        bucket[stateCode] = Math.max(bucket[stateCode] || 0, Math.trunc(data.count));
        if (type === activeLicenseType) syncPins();
      }
    } catch {
      if (type === activeLicenseType) {
        showError("Unable to save the state download count. Your seal download is unaffected.");
      }
    }
  }

  window.addEventListener("seal-downloaded", event => {
    const code = event?.detail?.stateCode;
    const type = event?.detail?.licenseType;
    if (typeof code === "string" && code) {
      recordStateDownload(code, type);
    }
  });

  window.addEventListener("license-type-changed", event => {
    const nextType = event?.detail?.licenseType;
    if (typeof nextType !== "string" || !Object.hasOwn(LICENSE_NOUNS, nextType)) return;
    if (nextType === activeLicenseType) return;
    activeLicenseType = nextType;
    latestHighlight = null;
    if (detailEl) delete detailEl.dataset.locked;
    if (map && typeof map.closePopup === "function") map.closePopup();
    hideError();
    syncPins();
    loadCountsForType(nextType);
  });

  function fitActiveView() {
    if (map) {
      map.fitBounds(activeView === "lower48" ? VIEW_LOWER48_BOUNDS : VIEW_ALL_BOUNDS, FIT_OPTIONS);
    }
  }

  function setMapView(view) {
    activeView = view;
    userPanned = false;
    if (viewAllBtn) viewAllBtn.setAttribute("aria-pressed", String(view === "all"));
    if (viewLowerBtn) viewLowerBtn.setAttribute("aria-pressed", String(view === "lower48"));
    fitActiveView();
  }

  if (viewAllBtn) viewAllBtn.addEventListener("click", () => setMapView("all"));
  if (viewLowerBtn) viewLowerBtn.addEventListener("click", () => setMapView("lower48"));

  async function init() {
    const initType = activeLicenseType;
    try {
      const [geoRes, countsRes] = await Promise.all([
        fetch("/api/us-states.geojson", { credentials: "omit" }),
        fetch(stateDownloadsUrl(initType), { cache: "no-store", credentials: "omit" })
      ]);

      const geojson = geoRes.ok ? await geoRes.json() : null;
      if (!geojson || !Array.isArray(geojson.features)) {
        showError("Unable to load U.S. state boundaries.");
        return;
      }

      for (const feature of geojson.features) {
        const prepared = prepareStateGeometry(feature);
        if (prepared) stateFeatures.set(prepared.code, prepared);
      }

      if (countsRes.ok) {
        const countsData = await countsRes.json();
        mergeLoadedCounts(initType, countsData?.counts);
      }
      updateSummary();

      if (typeof L === "undefined") {
        showError("Open-source Leaflet map library failed to load.");
        return;
      }

      map = L.map(mapEl, {
        minZoom: 1,
        maxZoom: 12,
        zoomSnap: 0.25,
        zoomDelta: 0.5,
        scrollWheelZoom: false
      });
      fitActiveView();
      map.zoomControl?.setPosition("bottomleft");
      map.on("dragstart", () => { userPanned = true; });
      map.on("resize", () => {
        if (!userPanned) fitActiveView();
      });

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
      }).addTo(map);

      map.on("popupclose", () => {
        if (detailEl) delete detailEl.dataset.locked;
        updateSummary();
      });

      geoLayer = L.geoJSON(geojson, {
        style: styleFeature,
        onEachFeature(feature, layer) {
          const code = feature?.properties?.code;
          if (!code) return;
          if (!L.Browser?.touch) layer.bindTooltip(() => formatStateInfo(code), { sticky: true });
          layer.on("mouseover", () => {
            layer.setStyle({ weight: 2.5, color: "#0c3d68" });
            if (detailEl && !detailEl.dataset.locked) detailEl.textContent = formatStateInfo(code);
          });
          layer.on("mouseout", () => {
            geoLayer.resetStyle(layer);
            updateSummary();
          });
          layer.on("click", event => {
            openStatePopup(code, event.latlng);
          });
        }
      }).addTo(map);

      if (countsRes.ok) hideError();
      else showError("Unable to load saved state download counts.");
      syncPins();
    } catch (err) {
      showError(err?.message ? `Unable to load map: ${err.message}` : "Unable to load map.");
    }
  }

  init();
})();
