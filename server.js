const http = require("http");
const fs = require("fs");
const path = require("path");
const { serveDiscovery } = require("./discovery");
const { serveMcp } = require("./mcp");

const PORT = parseInt(process.env.PORT || "8080", 10);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");
const LEAFLET_DIR = path.resolve(__dirname, "node_modules/leaflet/dist");
const STATE_FIPS = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO",
  "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI",
  "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY",
  "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
  "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH",
  "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
  "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
  "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
  "54": "WV", "55": "WI", "56": "WY"
};
const STATE_CODE_SET = new Set(Object.values(STATE_FIPS));

let cachedGeoJSON;
function getStateGeoJSON() {
  if (!cachedGeoJSON) {
    const topology = require("us-atlas/states-10m.json");
    const { feature } = require("topojson-client");
    const features = feature(topology, topology.objects.states).features
      .filter(f => Object.hasOwn(STATE_FIPS, f.id))
      .map(f => {
        const code = STATE_FIPS[f.id];
        return { type: "Feature", id: code, properties: { code, name: f.properties.name }, geometry: f.geometry };
      });
    if (new Set(features.map(f => f.id)).size !== 51) throw new Error("Incomplete state geometry");
    cachedGeoJSON = JSON.stringify({ type: "FeatureCollection", features });
  }
  return cachedGeoJSON;
}

function validateStateCode(code) {
  if (!STATE_CODE_SET.has(code)) throw new Error("Invalid state code");
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".zip": "application/zip"
};

const indexHtmlPath = path.join(PUBLIC_DIR, "index.html");

const METADATA_ROOT = "http://metadata.google.internal/computeMetadata/v1";
const FALLBACK_PROJECT_ID = "tactile-folder-gtpdm";
const FALLBACK_DATABASE_ID = "pe-stamp-generator-db";

function createMemoryStore(initialCount = 0, initialStateCounts = {}) {
  let count = initialCount;
  const counts = {};
  for (const [code, value] of Object.entries(initialStateCounts)) {
    if (STATE_CODE_SET.has(code) && Number.isSafeInteger(value) && value >= 0) counts[code] = value;
  }
  return {
    async getCount() { return count; },
    async incrementCount() { return ++count; },
    async getStateCounts() { return { ...counts }; },
    async incrementStateCount(code) {
      validateStateCode(code);
      return counts[code] = (counts[code] || 0) + 1;
    }
  };
}

function parseCount(value) {
  const raw = value?.integerValue ?? value?.doubleValue;
  const count = Math.trunc(Number(raw));
  if (raw == null || !Number.isSafeInteger(count) || count < 0) {
    throw new Error("Invalid Firestore counter");
  }
  return count;
}

function createFirestoreStore({
  projectId = process.env.GOOGLE_CLOUD_PROJECT,
  databaseId = process.env.FIRESTORE_DATABASE_ID || FALLBACK_DATABASE_ID,
  fetchImpl = fetch
} = {}) {
  let projectPromise;
  let token;
  let refreshAt = 0;
  let tokenPromise;

  function metadata(path) {
    return fetchImpl(METADATA_ROOT + path, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(5000)
    });
  }

  function getProjectId() {
    if (projectId) return Promise.resolve(projectId);
    projectPromise ??= (async () => {
      try {
        const response = await metadata("/project/project-id");
        if (response.ok) {
          const id = (await response.text()).trim();
          if (id) return id;
        }
      } catch {
        // Use the configured deployment's default if metadata is unavailable.
      }
      return FALLBACK_PROJECT_ID;
    })();
    return projectPromise;
  }

  async function getToken() {
    if (token && Date.now() < refreshAt) return token;
    if (!tokenPromise) {
      tokenPromise = (async () => {
        const response = await metadata("/instance/service-accounts/default/token");
        if (!response.ok) throw new Error("Metadata token request failed");
        const data = await response.json();
        const expiresIn = Number(data.expires_in);
        if (!data.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
          throw new Error("Invalid metadata token");
        }
        token = data.access_token;
        refreshAt = Date.now() + Math.max(0, expiresIn - 60) * 1000;
        return token;
      })().finally(() => { tokenPromise = undefined; });
    }
    return tokenPromise;
  }

  async function firestoreRequest(suffix, method, body) {
    const [pid, accessToken] = await Promise.all([getProjectId(), getToken()]);
    const documentRoot = `projects/${pid}/databases/${databaseId}/documents`;
    return fetchImpl(`https://firestore.googleapis.com/v1/${documentRoot}${suffix}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body(documentRoot)) } : {}),
      signal: AbortSignal.timeout(10000)
    });
  }

  return {
    async getCount() {
      const response = await firestoreRequest("/stats/downloads", "GET");
      if (response.status === 404) return 0;
      if (!response.ok) throw new Error("Firestore read failed");
      const data = await response.json();
      return data.fields?.count == null ? 0 : parseCount(data.fields.count);
    },
    async incrementCount() {
      const response = await firestoreRequest(":commit", "POST", documentRoot => ({
        writes: [{
          transform: {
            document: `${documentRoot}/stats/downloads`,
            fieldTransforms: [{
              fieldPath: "count",
              increment: { integerValue: "1" }
            }]
          }
        }]
      }));
      if (!response.ok) throw new Error("Firestore increment failed");
      const data = await response.json();
      return parseCount(data.writeResults?.[0]?.transformResults?.[0]);
    },
    async getStateCounts() {
      const response = await firestoreRequest("/stats/stateDownloads", "GET");
      if (response.status === 404) return {};
      if (!response.ok) throw new Error("Firestore state counts read failed");
      const data = await response.json();
      const fields = data.fields?.counts?.mapValue?.fields || {};
      const counts = {};
      for (const [code, value] of Object.entries(fields)) {
        if (STATE_CODE_SET.has(code)) counts[code] = parseCount(value);
      }
      return counts;
    },
    async incrementStateCount(code) {
      validateStateCode(code);
      const response = await firestoreRequest(":commit", "POST", documentRoot => ({
        writes: [{
          transform: {
            document: `${documentRoot}/stats/stateDownloads`,
            fieldTransforms: [{
              fieldPath: `counts.${code}`,
              increment: { integerValue: "1" }
            }]
          }
        }]
      }));
      if (!response.ok) throw new Error("Firestore state increment failed");
      const data = await response.json();
      return parseCount(data.writeResults?.[0]?.transformResults?.[0]);
    }
  };
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers
  });
  res.end(JSON.stringify(value));
}

// The state endpoint accepts only a small anonymous JSON payload.
async function readStateCode(req) {
  let body = "";
  let tooLarge = false;
  req.setEncoding("utf8");
  for await (const chunk of req) {
    if (!tooLarge) {
      body += chunk;
      if (Buffer.byteLength(body, "utf8") > 4096) {
        tooLarge = true;
        body = "";
      }
    }
  }
  if (tooLarge) throw new Error("Payload too large");
  const { stateCode } = JSON.parse(body);
  validateStateCode(stateCode);
  return stateCode;
}

async function serveLeaflet(urlPath, res) {
  let filePath;
  try {
    filePath = path.resolve(LEAFLET_DIR, decodeURIComponent(urlPath.slice("/vendor/leaflet/".length)));
  } catch {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  if (filePath !== LEAFLET_DIR && !filePath.startsWith(LEAFLET_DIR + path.sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const stats = await fs.promises.stat(filePath);
    if (!stats.isFile()) throw new Error("Not a file");
    const content = await fs.promises.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

function createAppServer({ store } = {}) {
  store ??= process.env.K_SERVICE || process.env.FIRESTORE_USE_METADATA === "1"
    ? createFirestoreStore()
    : createMemoryStore();
  return http.createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0];

    if (urlPath === "/mcp") { await serveMcp(req, res); return; }
    if (serveDiscovery(req, res, urlPath)) return;

    if (urlPath === "/api/downloads") {
      if (req.method !== "GET" && req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET, POST" });
        return;
      }
      try {
        const count = await (req.method === "GET" ? store.getCount() : store.incrementCount());
        sendJson(res, 200, { count });
      } catch {
        sendJson(res, 503, { error: "Counter unavailable" });
      }
      return;
    }

    if (urlPath === "/api/state-downloads") {
      if (req.method !== "GET" && req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET, POST" });
        return;
      }
      let stateCode;
      if (req.method === "POST") {
        try {
          stateCode = await readStateCode(req);
        } catch {
          sendJson(res, 400, { error: "Invalid stateCode or JSON" });
          return;
        }
      }
      try {
        if (req.method === "GET") {
          sendJson(res, 200, { counts: await store.getStateCounts() });
        } else {
          sendJson(res, 200, { stateCode, count: await store.incrementStateCount(stateCode) });
        }
      } catch {
        sendJson(res, 503, { error: "Counter unavailable" });
      }
      return;
    }

    if (urlPath === "/api/us-states.geojson") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET" });
        return;
      }
      try {
        const data = getStateGeoJSON();
        res.writeHead(200, {
          "Content-Type": "application/geo+json; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff"
        });
        res.end(data);
      } catch {
        sendJson(res, 503, { error: "State boundaries unavailable" });
      }
      return;
    }

    if (urlPath.startsWith("/vendor/leaflet/")) {
      await serveLeaflet(urlPath, res);
      return;
    }

    if (urlPath === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("ok");
      return;
    }

    let filePath = urlPath === "/" ? indexHtmlPath : path.join(PUBLIC_DIR, path.normalize(urlPath));

    // Prevent directory traversal outside public/
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    fs.stat(filePath, (err, stats) => {
      if (err || !stats.isFile()) {
        // Fallback to index.html for clean routes
        filePath = indexHtmlPath;
      }

      fs.readFile(filePath, (readErr, content) => {
        if (readErr) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Internal Server Error");
          return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-cache"
        });
        res.end(content);
      });
    });
  });
}

if (require.main === module) {
  createAppServer().listen(PORT, HOST, () => {
    console.log(`PE Stamp Generator listening on http://localhost:${PORT}`);
  });
}

module.exports = { createAppServer, createFirestoreStore, createMemoryStore };
