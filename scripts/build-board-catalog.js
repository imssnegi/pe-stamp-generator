"use strict";
// Read only checked-in source declarations at build/test time. The runtime
// reads the generated JSON; no user input or remote code is evaluated.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
function buildCatalog() {
  const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  const blocks = ["STATE_SPECS", "BOARD_LINKS"].map(name => {
    const match = html.match(new RegExp(`      const ${name} = \\{[\\s\\S]*?\\n      \\};`));
    if (!match) throw Error("Missing " + name);
    return match[0];
  });
  const sizes = html.match(/      const PRESETS = \[[\s\S]+?\n      function sizes\(code\) \{[\s\S]+?\n      \}/);
  if (!sizes) throw Error("Missing size presets");
  const data = vm.runInNewContext(blocks.join("\n") + "\n" + sizes[0] + `
    Object.entries(STATE_SPECS).map(([code, spec]) => ({
      code, name: spec.name, rule: spec.rule, note: spec.note,
      defaultSizeIn: Number(spec.dia), templateSizesIn: sizes(code),
      rectangular: spec.layout === "minnesota",
      source: BOARD_LINKS[code]
    }))`, Object.create(null), {timeout:1000});
  if (data.length !== 51 || data.some(b => !b.source?.url || !b.note)) throw Error("Incomplete board catalog");
  return JSON.parse(JSON.stringify(data)).sort((a,b) => a.name.localeCompare(b.name));
}
if (require.main === module) fs.writeFileSync(path.join(root,"data/boards.json"), JSON.stringify(buildCatalog(),null,2)+"\n");
module.exports = {buildCatalog};
