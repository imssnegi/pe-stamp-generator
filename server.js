const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT || "8080", 10);
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon"
};

const indexHtmlPath = path.join(PUBLIC_DIR, "index.html");

const METADATA_ROOT = "http://metadata.google.internal/computeMetadata/v1";
const FALLBACK_PROJECT_ID = "tactile-folder-gtpdm";
const FALLBACK_DATABASE_ID = "pe-stamp-generator-db";

function createMemoryStore(initialCount = 0) {
  let count = initialCount;
  return {
    async getCount() { return count; },
    async incrementCount() { return ++count; }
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

function createAppServer({ store } = {}) {
  store ??= process.env.K_SERVICE || process.env.FIRESTORE_USE_METADATA === "1"
    ? createFirestoreStore()
    : createMemoryStore();
  return http.createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0];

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

    if (urlPath === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("ok");
      return;
    }

    let filePath = urlPath === "/" ? indexHtmlPath : path.join(PUBLIC_DIR, path.normalize(urlPath));

    // Prevent directory traversal outside public/
    if (!filePath.startsWith(PUBLIC_DIR)) {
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
          "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600"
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
