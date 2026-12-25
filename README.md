# PE Stamp Generator

A lightweight, client-side web application that generates print-ready **JPEG**, transparent **PNG**, and **SVG** Professional Engineer (PE) seals formatted to match U.S. state licensing board specifications across all 50 states and the District of Columbia.

- **Live App:** https://stamper.cloud.run
- **Privacy:** 100% browser-local rendering — no names, license numbers, or generated stamp images are uploaded, logged, or stored on any server.

## Features

- **51 Jurisdictions (All 50 U.S. States + D.C.):** Automatically applies each state licensing board's recommended seal geometry, outer border (twisted rope, hatched rope, milled/serrated rim, gear-tooth, double circle, diamond chain, split arch, square, or rectangular certification block), inner ring, wording, and default diameter.
- **Contextual Board Fields:** Only shows fields used by the selected state's seal (e.g., Engineering Discipline, Expiration Date fill-in line for Nevada, Date of Registration for Oregon, or City for Wisconsin).
- **High-Resolution Export:** Exports white-background JPEG (`.jpg`), transparent PNG (`.png`), and physical-size SVG (`.svg`) at `300`, `600`, or `1200 DPI`, plus clipboard copy.
- **Mobile-Friendly Sticky Preview:** Compact pinned preview bar on narrow viewports with live updates as you edit.
- **Board Rule Citations & Links:** Displays each jurisdiction's governing rule citation, official board reference link, and verification date.

## Project Structure

```text
.
├── package.json        # Zero-dependency Node.js (>=22) entrypoint
├── server.js           # Static HTTP server listening on $PORT (default 8080) with /healthz
├── public/
│   └── index.html      # Self-contained UI, CSS, 51-state STATE_SPECS, and Canvas/SVG renderers
├── .gitignore
└── .gcloudignore
```

## Local Development

Requires Node.js 22+ (no `npm install` needed—zero runtime dependencies):

```bash
npm start
# Opens on http://localhost:8080
```

## How to Update a State Seal (For Contributors & Bots)

All state metadata and rendering logic live in `public/index.html`:

1. **`STATE_SPECS` object:** Controls each state's `rule`, `dia` (default diameter in inches), `layout`, `outerBorder`, `innerRing`, `innerRatio`, `sideMark`, text slots (`outerTop`, `outerBottom`, `innerTop`, `innerBottom`, `centerLines`), optional fields (`usesDiscipline`, `usesExp`, `usesCity`), and `note`.
2. **`BOARD_LINKS` object:** Maps state codes to their official board seal page or administrative code URL.
3. **Custom State Renderers:** Distinctive board layouts have dedicated Canvas drawing functions (`drawTexasSeal`, `drawNevadaSeal`, `drawOregonSeal`, `drawFloridaSeal`, `drawPennsylvaniaSeal`, `drawAlaskaSeal`, `drawArkansasSeal`, `drawArizonaSeal`, `drawVirginiaSeal`, `drawWashingtonSeal`, `drawLouisianaSeal`, `drawNewMexicoSeal`, `drawNebraskaSeal`, `drawNewJerseySeal`, `drawRhodeIslandSeal`, `drawMinnesotaSeal`), while standard circular states use `drawStandardBoardSeal`.

After editing `public/index.html`, verify JavaScript syntax before opening a pull request:

```bash
node -e '
const fs = require("fs");
const html = fs.readFileSync("public/index.html", "utf8");
const m = html.match(/<script>([\s\S]*?)<\/script>/);
new Function(m[1]);
console.log("JS syntax valid!");
'
```

## Compliance Notice

This is an independent engineering utility not affiliated with NCEES or any state licensing board. Professional Engineer seals are regulated by state licensing boards and may only be used by the named, actively licensed engineer for work prepared under their responsible charge. Always confirm current artwork, size, and electronic signature rules with your state licensing board before sealing official documents.
