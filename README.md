# PE Stamp Generator

[Stamper](https://stamper.cloud.run) creates professional engineer seal artwork in a browser. It includes templates for the 50 states and Washington, D.C. Rendering and downloads stay on the device. The server records anonymous global and selected-board download counts through Firestore on Cloud Run. The map uses self-hosted Leaflet, Census boundaries from us-atlas, and OpenStreetMap tiles; pins are generated inside the selected jurisdiction, not from visitor locations.

## Before using an export

1. Select the licensing board. The form keeps your name and display preferences when you change boards and clears the previous license details and emblem.
2. Enter the name, number and other information shown on the license. Incomplete previews carry a sample watermark. Check the summary and the drawing against the linked reference.
3. Connecticut, Louisiana, Maryland, New York, Tennessee and Washington include built-in monochrome state emblems from their board examples, with an optional PNG override and reset control. Always inspect fine detail, placement and legibility against the linked board reference.
4. Check the outside dimension after placing the file in its final drawing or PDF. Print at actual size and measure again. A preset can be a customary size or one option within a range.
5. Follow the board's requirements for responsible charge, signing, dating, expiration, certification statements and digital authentication. Only the named licensee may use their seal. The tool cannot verify licenses, sign documents or certify compliance.

## Output formats

| Format | Details |
| --- | --- |
| Transparent PNG | Default download. Includes print density. Clipboard and drawing applications may change that metadata. |
| JPEG | White background with JFIF print density. |
| SVG | Physical dimensions in inches, vector geometry and live text. Uses the crisp finish. Font substitution can change text spacing on other systems. |
| PDF | One actual-size page with the rendered white-background JPEG at the chosen resolution. |

Raster options are 300, 600 and 1200 DPI. The renderer rounds fractional pixel counts up. SVG and PDF sizes use the inch values directly. The optional signature line extends the page below the seal. The ruler appears only in the preview. Oregon measures the 2-inch span across the split-arch seal, supports the optional Exhibit 1B `STRUCTURAL` top crest, and places the `EXPIRES:` or `RENEWS:` line below the lower-left edge. Washington supports both PE (`REGISTERED`) and Structural Engineer (`STRUCTURAL ENGINEER`) titles. Minnesota uses a separate rectangular certification block.

## Development

Use Node.js 22 or newer. Run `npm install`, then `npm start` and open [localhost:8080](http://localhost:8080). The server uses the PORT environment variable and provides a health check at `/healthz`. Runtime packages are Leaflet, us-atlas, and topojson-client. For existing Cloud Run no-build/run-upload deployments, run `npm install --omit=dev --no-package-lock` in the upload directory first so the runtime packages are included; do not commit node_modules.

Run `npm test` after a full install including the development-only Canvas implementation. The tests run the page script with a small DOM stub, render every jurisdiction using Canvas 2D and check dimensions, export content, state transitions and conditional fields. To inspect generated files, set SEAL_TEST_DIR to an existing scratch directory before running the tests. Tests do not establish board approval.

The state specifications, sources, form logic and drawing routines live in [public/index.html](public/index.html). When revising a layout, check the outside stroke extent in RIM, inner circle measurements, size presets, license fields, reference links and scope of the review. Keep the source review date specific to each jurisdiction. The SVG drawing adapter, print density encoders and single-page PDF writer live in [public/seal-export.js](public/seal-export.js).

Before releasing, compare the preview and downloads in a browser, confirm the physical scale in the target drawing software and check a print at 100% against the latest board example. Check the full name, punctuation, leading zeros, discipline and all dates.

## AI discovery and MCP

Stamper provides a **read-only** remote Streamable HTTP endpoint at
`https://stamper.cloud.run/mcp` with two tools:
`list_pe_seal_jurisdictions` and `get_pe_seal_guidance` (a US board code).
They return unsigned template guidance, size presets, recorded board source
references and state-specific designer links; they do not request names,
license numbers, projects or artwork, verify licenses, or increment counters.
The official MCP SDK supports current and legacy stateless clients.

Browse [state guides](https://stamper.cloud.run/pe-seals), the
[MCP integration page](https://stamper.cloud.run/mcp-info), sitemap.xml,
and llms.txt. Search indexing and automatic assistant selection are not
guaranteed. If a board specification changes, run `npm run build:catalog`
before committing. The tests verify the generated catalog against the source.

`server.json` describes the remote server for the official MCP Registry.
The draft ChatGPT plugin package is in `plugin/`, with a downloadable ZIP in
`public/stamper-plugin-draft.zip`. Follow the submission checklist in
`plugin/README.md`. CivilXR is the intended publisher; identity, actual
retention settings, review recording, domain verification and review approval
must be confirmed before public ChatGPT plugin publication.

### eNotary (read-only preview)

Open `/enotary` for state-specific preliminary research, an educational self-check, and proposed pricing estimates. The 13 initial jurisdictions are **not approved for issuance**. Missouri manufacturer registration is pending, and the other states require further launch review. The preview intentionally renders only an unmistakable non-seal specimen, does not request names, commission IDs, identity documents, or payment details, and has no purchase or download flow. No existing seal counters or MCP tools are changed.

The read-only catalog at `GET /api/enotary/catalog` includes source links, review date, jurisdiction workflow status, and illustrative pricing. `GET /api/enotary/quote?plan=individual&units=1` computes server-side illustrative totals in integer cents. All mutations and unimplemented eNotary resources fail closed. There is no billing integration, entitlement, account, upload, payment session, or actual issuance. Pricing is provisional, not a purchasable offer.

Before enabling any issuance: review current statutory and board examples, obtain any required vendor/provider approval, confirm identity/commission eligibility, implement state-specific evidence storage and reporting where required, secure access and audit logs, and separate seal imagery from compliant tamper-evident electronic notarization. Update the privacy notice before collecting any personal data. Do not enable checkout until a legally compliant issuance path and user-approved pricing and payment integration exist.
