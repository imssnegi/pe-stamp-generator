const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createAppServer, createMemoryStore, createFirestoreStore } = require("../server");
const {
  prepareStateGeometry, pointInPolygon, samplePinPosition, rawPinsForDownloads, computePinTargets
} = require("../public/state-map");

const codes = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

async function withServer(store, fn) {
  const server = createAppServer({ store });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}

async function assertJSON(response, status, expected) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await response.json(), expected);
}

const post = stateCode => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ stateCode })
});

test("state download API reads and increments only valid jurisdictions, independently of the global count", async () => {
  await withServer(createMemoryStore(41, { NV: 2, DC: 1, ZZ: 100 }), async base => {
    const endpoint = base + "/api/state-downloads";
    await assertJSON(await fetch(endpoint), 200, { counts: { NV: 2, DC: 1 } });
    await assertJSON(await fetch(endpoint, post("NV")), 200, { stateCode: "NV", count: 3 });
    await assertJSON(await fetch(endpoint, post("AK")), 200, { stateCode: "AK", count: 1 });
    const requests = await Promise.all(Array.from({ length: 8 }, () => fetch(endpoint, post("NV"))));
    assert.deepEqual((await Promise.all(requests.map(r => r.json()))).map(d => d.count).sort((a,b) => a-b),
      [4,5,6,7,8,9,10,11]);
    for (const code of ["XX", "nv", "PR", "NV.foo", "__proto__", null, 5, {}, ["NV"]]) {
      await assertJSON(await fetch(endpoint, post(code)), 400, { error: "Invalid stateCode or JSON" });
    }
    for (const body of ["{", "null", "{}", "x".repeat(5000)]) {
      await assertJSON(await fetch(endpoint, { method: "POST", body }), 400, { error: "Invalid stateCode or JSON" });
    }
    const invalid = await fetch(endpoint, { method: "DELETE" });
    assert.equal(invalid.headers.get("allow"), "GET, POST");
    await assertJSON(invalid, 405, { error: "Method not allowed" });
    await assertJSON(await fetch(endpoint), 200, { counts: { NV: 11, DC: 1, AK: 1 } });
    await assertJSON(await fetch(base + "/api/downloads"), 200, { count: 41 });
  });
});

test("state storage failure returns no-store 503", async () => {
  const fail = async () => { throw new Error("private backend error"); };
  await withServer({ getStateCounts: fail, incrementStateCount: fail }, async base => {
    const endpoint = base + "/api/state-downloads";
    await assertJSON(await fetch(endpoint), 503, { error: "Counter unavailable" });
    await assertJSON(await fetch(endpoint, post("NV")), 503, { error: "Counter unavailable" });
  });
});

test("Firestore reads a state map, reuses metadata tokens and uses an atomic nested increment", async () => {
  const root = "projects/test-project/databases/test-db/documents";
  let reads = 0, tokens = 0, commits = 0;
  const store = createFirestoreStore({
    projectId: "test-project",
    databaseId: "test-db",
    fetchImpl: async (url, options) => {
      if (url.endsWith("/instance/service-accounts/default/token")) {
        tokens++;
        assert.equal(options.headers["Metadata-Flavor"], "Google");
        return json({ access_token: "mock", expires_in: 3600 });
      }
      assert.equal(options.headers.Authorization, "Bearer mock");
      if (url === "https://firestore.googleapis.com/v1/" + root + "/stats/stateDownloads") {
        assert.equal(options.method, "GET");
        if (++reads === 1) return json({}, 404);
        return json({ fields: { counts: { mapValue: { fields: {
          NV: { integerValue: "3" }, DC: { doubleValue: 2 }, ZZ: { integerValue: "99" }
        } } } } });
      }
      commits++;
      assert.equal(url, "https://firestore.googleapis.com/v1/" + root + ":commit");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { writes: [{ transform: {
        document: root + "/stats/stateDownloads",
        fieldTransforms: [{ fieldPath: "counts.NV", increment: { integerValue: "1" } }]
      } }] });
      return json({ writeResults: [{ transformResults: [{ integerValue: "4" }] }] });
    }
  });
  assert.deepEqual(await store.getStateCounts(), {});
  assert.deepEqual(await store.getStateCounts(), { NV: 3, DC: 2 });
  assert.equal(await store.incrementStateCount("NV"), 4);
  await assert.rejects(store.incrementStateCount("NV.invalid"));
  assert.equal(tokens, 1);
  assert.equal(commits, 1);
});

async function rawStatus(base, rawPath) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    http.get({ hostname, port, path: rawPath }, response => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    }).on("error", reject);
  });
}

test("self-hosted Leaflet and public assets have appropriate cache headers and traversal is rejected", async () => {
  await withServer(createMemoryStore(), async base => {
    for (const [asset, mime] of [
      ["leaflet.js", "application/javascript"], ["leaflet.css", "text/css"], ["images/marker-icon.png", "image/png"]
    ]) {
      const res = await fetch(base + "/vendor/leaflet/" + asset);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type"), new RegExp(mime));
      assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
      await res.arrayBuffer();
    }
    assert.equal((await fetch(base + "/vendor/leaflet/missing.js")).status, 404);
    assert.equal((await fetch(base + "/vendor/leaflet/")).status, 404);
    for (const attempt of ["../package.json", "%2e%2e/package.json", "..%2Fpackage.json", "../dist-other/file.js", "%2Fetc%2Fpasswd"]) {
      assert.equal(await rawStatus(base, "/vendor/leaflet/" + attempt), 403, attempt);
    }
    for (const asset of ["/", "/seal-export.js", "/state-map.js"]) {
      const res = await fetch(base + asset);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-cache");
      await res.arrayBuffer();
    }
  });
});

test("GeoJSON contains exactly the 51 jurisdictions and every generated pin is deterministic and inside its state", async () => {
  await withServer(createMemoryStore(), async base => {
    const response = await fetch(base + "/api/us-states.geojson");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=86400");
    const body = await response.text();
    const geo = JSON.parse(body);
    assert.equal(geo.type, "FeatureCollection");
    assert.equal(geo.features.length, 51);
    assert.deepEqual(geo.features.map(f => f.properties.code).sort(), [...codes].sort());
    for (const feature of geo.features) {
      assert.ok(feature.properties.name);
      const prepared = prepareStateGeometry(feature);
      assert.ok(prepared, feature.properties.code);
      for (const poly of prepared.polygons) assert.ok(poly.maxLng - poly.minLng <= 180);
      for (let i = 0; i < 140; i++) {
        const position = samplePinPosition(prepared, i);
        assert.deepEqual(position, samplePinPosition(prepared, i));
        assert.ok(prepared.polygons.some(p => pointInPolygon(position.lng, position.lat, p.rings)),
          feature.properties.code + " pin " + i);
      }
    }
    assert.equal(await (await fetch(base + "/api/us-states.geojson")).text(), body);
  });
});

test("pin counts increase with downloads, grow sublinearly, and stay within an exact 1200-pin limit", () => {
  assert.equal(rawPinsForDownloads(0), 0);
  for (let i = 1; i <= 25; i++) assert.equal(rawPinsForDownloads(i), i);
  for (let i = 26; i <= 2500; i++) {
    assert.equal(rawPinsForDownloads(i), Math.min(140, Math.round(25 + Math.sqrt(i - 25) * 4.2)));
    assert.ok(rawPinsForDownloads(i) >= rawPinsForDownloads(i - 1));
  }
  const states = new Map(codes.map(code => [code, {}]));
  for (const count of [1, 25, 26, 300, 1200, 100000]) {
    const counts = Object.fromEntries(codes.map((code, i) => [code, i === 0 ? 1 : count]));
    const values = computePinTargets(states, counts);
    const total = [...values.values()].reduce((sum, n) => sum + n, 0);
    const raw = Object.values(counts).reduce((sum, n) => sum + rawPinsForDownloads(n), 0);
    assert.equal(total, Math.min(1200, raw));
    for (const [code, pins] of values) assert.ok(pins >= 1 && pins <= rawPinsForDownloads(counts[code]));
  }
  assert.ok([...computePinTargets(states, {}).values()].every(value => value === 0));
});

test("counter precedes map and download event contains only the selected board and license type", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  assert.ok(html.indexOf('id="downloadCounterCard"') < html.indexOf('id="stateMapCard"'));
  assert.match(html, /<script src="\/vendor\/leaflet\/leaflet.js"><\/script>\s*<script src="\/state-map.js\?v=[^"]+"><\/script>/);
  assert.match(html, /window.dispatchEvent\(new CustomEvent\("seal-downloaded", \{ detail: \{ stateCode: stateCode \|\| state.stateCode, licenseType: type \} \}\)\);\s*\}\s*incrementDownloadCount\(\);/);
  assert.doesNotMatch(html, /id="mapFootnote"|Each license type keeps its own download counter and jurisdiction map/i);
  const code = fs.readFileSync(path.join(__dirname, "../public/state-map.js"), "utf8");
  assert.match(code, /credentials: "omit",\s*keepalive: true/);
  assert.doesNotMatch(code, /place the first pin on this map/i);
});

test("separate per-license state download maps stay isolated in memory, HTTP API, Firestore, and client map switcher", async () => {
  await withServer(createMemoryStore(10, { NV: 4 }), async base => {
    await assertJSON(await fetch(base + "/api/state-downloads"), 200, { counts: { NV: 4 } });
    for (const type of ["architect", "landscape_architect", "land_surveyor"]) {
      await assertJSON(await fetch(`${base}/api/state-downloads?type=${type}`), 200, { counts: {} });
    }
    await assertJSON(await fetch(`${base}/api/state-downloads?type=architect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stateCode: "CA", licenseType: "architect" })
    }), 200, { stateCode: "CA", count: 1 });
    await assertJSON(await fetch(`${base}/api/state-downloads?type=land_surveyor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stateCode: "TX", licenseType: "land_surveyor" })
    }), 200, { stateCode: "TX", count: 1 });
    await assertJSON(await fetch(base + "/api/state-downloads"), 200, { counts: { NV: 4 } });
    await assertJSON(await fetch(`${base}/api/state-downloads?type=architect`), 200, { counts: { CA: 1 } });
    await assertJSON(await fetch(`${base}/api/state-downloads?type=landscape_architect`), 200, { counts: {} });
    await assertJSON(await fetch(`${base}/api/state-downloads?type=land_surveyor`), 200, { counts: { TX: 1 } });
    await assertJSON(await fetch(`${base}/api/state-downloads?type=invalid`), 400, { error: "Invalid license type" });
  });

  const root = "projects/test-project/databases/test-db/documents";
  const seenUrls = [];
  const store = createFirestoreStore({
    projectId: "test-project",
    databaseId: "test-db",
    fetchImpl: async (url, options) => {
      if (url.endsWith("/instance/service-accounts/default/token")) {
        return json({ access_token: "mock", expires_in: 3600 });
      }
      seenUrls.push({ url, body: options.body ? JSON.parse(options.body) : null });
      if (options.method === "GET") {
        return json({ fields: { counts: { mapValue: { fields: { CA: { integerValue: "2" } } } } } });
      }
      return json({ writeResults: [{ transformResults: [{ integerValue: "3" }] }] });
    }
  });
  assert.deepEqual(await store.getStateCounts("architect"), { CA: 2 });
  assert.equal(await store.incrementStateCount("CA", "architect"), 3);
  assert.equal(seenUrls[0].url, `https://firestore.googleapis.com/v1/${root}/stats/stateDownloads_architect`);
  assert.equal(seenUrls[1].body.writes[0].transform.document, `${root}/stats/stateDownloads_architect`);
});

test("map fits the Lower 48 initially, refits on resize unless dragged, and resets when a view is selected", async () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.join(__dirname, "../public/state-map.js"), "utf8");
  const all = [[18.7, -179.2], [71.5, -66.8]];
  const lower = [[24.4, -124.9], [49.5, -66.8]];
  const expectedOptions = { padding: [8, 8], animate: false };
  const calls = [];
  const events = new Map();
  const makeButton = () => ({
    attributes: {}, listeners: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    click() { this.listeners.click(); },
  });
  const allButton = makeButton();
  const lowerButton = makeButton();
  const mapEl = {};
  const nodes = { stateMap: mapEl, mapViewAllBtn: allButton, mapViewLowerBtn: lowerButton };
  const map = {
    fitBounds(bounds, options) {
      calls.push(JSON.parse(JSON.stringify({ bounds, options })));
    },
    on(event, handler) { events.set(event, handler); },
  };
  const context = {
    document: { getElementById: id => nodes[id] || null },
    window: { addEventListener() {} },
    fetch: async url => ({ ok: true, json: async () => url.includes("geojson") ? { features: [] } : { counts: {} } }),
    L: {
      map(element, options) {
        assert.equal(element, mapEl);
        assert.deepEqual(JSON.parse(JSON.stringify(options)), {
          minZoom: 1, maxZoom: 12, zoomSnap: 0.25, zoomDelta: 0.5, scrollWheelZoom: false
        });
        return map;
      },
      tileLayer() { return { addTo() {} }; },
      geoJSON() { return { addTo() { return { setStyle() {} }; } }; },
    },
  };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ bounds: lower, options: expectedOptions }]);
  events.get("resize")();
  assert.deepEqual(calls.at(-1), { bounds: lower, options: expectedOptions });
  assert.equal(calls.length, 2);
  events.get("dragstart")();
  events.get("resize")();
  assert.equal(calls.length, 2);
  allButton.click();
  assert.deepEqual(calls.at(-1), { bounds: all, options: expectedOptions });
  assert.equal(allButton.attributes["aria-pressed"], "true");
  assert.equal(lowerButton.attributes["aria-pressed"], "false");
  events.get("resize")();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.at(-1), { bounds: all, options: expectedOptions });
  lowerButton.click();
  assert.deepEqual(calls.at(-1), { bounds: lower, options: expectedOptions });
  assert.equal(lowerButton.attributes["aria-pressed"], "true");
  assert.equal(allButton.attributes["aria-pressed"], "false");
});
