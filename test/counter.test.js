const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createAppServer, createMemoryStore, createFirestoreStore } = require("../server");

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

async function assertResponse(response, status, body) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-type"), /^application\/json\b/);
  assert.deepEqual(await response.json(), body);
}

test("GET, POST and method rejection at /api/downloads", async () => {
  await withServer(createMemoryStore(41), async base => {
    const endpoint = base + "/api/downloads";
    await assertResponse(await fetch(endpoint), 200, { count: 41 });
    await assertResponse(await fetch(endpoint, { method: "POST" }), 200, { count: 42 });
    await assertResponse(await fetch(endpoint + "?refresh=1"), 200, { count: 42 });
    const rejected = await fetch(endpoint, { method: "DELETE" });
    assert.equal(rejected.headers.get("allow"), "GET, POST");
    await assertResponse(rejected, 405, { error: "Method not allowed" });
    await assertResponse(await fetch(endpoint), 200, { count: 42 });
    const posted = await Promise.all(Array.from({ length: 10 }, () => fetch(endpoint, { method: "POST" })));
    assert.deepEqual(
      (await Promise.all(posted.map(async response => (await response.json()).count))).sort((a,b) => a-b),
      Array.from({ length: 10 }, (_, i) => 43 + i)
    );
    await assertResponse(await fetch(endpoint), 200, { count: 52 });
    assert.equal(await (await fetch(base + "/healthz")).text(), "ok");
  });
});

test("store errors become no-store 503 responses; static files still work", async () => {
  const fail = async () => { throw new Error("backend details must not be returned"); };
  await withServer({ getCount: fail, incrementCount: fail }, async base => {
    await assertResponse(await fetch(base + "/api/downloads"), 503, { error: "Counter unavailable" });
    await assertResponse(await fetch(base + "/api/downloads", { method: "POST" }), 503, { error: "Counter unavailable" });
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /id="downloadCounterCard"/);
  });
});

const metadataRoot = "http://metadata.google.internal/computeMetadata/v1";
const tokenUrl = metadataRoot + "/instance/service-accounts/default/token";
const documentRoot = "projects/example-project/databases/example-db/documents";
const restRoot = "https://firestore.googleapis.com/v1/" + documentRoot;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

test("Firestore missing document, IAM token cache and atomic commit increment", async () => {
  let tokens = 0;
  let commits = 0;
  let reads = 0;
  const fetchImpl = async (url, options) => {
    if (url === tokenUrl) {
      assert.equal(options.headers["Metadata-Flavor"], "Google");
      tokens++;
      return json({ access_token: "mock-token", expires_in: 3600 });
    }
    assert.equal(options.headers.Authorization, "Bearer mock-token");
    if (url === restRoot + "/stats/downloads") {
      assert.equal(options.method, "GET");
      assert.equal(options.body, undefined);
      reads++;
      if (reads === 1) return json({}, 404);
      return json({ fields: { count: reads === 2 ? { integerValue: "43" } : { doubleValue: 43 } } });
    }
    assert.equal(url, restRoot + ":commit");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(options.body), {
      writes: [{
        transform: {
          document: documentRoot + "/stats/downloads",
          fieldTransforms: [{ fieldPath: "count", increment: { integerValue: "1" } }]
        }
      }]
    });
    commits++;
    return json({ writeResults: [{ transformResults: [{ integerValue: String(41 + commits) }] }] });
  };
  const store = createFirestoreStore({ projectId: "example-project", databaseId: "example-db", fetchImpl });
  assert.equal(await store.getCount(), 0);
  assert.deepEqual(await Promise.all([store.incrementCount(), store.incrementCount()]), [42, 43]);
  assert.equal(await store.getCount(), 43);
  assert.equal(await store.getCount(), 43); // doubleValue
  assert.equal(tokens, 1);
  assert.equal(commits, 2);
});

test("Firestore discovers project through metadata and refreshes an expiring token", async () => {
  let projects = 0;
  let tokens = 0;
  const store = createFirestoreStore({
    projectId: "", databaseId: "example-db",
    fetchImpl: async (url, options) => {
      if (url === metadataRoot + "/project/project-id") {
        assert.equal(options.headers["Metadata-Flavor"], "Google");
        projects++;
        return new Response("example-project\n");
      }
      if (url === tokenUrl) {
        tokens++;
        assert.equal(options.headers["Metadata-Flavor"], "Google");
        return json({ access_token: "token-" + tokens, expires_in: 30 });
      }
      assert.equal(url, restRoot + "/stats/downloads");
      assert.equal(options.headers.Authorization, "Bearer token-" + tokens);
      return json({ fields: { count: { integerValue: "5" } } });
    }
  });
  assert.equal(await store.getCount(), 5);
  assert.equal(await store.getCount(), 5);
  assert.equal(tokens, 2);
  assert.equal(projects, 1);
});

test("counter card directly precedes the map, then the unchanged privacy footer", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const card = html.indexOf('id="downloadCounterCard"');
  const value = html.indexOf('id="downloadCounterValue"');
  const map = html.indexOf('id="stateMapCard"');
  const privacy = html.indexOf("<strong>Privacy:</strong>");
  assert.ok(card >= 0 && value > card && map > value && privacy > map);
  assert.match(html, /id="downloadCounterCard"(?:(?!<\/section>)[\s\S])*?id="downloadCounterValue"(?:(?!<\/section>)[\s\S])*?<\/section>\s*<!-- State Download Map -->\s*<section id="stateMapCard"/);
  assert.match(html, /id="stateMapCard"(?:(?!<\/section>)[\s\S])*?<\/section>\s*<!-- Export guidance and privacy -->\s*<footer class="site-footer">/);
  assert.match(html, /<strong>Privacy:<\/strong> Everything runs locally in your browser\. No names, license numbers, or uploaded images are sent to a server, stored in cookies or local storage, or tracked with analytics\./);
  assert.equal([...html.matchAll(/<script>/g)].length, 1);
  assert.match(html, /function triggerDownload\(blob, filename, stateCode\) \{[\s\S]*?incrementDownloadCount\(\);\s*\}/);
  assert.match(html, /applyState\(initialStateCode\);\s*loadDownloadCount\(\);/);
});

test("client counter is optimistic, sends only anonymous increments and never goes backward", async () => {
  const vm = require("node:vm");
  const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const counter = script.slice(script.indexOf("let downloadCount ="), script.indexOf("function exportRaster("));
  const pending = [];
  const calls = [];
  const classes = new Set();
  const counterValue = { textContent: "—", classList: {
    add: value => classes.add(value), remove: value => classes.delete(value)
  }};
  const context = {
    el: { downloadCounterValue: counterValue },
    fetch: (url, options) => {
      calls.push({ url, options });
      if (options.method === "GET") return Promise.resolve({ ok: true, json: async () => ({ count: 41 }) });
      return new Promise(resolve => pending.push(resolve));
    },
    setTimeout() {}, clearTimeout() {},
    URL: { createObjectURL: () => "blob:local-test", revokeObjectURL() {} },
    document: {
      createElement: () => ({ click() {}, remove() {} }),
      body: { appendChild() {} }
    }
  };
  vm.runInNewContext(counter + "\nthis.counter = { loadDownloadCount, triggerDownload, incrementDownloadCount };", context);
  await context.counter.loadDownloadCount();
  assert.equal(counterValue.textContent, "41");
  for (const ext of ["png", "pdf", "jpg", "svg"]) {
    context.counter.triggerDownload(new Blob(["test"]), "local-test." + ext);
  }
  assert.equal(counterValue.textContent, "45");
  assert.equal(classes.has("is-bumping"), true);
  assert.equal(calls.length, 5);
  for (const { url, options } of calls) {
    assert.equal(url, "/api/downloads");
    assert.equal(options.credentials, "omit");
    assert.equal(options.body, undefined);
  }
  assert.equal(calls.filter(({ options }) => options.method === "POST").length, 4);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  pending[3]({ ok: true, json: async () => ({ count: 50 }) });
  await flush();
  assert.equal(counterValue.textContent, "50");
  pending[0]({ ok: true, json: async () => ({ count: 42 }) });
  pending[1]({ ok: false });
  pending[2]({ ok: true, json: async () => ({ count: 44 }) });
  await flush();
  assert.equal(counterValue.textContent, "50");
});

test("each license type maintains an isolated global download counter in HTTP API and Firestore", async () => {
  await withServer(createMemoryStore(41), async base => {
    await assertResponse(await fetch(base + "/api/downloads"), 200, { count: 41 });
    await assertResponse(await fetch(base + "/api/downloads?type=pe"), 200, { count: 41 });
    for (const type of ["architect", "landscape_architect", "land_surveyor"]) {
      await assertResponse(await fetch(`${base}/api/downloads?type=${type}`), 200, { count: 0 });
    }
    await assertResponse(await fetch(base + "/api/downloads?type=architect", { method: "POST" }), 200, { count: 1 });
    await assertResponse(await fetch(base + "/api/downloads?type=architect", { method: "POST" }), 200, { count: 2 });
    await assertResponse(await fetch(base + "/api/downloads?type=landscape_architect", { method: "POST" }), 200, { count: 1 });
    await assertResponse(await fetch(base + "/api/downloads?type=land_surveyor", { method: "POST" }), 200, { count: 1 });
    await assertResponse(await fetch(base + "/api/downloads"), 200, { count: 41 });
    await assertResponse(await fetch(base + "/api/downloads?type=architect"), 200, { count: 2 });
    await assertResponse(await fetch(base + "/api/downloads?type=landscape_architect"), 200, { count: 1 });
    await assertResponse(await fetch(base + "/api/downloads?type=land_surveyor"), 200, { count: 1 });
    await assertResponse(await fetch(base + "/api/downloads?type=unknown"), 400, { error: "Invalid license type" });
  });

  const docs = [];
  const store = createFirestoreStore({
    projectId: "example-project",
    databaseId: "example-db",
    fetchImpl: async (url, options) => {
      if (url === tokenUrl) return json({ access_token: "mock-token", expires_in: 3600 });
      docs.push({ url, body: options.body ? JSON.parse(options.body) : null });
      if (options.method === "GET") return json({ fields: { count: { integerValue: "7" } } });
      return json({ writeResults: [{ transformResults: [{ integerValue: "8" }] }] });
    }
  });
  assert.equal(await store.getCount("landscape_architect"), 7);
  assert.equal(await store.incrementCount("land_surveyor"), 8);
  assert.equal(docs[0].url, restRoot + "/stats/downloads_landscape_architect");
  assert.equal(docs[1].body.writes[0].transform.document, documentRoot + "/stats/downloads_land_surveyor");
});
