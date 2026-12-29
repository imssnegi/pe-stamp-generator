const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { createCanvas } = require("@napi-rs/canvas");

const read = file => fs.readFileSync(path.join(__dirname, "../public", file), "utf8");

// Only stub UI plumbing. Use a real Canvas 2D implementation for drawing,
// font metrics, image encoding and pixel measurements.
function loadApp(overrides = {}) {
  const html = read("index.html");
  const elements = {};
  for (const [, id] of html.matchAll(/\bid="(\w+)"/g)) {
    const listeners = {};
    const classes = new Set();
    elements[id] = {
      value: "", dataset: {}, validity: {}, children: [], files: [],
      set innerHTML(_) { this.children = []; },
      classList: {
        add(key) { classes.add(key); }, remove(key) { classes.delete(key); },
        toggle(key, on) { if (on) classes.add(key); else classes.delete(key); },
        contains(key) { return classes.has(key); }
      },
      appendChild(option) { this.children.push(option); },
      setAttribute() {}, focus() {},
      addEventListener(event, fn) { listeners[event] = fn; },
      fire(event, value) { this.value = value; return listeners[event]({target:this}); }
    };
  }
  elements.previewCanvas = createCanvas(1,1);
  const document = {
    getElementById: id => elements[id],
    createElement: tag => {
      if (tag !== "canvas") return {};
      const canvas = createCanvas(1,1);
      if (typeof canvas.toBlob !== "function") canvas.toBlob = (callback, mime) => {
        setImmediate(() => callback(new Blob([canvas.toBuffer(mime)], {type: mime})));
      };
      return canvas;
    },
    querySelectorAll: () => []
  };
  const context = {document, window:{}, Blob, clearTimeout, setTimeout: () => {}, ...overrides};
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const expose = "globalThis.app = {state, el, applyState, applyLicenseType, LICENSE_TYPES, SPECS_BY_TYPE, " +
    "STATE_CODES, BOARD_LINKS, EMBLEMS, generateSvgString, getExportDimensions, drawStampToCanvas, " +
    "exportIssue, renderPreview, sizes, activeSizes, buildFilename, innerRadius, rimRadius, getSpec, emblemRuns, SealExport};";
  vm.runInNewContext(read("seal-export.js") + "\n" + script.replace(/\}\)\(\);\s*$/, expose + "})();"), context);
  return context.app;
}

function fill(app, code) {
  app.applyState(code);
  Object.assign(app.state, {
    name:"SAMPLE ENGINEER", licenseNumber:code === "MI" ? "0000012345" : "84219",
    discipline:"CIVIL", city:"MEMPHIS", region:"TN", registration:"2017-02-01"
  });
  if (app.EMBLEMS[code]) {
    // Synthetic two-pixel test artwork, never shipped as a state emblem.
    app.state.emblem = app.emblemRuns([0,0,0,255, 255,255,255,255], 2, 1);
  }
  app.renderPreview();
  assert.equal(app.exportIssue(), "", code);
}

function visibleBounds(canvas) {
  const {width, height} = canvas;
  const rgba = canvas.getContext("2d").getImageData(0,0,width,height).data;
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!rgba[4 * (y * width + x) + 3]) continue;
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
  }
  return [right - left + 1, bottom - top + 1];
}

test("all jurisdictions render at their visible preset size with vector SVG geometry", () => {
  const app = loadApp();
  assert.equal(app.STATE_CODES.length, 51);
  const widths = new Map();
  for (const [inches, states] of [
    [1.5,"AZ CT GA HI MA NJ NM SC VT"], [1.5625,"NH"], [1.625,"CO ID KS KY LA MI NC"],
    [1.7,"NV"], [1.875,"FL"], [2,"MT OR RI SD VA"], [3,"MN"]
  ]) {
    for (const code of states.split(" ")) widths.set(code, inches);
  }
  const canvas = createCanvas(1,1);
  for (const code of app.STATE_CODES) {
    fill(app, code);
    const {width, height, inchesW} = app.getExportDimensions();
    assert.equal(inchesW, widths.get(code) ?? 1.75, code);
    assert.equal(width, Math.ceil(inchesW * 600), code);
    app.drawStampToCanvas(canvas, {width,height,transparentBg:true});
    const [w,h] = visibleBounds(canvas);
    assert.ok(w > 0 && h > 0, code);
    if (code === "OR") {
      // Oregon's 2" split-arch circle spans y = 0..width; EXPIRES: sits below it.
      const rgba = canvas.getContext("2d").getImageData(0, 0, width, width).data;
      let top = width, bottom = -1;
      for (let y = 0; y < width; y++) {
        for (let x = 0; x < width; x++) {
          if (rgba[4 * (y * width + x) + 3]) {
            top = Math.min(top, y); bottom = Math.max(bottom, y);
          }
        }
      }
      assert.ok(Math.abs((bottom - top + 1) - width) <= 1, "OR seal height " + (bottom - top + 1));
      assert.ok(h > width, "OR external EXPIRES line extends below seal");
    } else if (code !== "MN") {
      assert.ok(Math.abs(h - width) <= 1, code + " height " + h);
      assert.ok(Math.abs(w - width) <= 1, code + " width " + w);
    }
    const svg = app.generateSvgString();
    assert.ok(svg.includes('width="' + inchesW + 'in"'), code);
    assert.match(svg, /<(path|rect) /);
    assert.doesNotMatch(svg, /<image|data:image|undefined|NaN|Infinity/);
    assert.doesNotMatch(app.BOARD_LINKS[code].url, /ncees/);
    if (process.env.SEAL_TEST_DIR) {
      const out = ext => path.join(process.env.SEAL_TEST_DIR, code + ext);
      fs.writeFileSync(out(".svg"), svg);
      fs.writeFileSync(out(".png"), canvas.toBuffer("image/png"));
    }
  }
});

test("sample, missing emblem and incomplete fields block all downloads and copy", () => {
  const app = loadApp();
  const {el,state} = app;
  const buttons = [el.downloadPngBtn,el.downloadJpgBtn,el.downloadSvgBtn,el.downloadPdfBtn,el.copyPngBtn];
  assert.ok(buttons.every(btn => btn.disabled));
  // All six emblem states ship with official built-in artwork and export cleanly,
  // while exposing optional custom emblem override and reset back to built-in art.
  for (const code of ["CT", "LA", "MD", "NY", "TN", "WA"]) {
    fill(app, code);
    assert.equal(app.exportIssue(), "", code);
    assert.ok(buttons.every(btn => !btn.disabled), code);
    assert.ok(!el.emblemWrap.classList.contains("hidden"), code + " shows optional emblem override");
    assert.ok(el.emblemResetBtn.classList.contains("hidden"), code + " hides reset before override");
    const builtInSvg = app.generateSvgString();
    assert.doesNotMatch(builtInSvg, />EMBLEM</, code);
    state.emblem = app.emblemRuns([0,0,0,255, 255,255,255,255], 2, 1);
    app.renderPreview();
    assert.ok(!el.emblemResetBtn.classList.contains("hidden"), code + " shows reset when overridden");
    assert.notEqual(app.generateSvgString(), builtInSvg, code + " uses custom emblem override");
    el.emblemResetBtn.fire("click");
    assert.equal(state.emblem, null, code + " resets emblem");
    assert.ok(el.emblemResetBtn.classList.contains("hidden"), code + " hides reset after restore");
    assert.equal(app.generateSvgString(), builtInSvg, code + " restores built-in emblem");
  }
  assert.ok(app.sizes("WA").includes(1.75) && app.sizes("WA").length > 1);
  // Washington Structural Engineer (SE) toggle
  fill(app, "WA");
  el.waStructural.checked = true;
  el.waStructural.fire("change");
  const waSeSvg = app.generateSvgString();
  const waSeText = [...waSeSvg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  assert.match(waSeText, /STRUCTURAL ENGINEER/);
  assert.match(el.boardBadge.textContent, /\(SE\)/);
  if (process.env.SEAL_TEST_DIR) {
    const c = createCanvas(1,1);
    const dims = app.getExportDimensions();
    app.drawStampToCanvas(c, {...dims, transparentBg:true});
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, "WA_SE.png"), c.toBuffer("image/png"));
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, "WA_SE.svg"), waSeSvg);
  }
  fill(app,"OR");
  el.registration.fire("input","");
  assert.match(app.exportIssue(), /registration date/);
  el.registration.fire("input","2018-04-09");
  el.expDate.fire("input","2030-10-31");
  const orSvg = app.generateSvgString();
  const orText = [...orSvg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  assert.match(orText, /APR\. 9, 2018/);
  assert.match(orSvg, />EXPIRES: 10\/31\/2030<\/text>/);
  // Oregon Exhibit 1B (STRUCTURAL top crest) and RENEWS: label
  el.orExpLabel.fire("change", "RENEWS");
  el.orStructural.checked = true;
  el.orStructural.fire("change");
  const or1bDims = app.getExportDimensions();
  assert.equal(or1bDims.inchesW, 2);
  assert.equal(or1bDims.logicalHeight, 1211);
  const or1bSvg = app.generateSvgString();
  const or1bText = [...or1bSvg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  assert.match(or1bText, /STRUCTURAL/);
  assert.match(or1bSvg, />RENEWS: 10\/31\/2030<\/text>/);
  assert.match(el.boardBadge.textContent, /Ex\. 1B/);
  const or1bCanvas = createCanvas(1,1);
  app.drawStampToCanvas(or1bCanvas, {...or1bDims, transparentBg:true});
  const [or1bW, or1bH] = visibleBounds(or1bCanvas);
  // Split-arch flat ends narrow horizontal span slightly (~1192 px for a 1200 px 2" circle).
  assert.ok(or1bW >= or1bDims.width - 12 && or1bW <= or1bDims.width, "OR 1B width " + or1bW);
  assert.ok(or1bH > or1bDims.width + 180 && or1bH <= or1bDims.height, "OR 1B height " + or1bH);
  if (process.env.SEAL_TEST_DIR) {
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, "OR_1B.png"), or1bCanvas.toBuffer("image/png"));
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, "OR_1B.svg"), or1bSvg);
  }
  el.stateSelect.fire("change","NV");
  for (const k of ["licenseNumber","discipline","registration","expDate","city","region"]) assert.equal(state[k],"");
  assert.equal(state.orStructural, false);
  assert.equal(state.orExpLabel, "EXPIRES");
  assert.equal(state.waStructural, false);
  assert.ok(el.emblemWrap.classList.contains("hidden"));
  assert.equal(state.name,"SAMPLE ENGINEER");
  assert.ok(buttons.every(btn => btn.disabled));
  el.licenseNumber.fire("input","01234");
  el.disciplineSelect.fire("change","CIVIL");
  assert.ok(buttons.every(btn => !btn.disabled));
  el.resetBtn.fire("click");
  assert.equal(state.licenseNumber,"");
  assert.equal(state.name,"");
});

test("license formatting and conditional disciplines", () => {
  const app = loadApp();
  const {el,state} = app;
  fill(app,"TX");
  el.licenseNumber.fire("input","P.E. 001234");
  assert.match(app.generateSvgString(), />001234<\/text>/);
  el.engineerName.fire("input","ENGINEER, P.E.");
  assert.ok(app.exportIssue());
  fill(app,"WI");
  state.licenseNumber = "01234-006";
  assert.match(app.generateSvgString(), />01234<[\s\S]+>MEMPHIS<[\s\S]+>TN</);
  state.region = "";
  assert.ok(app.exportIssue());
  fill(app,"CT");
  state.licenseNumber = "PEN.000123";
  assert.match(app.generateSvgString(), />123</);
  fill(app,"IN");
  assert.equal(app.getSpec().sideMark, "dot");
  assert.match(app.generateSvgString(), />No\. 84219</);
  fill(app,"MI");
  assert.equal(app.getSpec().outerBorder, "rope");
  assert.match(app.generateSvgString(), />0000012345</);
  state.licenseNumber = "12345";
  assert.ok(app.exportIssue());
  fill(app,"MT");
  assert.equal(app.getSpec().innerBottom, "LICENSED");
  fill(app,"OH");
  assert.equal(app.getSpec().sideMark, "none");
  fill(app,"PA");
  assert.match(app.generateSvgString(), />NO\. 84219</);
  fill(app,"AK");
  assert.match(app.generateSvgString(), />No. CE-84219</);
  state.discipline = "STRUCTURAL";
  assert.match(app.generateSvgString(), />No. 84219</);
  fill(app,"HI");
  state.discipline = "CHEMICAL";
  assert.match(app.generateSvgString(), />No. 84219-Ch\.</);
  state.discipline = "UNKNOWN";
  assert.ok(app.exportIssue());
  fill(app,"RI");
  el.licenseNumber.fire("input","6365");
  assert.equal(app.exportIssue(),"");
  assert.doesNotMatch(app.generateSvgString(), /CIVIL/);
  el.licenseNumber.fire("input","6366");
  assert.ok(app.exportIssue());
  el.disciplineSelect.fire("change","CIVIL");
  assert.match(app.generateSvgString(), />CIVIL</);
  state.name = "A & B <TEST>";
  assert.match(app.generateSvgString(), /A &amp; B &lt;TEST&gt;/);
});

test("size limits, inner circles, exact fractional inches and signature space", () => {
  const app = loadApp();
  fill(app,"FL");
  assert.ok(app.sizes("FL").every(x => x >= 1.875));
  app.state.diameter = 1.5;
  assert.ok(app.exportIssue());
  for (const [code,outer,inner] of [["GA",1.5,1],["OK",1.75,1.125],["OK",1.5625,1.0625],
    ["KS",1.625,1.0625],["NH",1.5625,0.9375],["ND",1.75,1.25],["HI",1.5,1.125]]) {
    fill(app,code);
    app.state.diameter = outer;
    const spec = app.getSpec();
    assert.ok(Math.abs(outer * app.innerRadius(spec) / app.rimRadius(spec) - inner) < 1e-8);
  }
  fill(app,"NH");
  app.state.dpi = 300;
  app.state.showSigLine = true;
  assert.match(app.generateSvgString(), /width="1.5625in" height="1.84375in"/);
  assert.equal(app.getExportDimensions().width,469);
  const canvas = createCanvas(1,1);
  app.drawStampToCanvas(canvas, {...app.getExportDimensions(),transparentBg:true});
  assert.equal(visibleBounds(canvas)[0],469);
  assert.ok(canvas.height > 469);
  const before = app.generateSvgString();
  app.state.showDimensions = true;
  app.state.dpi = 1200;
  app.state.finish = "ink";
  assert.equal(app.generateSvgString(),before);
  fill(app,"MN");
  assert.match(app.generateSvgString(), /width="3in" height="1.68in"/);
});

test("PNG and JPEG print metadata and true-size PDF", async () => {
  const app = loadApp();
  fill(app,"FL");
  for (const dpi of [300,600,1200]) {
    app.state.dpi = dpi;
    const dims = app.getExportDimensions();
    const canvas = createCanvas(1,1);
    assert.ok(dims.width / dpi >= 1.875);
    for (const type of ["image/png","image/jpeg"]) {
      app.drawStampToCanvas(canvas,{...dims, transparentBg:type === "image/png"});
      const raw = new Blob([canvas.toBuffer(type)],{type});
      const encoded = await app.SealExport.withDensity(raw, dpi);
      const bytes = Buffer.from(await encoded.arrayBuffer());
      const isPng = type === "image/png";
      if (isPng) {
        const pos = bytes.indexOf("pHYs");
        assert.ok(pos > 0);
        assert.equal(bytes.readUInt32BE(pos + 4), Math.round(dpi / 0.0254));
        assert.equal(bytes.readUInt32BE(pos + 8), bytes.readUInt32BE(pos + 4));
        assert.equal(bytes.indexOf("pHYs", pos + 4), -1);
      } else {
        assert.equal(bytes[13], 1);
        assert.equal(bytes.readUInt16BE(14), dpi);
        assert.equal(bytes.readUInt16BE(16), dpi);
        const pdf = Buffer.from(await app.SealExport.pdf(raw, dims).arrayBuffer());
        assert.ok(pdf.includes("/MediaBox [0 0 135 135]"));
        if (process.env.SEAL_TEST_DIR) fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, dpi + ".pdf"), pdf);
      }
      if (process.env.SEAL_TEST_DIR) fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, dpi + (isPng ? ".png" : ".jpg")), bytes);
    }
  }
});

test("long names fit cleanly across all 51 jurisdictions and illegible names warn before export", () => {
  const app = loadApp();
  const longName = "CHRISTOPHER ALEXANDER MONTGOMERY";
  for (const code of app.STATE_CODES) {
    fill(app, code);
    app.state.name = longName;
    app.renderPreview();
    assert.equal(app.exportIssue(), "", code + " should allow 32-char name");
    const svg = app.generateSvgString();
    const text = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
    for (const word of longName.split(" ")) {
      assert.ok(text.includes(word), code + " SVG missing word " + word);
    }
  }
  // Virginia splits long names onto two horizontal lines for legibility
  fill(app, "VA");
  app.state.name = longName;
  const vaSvg = app.generateSvgString();
  assert.doesNotMatch(vaSvg, />CHRISTOPHER ALEXANDER MONTGOMERY<\/text>/);
  assert.match(vaSvg, />CHRISTOPHER<\/text>/);
  assert.match(vaSvg, />ALEXANDER MONTGOMERY<\/text>/);

  // An extreme 48-char wide name that collapses below legibility warns and blocks export
  fill(app, "CO");
  app.state.name = "W".repeat(48);
  app.renderPreview();
  assert.match(app.exportIssue(), /too long to stay legible/);
  assert.ok(app.el.downloadPngBtn.disabled);
});

test("clearing the license and switching states redraw the draft without a fake or stale number", () => {
  const app = loadApp();
  const {el, state} = app;
  const initialCanvas = el.previewCanvas.toBuffer("image/png");
  assert.equal(state.pinned, false);
  assert.equal(el.exportStatus.textContent, "Enter your licensed name and license number.");
  el.engineerName.fire("input", "SAMPLE ENGINEER");
  assert.equal(el.exportStatus.textContent, "Enter your license number.");
  el.licenseNumber.fire("input", "84219");
  assert.doesNotMatch(el.exportStatus.textContent, /Enter your license number/);
  el.stateSelect.fire("change", "FL");
  assert.equal(el.licenseNumber.value, "");
  assert.equal(state.licenseNumber, "");
  assert.equal(state.name, "SAMPLE ENGINEER");
  assert.equal(el.exportStatus.textContent, "Enter your license number.");
  const text = [...app.generateSvgString().matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  assert.doesNotMatch(text, /84219|00000/);
  assert.match(text, /—/);
  assert.ok(el.downloadPngBtn.disabled);
  el.stateSelect.fire("change", "NV");
  el.licenseNumber.fire("input", "12345");
  el.resetBtn.fire("click");
  assert.equal(el.engineerName.value, "");
  assert.equal(el.licenseNumber.value, "");
  assert.deepEqual(el.previewCanvas.toBuffer("image/png"), initialCanvas);
  assert.match(el.resetStatus.textContent, /Cleared license details/);
  assert.ok(el.downloadPngBtn.disabled);
  for (const code of app.STATE_CODES) {
    app.applyState(code);
    const sampleText = [...app.generateSvgString().matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
    assert.doesNotMatch(sampleText, /00000/, code);
  }
});

test("copy starts clipboard write during click, and shows success or a useful failure", async () => {
  let copies = 0;
  class ClipboardItem {
    constructor(data) { this.data = data; }
  }
  const app = loadApp({
    window: {ClipboardItem},
    navigator: { clipboard: { write(items) {
      copies++;
      return Promise.resolve(items[0].data["image/png"]).then(blob => {
        assert.equal(blob.type, "image/png");
        assert.ok(blob.size > 0);
      });
    } } },
  });
  fill(app, "NV");
  const copy = app.el.copyPngBtn.fire("click");
  assert.equal(copies, 1);
  await copy;
  assert.match(app.el.toast.textContent, /Copied transparent PNG/);
  const unsupported = loadApp();
  fill(unsupported, "NV");
  await unsupported.el.copyPngBtn.fire("click");
  assert.match(unsupported.el.toast.textContent, /not supported.*Download the PNG/);
});

test("top license dropdown switches UI and renders all 51 jurisdictions for Architect, Landscape Architect, and Land Surveyor", () => {
  const events = [];
  const app = loadApp({
    window: {
      dispatchEvent(ev) { events.push(ev); }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    }
  });
  assert.deepEqual([...app.LICENSE_TYPES], ["pe", "architect", "landscape_architect", "land_surveyor"]);

  const expectedByType = {
    architect: {
      prefix: "architect-stamp-",
      compliance: "For licensed architects only.",
      label: "Architect name",
      counter: "Architect Seals Downloaded",
      map: "Architect Seal Downloads Across All 51 Jurisdictions",
      keyword: /ARCHITECT/i
    },
    landscape_architect: {
      prefix: "landscape-architect-stamp-",
      compliance: "For licensed landscape architects only.",
      label: "Landscape architect name",
      counter: "Landscape Architect Seals Downloaded",
      map: "Landscape Architect Seal Downloads Across All 51 Jurisdictions",
      keyword: /ARCHITECT/i
    },
    land_surveyor: {
      prefix: "land-surveyor-stamp-",
      compliance: "For licensed land surveyors only.",
      label: "Land surveyor name",
      counter: "Land Surveyor Seals Downloaded",
      map: "Land Surveyor Seal Downloads Across All 51 Jurisdictions",
      keyword: /SURVEYOR/i
    }
  };

  const canvas = createCanvas(1, 1);
  for (const [type, meta] of Object.entries(expectedByType)) {
    app.el.licenseTypeSelect.fire("change", type);
    assert.equal(app.state.licenseType, type);
    assert.equal(app.el.complianceLead.textContent, meta.compliance);
    assert.equal(app.el.licenseeNameLabel.textContent, meta.label);
    assert.equal(app.el.downloadCounterLabel.textContent, meta.counter);
    assert.equal(app.el.stateMapTitle.textContent, meta.map);
    assert.equal(events.at(-1)?.type, "license-type-changed");
    assert.equal(events.at(-1)?.detail?.licenseType, type);

    for (const code of app.STATE_CODES) {
      app.applyState(code);
      assert.ok(app.el.disciplineWrap.classList.contains("hidden"), `${type}:${code} hides engineering discipline`);
      assert.ok(app.el.waOptionsWrap.classList.contains("hidden"), `${type}:${code} hides WA SE toggle`);
      Object.assign(app.state, {
        name: "JANE ALEXANDRA SAMPLE",
        licenseNumber: "84219",
        city: "MILWAUKEE",
        region: "WI",
        registration: "2019-06-15"
      });
      app.renderPreview();
      assert.equal(app.exportIssue(), "", `${type}:${code} exportIssue`);
      assert.ok(app.buildFilename("png").startsWith(meta.prefix), `${type}:${code} filename`);

      const { width, height, inchesW } = app.getExportDimensions();
      app.drawStampToCanvas(canvas, { width, height, transparentBg: true });
      const [w, h] = visibleBounds(canvas);
      assert.ok(w > 0 && h > 0, `${type}:${code} visible pixels`);

      const svg = app.generateSvgString();
      assert.ok(svg.includes(`width="${inchesW}in"`), `${type}:${code} svg width`);
      assert.doesNotMatch(svg, /<image|data:image|undefined|NaN|Infinity/, `${type}:${code} clean svg`);
      const text = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
      assert.doesNotMatch(text, /ENGINEER/i, `${type}:${code} must not contain ENGINEER`);
      assert.match(text, meta.keyword, `${type}:${code} contains profession title`);
    }
  }
});

test("WA/OR landscape architecture use the distinct board illustrations and required fields", () => {
  const app = loadApp();
  const {state, el} = app;
  const textOf = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  const saveSample = (name) => {
    if (!process.env.SEAL_TEST_DIR) return;
    const canvas = createCanvas(1, 1);
    app.drawStampToCanvas(canvas, {...app.getExportDimensions(), transparentBg: false});
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, name + ".png"), canvas.toBuffer("image/png"));
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, name + ".svg"), app.generateSvgString());
  };
  app.applyLicenseType("landscape_architect");
  app.applyState("WA");
  Object.assign(state, {name: "JANE Q. SAMPLE", licenseNumber: "1234", expDate: "2028-06-30"});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  assert.equal(app.getSpec().layout, "washington_landscape");
  assert.match(el.boardSourceLink.href, /308-13-055/);
  assert.ok(el.emblemWrap.classList.contains("hidden"), "WA LA uses the authorized tree only");
  assert.ok(el.registrationWrap.classList.contains("hidden"));
  assert.ok(!el.expWrap.classList.contains("hidden"));
  assert.match(el.stateNote.textContent, /Sign adjacent/);
  const wa = app.generateSvgString(), waText = textOf(wa);
  assert.match(waText, /STATE OF WASHINGTON/);
  assert.match(waText, /LICENSED LANDSCAPE ARCHITECT/);
  assert.match(waText, /JANE Q\. SAMPLE/);
  assert.match(waText, /NO\. 1234 EXP\. 06\/30\/2028/);
  assert.doesNotMatch(waText, /REGISTERED|PROFESSIONAL ENGINEER/);
  assert.doesNotMatch(wa, /<image|data:image|undefined|NaN/);
  const blankExpiry = (state.expDate = "", app.generateSvgString());
  assert.match(textOf(blankExpiry), /NO\. 1234 EXP\./);
  assert.notEqual(blankExpiry, wa);
  state.expDate = "2028-06-30";
  saveSample("WA_LA");

  app.applyState("OR");
  Object.assign(state, {name: "Jane Q. Sample", licenseNumber: "998", autoUppercase: false});
  assert.match(app.exportIssue(), /original registration date/);
  assert.ok(!el.registrationWrap.classList.contains("hidden"));
  assert.ok(!el.expWrap.classList.contains("hidden"));
  assert.ok(el.orOptionsWrap.classList.contains("hidden"));
  assert.ok(el.showSigLine.disabled);
  assert.equal(app.getSpec().layout, "oregon_landscape");
  assert.deepEqual(Array.from(app.activeSizes()), [1.625]);
  assert.equal(app.getExportDimensions().inchesW, 1.625);
  Object.assign(state, {registration: "2017-02-01", expDate: "2028-06-30"});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  const or = app.generateSvgString(), orText = textOf(or);
  assert.match(orText, /REGISTEREDLANDSCAPE ARCHITECT998Jane Q\. SampleOREGON02\/01\/2017EXPIRES: 06\/30\/2028/);
  assert.doesNotMatch(orText, /PROFESSIONAL ENGINEER|STATE OF OREGON|SIGNATURE/);
  assert.match(or, /width="1\.625in"/);
  assert.doesNotMatch(or, /<image|data:image|undefined|NaN/);
  saveSample("OR_LA");

  // PE retains its board-authorized designs while preventing a misleading
  // below-seal signature line that contradicts the over/through-signing rules.
  app.applyLicenseType("pe");
  fill(app, "WA");
  assert.ok(el.showSigLine.disabled);
  assert.match(el.stateNote.textContent, /sign directly over the seal/i);
  state.showSigLine = true;
  assert.equal(app.getExportDimensions().logicalHeight, 1000);
  assert.doesNotMatch(textOf(app.generateSvgString()), /SIGNATURE/);
  saveSample("WA_PE");
  fill(app, "OR");
  assert.ok(el.showSigLine.disabled);
  assert.match(el.stateNote.textContent, /Sign through the center gap/);
  assert.deepEqual(Array.from(app.activeSizes()), [2]);
  assert.equal(app.getExportDimensions().logicalHeight, 1115);
  state.showSigLine = true;
  assert.equal(app.getExportDimensions().logicalHeight, 1115);
  assert.doesNotMatch(textOf(app.generateSvgString()), /SIGNATURE/);
  saveSample("OR_PE");
});

test("WA/OR architects and surveyors follow separate official layouts and physical dimensions", () => {
  const app = loadApp();
  const {state, el} = app;
  const textOf = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  const preview = (id) => {
    const dims = app.getExportDimensions();
    const canvas = createCanvas(1,1);
    app.drawStampToCanvas(canvas, {...dims, transparentBg: true});
    const bounds = visibleBounds(canvas);
    assert.ok(bounds[0] >= dims.width * 0.9 && bounds[0] <= dims.width, id + " visible width");
    assert.ok(bounds[1] >= dims.height * 0.8 && bounds[1] <= dims.height, id + " visible height");
    const svg = app.generateSvgString();
    assert.doesNotMatch(svg, /<image|data:image|undefined|NaN|Infinity/, id);
    assert.match(svg, new RegExp('width="' + dims.inchesW + 'in"'));
    assert.match(svg, new RegExp('height="' + dims.inchesH + 'in"'));
    if (process.env.SEAL_TEST_DIR) {
      app.drawStampToCanvas(canvas, {...dims, transparentBg: false});
      fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, id + ".png"), canvas.toBuffer("image/png"));
      fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR, id + ".svg"), svg);
    }
    return svg;
  };
  app.applyLicenseType("architect");
  app.applyState("WA");
  Object.assign(state, {name: "Jane Q. Sample", licenseNumber: "1234", autoUppercase: false});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  assert.equal(app.getSpec().layout, "washington_architect");
  assert.equal(app.getExportDimensions().inchesW, 2);
  assert.equal(app.getExportDimensions().logicalHeight, 740);
  assert.match(el.artLink.href, /308-12-081&pdf=true/);
  assert.ok(el.showSigLine.disabled);
  const waArchitect = preview("WA_ARCH");
  assert.match(textOf(waArchitect), /1234REGISTEREDARCHITECTJane Q\. SampleSTATE OF WASHINGTON/);
  assert.doesNotMatch(textOf(waArchitect), /ENGINEER|LAND SURVEYOR|\(signature\)/);

  app.applyState("OR");
  state.name = "Jane Q. Sample";
  assert.match(app.exportIssue(), /city and two-letter state/);
  Object.assign(state, {city: "Salem", region: "OR"});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  assert.match(el.licenseNumberLabel.textContent, /optional/);
  assert.match(el.cityLabel.textContent, /Principal office/);
  assert.match(el.regionLabel.textContent, /Principal office/);
  assert.ok(!el.cityWrap.classList.contains("hidden") && !el.regionWrap.classList.contains("hidden"));
  assert.ok(el.expWrap.classList.contains("hidden") && el.showSigLine.disabled);
  assert.match(el.boardSourceLink.href, /professional-stamp/i);
  const blank = app.generateSvgString();
  assert.match(textOf(blank), /REGISTERED ARCHITECTSTATE OF OREGONJane Q\. SampleSALEM, OR/);
  assert.doesNotMatch(textOf(blank), /Lic\. #|—/);
  state.licenseNumber = "ABC";
  assert.match(app.exportIssue(), /leave it blank/);
  state.licenseNumber = "1234";
  assert.equal(app.exportIssue(), "");
  const orArch = preview("OR_ARCH");
  assert.match(textOf(orArch), /Lic\. # 1234/);
  assert.doesNotMatch(textOf(orArch), /PROFESSIONAL ENGINEER|EXPIRES/);

  app.applyLicenseType("land_surveyor");
  app.applyState("WA");
  Object.assign(state, {name: "Jane Q. Sample", licenseNumber: "84219"});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  assert.equal(app.getSpec().layout, "washington_surveyor");
  assert.ok(el.showSigLine.disabled);
  assert.ok(el.emblemWrap.classList.contains("hidden"));
  assert.match(el.artLink.href, /196-23-010&pdf=true/);
  const waSurveyor = preview("WA_LS");
  const waText = textOf(waSurveyor);
  assert.match(waText, /PROFESSIONAL LAND SURVEYOR/);
  assert.match(waText, /STATE OF WASHINGTON/);
  assert.match(waText, /84219REGISTERED/);
  // Square rope hatch is vector quadratic segments, unlike a PE gear rim.
  assert.match(waSurveyor, /Q[\d.-]+ /);
  assert.doesNotMatch(waText, /ENGINEER/);

  app.applyState("OR");
  Object.assign(state, {name: "Jane Q. Sample", licenseNumber: "84219"});
  assert.match(app.exportIssue(), /original registration date/);
  assert.ok(el.showSigLine.disabled);
  assert.ok(!el.registrationWrap.classList.contains("hidden") && !el.expWrap.classList.contains("hidden"));
  assert.ok(!el.orOptionsWrap.classList.contains("hidden"));
  assert.ok(el.orStructuralWrap.classList.contains("hidden"));
  assert.match(el.boardBadge.textContent, /Ex\. 1C/);
  Object.assign(state, {registration: "2017-03-10", expDate: "2028-06-30"});
  app.renderPreview();
  assert.equal(app.exportIssue(), "");
  assert.deepEqual(Array.from(app.activeSizes()), [2]);
  const dims = app.getExportDimensions();
  assert.equal(dims.inchesW, 2);
  assert.equal(dims.logicalHeight, 1055);
  assert.equal(dims.width, 1200);
  assert.equal(dims.height, 1266);
  const orSurveyor = preview("OR_LS");
  assert.match(textOf(orSurveyor), /REGISTEREDPROFESSIONALLAND SURVEYOROREGONMARCH 10, 2017Jane Q\. Sample84219EXPIRES: 06\/30\/2028/);
  assert.match(orSurveyor, /Q[\d.-]+ /);
  assert.doesNotMatch(textOf(orSurveyor), /ENGINEER|STRUCTURAL/);
  el.orExpLabel.fire("change","RENEWS");
  assert.match(textOf(app.generateSvgString()), /RENEWS: 06\/30\/2028/);
  // State/profession change clears prior data and restores number requirement.
  app.applyLicenseType("pe");
  app.applyState("WA");
  assert.match(app.exportIssue(), /license number/);
  assert.doesNotMatch(el.licenseNumberLabel.textContent, /optional/);
});

test("NH land surveyor uses the Lan 305.03 square transit seal without changing NH PE", () => {
  const app = loadApp();
  fill(app, "NH");
  const peSvg = app.generateSvgString();
  assert.equal(app.getSpec().layout, "standard");
  app.applyLicenseType("land_surveyor");
  fill(app, "NH");
  app.state.name = "JOHN A DOE";
  app.state.licenseNumber = "00084219";
  app.renderPreview();
  const spec = app.getSpec();
  assert.equal(spec.layout, "new_hampshire_surveyor");
  assert.equal(app.getExportDimensions().inchesW, 1.5625);
  assert.equal(app.getExportDimensions().inchesH, 1.5625);
  assert.equal(app.activeSizes().length, 1);
  assert.ok(app.el.showSigLine.disabled);
  assert.match(app.el.boardBadge.textContent, /Lan 305.03/);
  const svg = app.generateSvgString();
  assert.match(svg, /<rect x="5" y="5" width="990" height="990"/);
  assert.match(svg, /<rect x="24" y="24" width="952" height="952"/);
  for (const label of ["STATE OF","NEW HAMPSHIRE","LICENSED","LAND SURVEYOR","No.","00084219","JOHN A DOE","SIGNATURE"]) {
    assert.ok(svg.includes(">" + label + "</text>"), label);
  }
  assert.match(svg, /<path d="M125 922L875 922"/);
  assert.doesNotMatch(svg, /PROFESSIONAL ENGINEER|<image|NaN|undefined/);
  const canvas = createCanvas(1,1);
  app.drawStampToCanvas(canvas, {...app.getExportDimensions(), transparentBg:true});
  assert.deepEqual(visibleBounds(canvas), [938, 938]);
  if (process.env.SEAL_TEST_DIR) {
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR,"NH-LS.png"),canvas.toBuffer("image/png"));
    fs.writeFileSync(path.join(process.env.SEAL_TEST_DIR,"NH-LS.svg"),svg);
  }
  app.applyLicenseType("pe");
  fill(app, "NH");
  assert.equal(app.generateSvgString(), peSvg);
});

test("Pennsylvania architect seal follows the architects board specimen and explains digital authentication", () => {
  const app = loadApp();
  app.applyLicenseType("architect");
  fill(app, "PA");
  Object.assign(app.state, { name: "JANE ALEXANDRA SAMPLE", licenseNumber: "RA12345" });
  app.renderPreview();
  assert.equal(app.getSpec().layout, "pennsylvania_architect");
  assert.equal(app.exportIssue(), "");
  assert.match(app.el.stateNote.textContent, /graphic alone is not an authenticated digital seal/);
  assert.match(app.el.stateNote.textContent, /verifiable authentication/);
  assert.match(app.el.artLink.href, /architects\/Seal-Info\.pdf/);
  assert.match(app.el.boardSourceLink.href, /s9\.141a\.html/);
  const svg = app.generateSvgString();
  const text = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("");
  assert.match(text, /REGISTERED ARCHITECT/);
  assert.match(text, /PENNSYLVANIA/);
  assert.match(text, /JANE ALEXANDRA SAMPLE/);
  assert.match(text, /RA12345/);
  assert.doesNotMatch(text, /ENGINEER|COMMONWEALTH OF/);
  assert.doesNotMatch(svg, /<image|data:image|NaN|Infinity/);
  const canvas = createCanvas(1, 1);
  app.drawStampToCanvas(canvas, {...app.getExportDimensions(), transparentBg:true});
  if (process.env.PA_ARCH_TEST_DIR) fs.writeFileSync(path.join(process.env.PA_ARCH_TEST_DIR,"pa-architect.png"),canvas.toBuffer("image/png"));
  app.applyLicenseType("pe");
  fill(app,"PA");
  assert.equal(app.getSpec().layout,"pennsylvania");
  app.applyLicenseType("land_surveyor");
  fill(app,"PA");
  assert.equal(app.getSpec().layout,"pennsylvania");
});
