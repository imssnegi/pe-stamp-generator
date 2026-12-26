"use strict";
const catalog = require("./data/boards.json");
const BASE = "https://stamper.cloud.run";
const SUPPORT = "ssn@dotmail.com";
const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const guidePath = board => "/pe-seals/" + slug(board.name);
const designerPath = board => "/?state=" + board.code + "#previewCard";
const byCode = new Map(catalog.map(b => [b.code, b]));
const bySlug = new Map(catalog.map(b => [slug(b.name), b]));
const formatSize = b => b.rectangular ? "3 × 1.68 inch certification block" : b.templateSizesIn.map(n => n + " in").join(", ");
const LIMITATION = "Template guidance only, based on Stamper’s recorded source review. Verify current licensing-board rules, layout, and physical size before use. Exports are unsigned seal artwork, not license verification, a signature, digital authentication, or board approval. Only use your own seal for work under your responsible charge.";
function publicBoard(board) {
  return {
    stateCode: board.code, jurisdiction: board.name,
    ruleReference: board.rule, templateGuidance: board.note,
    availableTemplateSizes: formatSize(board),
    source: {title:board.source.label,url:board.source.url,reviewed:board.source.reviewed,scope:board.source.scope,
      ...(board.source.art ? {exampleUrl:board.source.art} : {})},
    guideUrl: BASE + guidePath(board), designerUrl: BASE + designerPath(board),
    limitations: LIMITATION
  };
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
}
const e = escapeHTML;
function htmlPage({title,description,canonical,body}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)}</title><meta name="description" content="${e(description)}"><link rel="canonical" href="${e(BASE+canonical)}"><meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(description)}"><meta property="og:url" content="${e(BASE+canonical)}"><style>
  *{box-sizing:border-box}body{font:16px/1.6 system-ui,sans-serif;background:#f1f5f9;color:#0f172a;margin:0}main{max-width:760px;margin:auto;padding:24px 16px}nav{display:flex;flex-wrap:wrap;gap:8px 20px;font-size:14px;margin-bottom:20px}a{color:#0f4c81;text-underline-offset:3px}h1{font-size:clamp(1.55rem,5vw,2.1rem);line-height:1.2;margin:0 0 12px}h2{font-size:1.2rem;margin-top:24px}section{background:white;border:1px solid #dbe3ec;border-radius:14px;padding:20px;margin:12px 0}.notice{background:#fffbeb;border:1px solid #fde68a;color:#78350f;padding:12px;border-radius:9px}.button{display:inline-block;background:#0f4c81;color:white;font-weight:650;text-decoration:none;padding:12px 16px;border-radius:9px;min-height:44px}.states{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px 18px;padding-left:20px}.states a{display:inline-block;padding:8px 0}small{color:#475569}footer{border-top:1px solid #dbe3ec;margin-top:28px;padding-top:16px;font-size:14px}code{overflow-wrap:anywhere}</style></head><body><main><nav><a href="/">Stamper generator</a><a href="/pe-seals">State seal guides</a><a href="/privacy">Privacy</a><a href="/support">Support</a></nav>${body}<footer>Stamper by CivilXR · Independent PE seal artwork tool · <a href="/terms">Use terms</a> · <a href="/privacy">Privacy</a></footer></main></body></html>`;
}
function listPage() {
  return htmlPage({title:"Professional Engineer seal templates by state | Stamper",description:"Browse PE seal template guidance, sizes and licensing-board references for all 50 states and DC.",canonical:"/pe-seals",body:`<section><h1>Professional Engineer seal guides by state</h1><p>Select your licensing jurisdiction to review the template, source link and available sizes before creating your own unsigned seal artwork.</p><p class="notice">${e(LIMITATION)}</p><ul class="states">${catalog.map(b=>`<li><a href="${guidePath(b)}">${e(b.name)} (${b.code})</a></li>`).join("")}</ul></section><section><h2>For AI assistant integrations</h2><p>Stamper exposes a read-only <a href="/mcp-info">MCP server</a> for state-specific template guidance.</p></section>`});
}
function boardPage(board) {
  const b=publicBoard(board);
  return htmlPage({title:`${b.jurisdiction} PE seal template and board reference | Stamper`,description:`${b.jurisdiction} professional engineer seal template guidance, available sizes, board reference and browser-local designer.`,canonical:guidePath(board),body:`<section><h1>${e(b.jurisdiction)} Professional Engineer seal</h1><p>Review the ${e(b.jurisdiction)} template before creating unsigned PE seal artwork.</p><a class="button" href="${e(designerPath(board))}">Open ${e(b.jurisdiction)} seal designer</a><h2>Template guidance</h2><p>${e(b.templateGuidance)}</p><h2>Available template sizes</h2><p>${e(b.availableTemplateSizes)}. These are generator presets, not a list of every legally permitted size.</p><h2>Licensing-board reference</h2><p>${e(b.ruleReference)} · <a href="${e(b.source.url)}" rel="noopener">${e(b.source.title)}</a>${b.source.exampleUrl ? ` · <a href="${e(b.source.exampleUrl)}" rel="noopener">Board example / reference illustration</a>` : ""}</p><small>Recorded source review: ${e(b.source.reviewed)} · ${e(b.source.scope)}. Follow the linked current source; this reference is not a fresh legal review.</small><h2>Export formats</h2><p>Transparent PNG, white-background JPEG, actual-size PDF and scalable SVG. Enter license information only in the designer, where artwork is generated in your browser.</p><p class="notice">${e(LIMITATION)}</p></section>`});
}
function privacyPage() {
  return htmlPage({title:"Privacy | Stamper by CivilXR",description:"How Stamper handles seal data, anonymous counters, and MCP requests.",canonical:"/privacy",body:`<section><h1>Privacy notice</h1><h2>Artwork and licensing details</h2><p>The browser generates seal artwork locally. The website does not send entered names, license numbers, or uploaded artwork to Stamper’s server, and does not use cookies or local storage for those details. Do not send these details to the MCP tool; it accepts a licensing jurisdiction code only.</p><h2>Aggregate downloads and maps</h2><p>When an export is downloaded, the browser sends anonymous counter requests to the server, including the selected licensing-board code. Aggregate totals persist in Google Cloud Firestore for displaying usage counts. Pins are illustrative; they are not visitor locations. The map loads tiles from OpenStreetMap; their servers receive normal map tile request information, such as IP address. See <a href="https://osmfoundation.org/wiki/Privacy_Policy">OpenStreetMap’s privacy information</a>.</p><h2>AI integrations and hosting</h2><p>The read-only MCP endpoint receives tool names and jurisdiction codes, and returns public catalog information. It does not update the download count or store individual assistant conversations. Your AI provider processes its own conversations according to its privacy policy. Google Cloud hosting may retain ordinary service request logs (such as timestamp, request path, IP address and response status) for security and operations, subject to the configured hosting retention policy. Aggregate totals are retained while the counter service is maintained; they do not identify individual users.</p><h2>Contact and data requests</h2><p>Email <a href="mailto:${SUPPORT}">${SUPPORT}</a> for privacy questions or deletion requests. If you contact support, we receive the information you choose to send. Please do not include license numbers, private artwork, or confidential project details.</p></section>`});
}
function supportPage() {
  return htmlPage({title:"Support | Stamper by CivilXR",description:"Contact Stamper support about template, print sizing, accessibility and MCP issues.",canonical:"/support",body:`<section><h1>Stamper support</h1><p>Contact <a href="mailto:${SUPPORT}">${SUPPORT}</a> about template errors, accessibility, export sizing or MCP integration. Include the jurisdiction, public reference link, and a description of the problem. Do not include private license numbers or project files.</p><p>Stamper cannot issue, verify, sign, or authenticate a professional license. For legal or board-specific decisions, contact your licensing board directly.</p></section>`});
}
function termsPage() {
  return htmlPage({title:"Use terms | Stamper by CivilXR",description:"Responsible use conditions and limitations for Stamper seal artwork.",canonical:"/terms",body:`<section><h1>Responsible use terms</h1><p>${e(LIMITATION)}</p><p>Never create or use artwork to misrepresent credentials, impersonate another licensee, or falsify a signed document. Use the official board examples and rules to check the result. Text, dimensions and sources can become outdated; the end user is responsible for verifying current requirements and print dimensions.</p><p>The MCP service supplies public template information and links only. It does not create or authenticate license credentials, perform regulated engineering services, or provide a signing service.</p><p>Questions: <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p></section>`});
}
function mcpInfoPage() {
  return htmlPage({title:"Stamper MCP integration | CivilXR",description:"Connect an MCP-compatible assistant to Stamper’s read-only PE seal template catalog.",canonical:"/mcp-info",body:`<section><h1>Stamper MCP integration</h1><p>Remote streamable HTTP endpoint: <code>${BASE}/mcp</code>.</p><p>No account or API key is required. The tools provide publicly available template guidance and links; no name or license number is accepted.</p><ul><li><code>list_pe_seal_jurisdictions</code> — list 50 states and DC.</li><li><code>get_pe_seal_guidance</code> — retrieve guidance, available template sizes, reference and designer link for a selected board code.</li></ul><p>Connect this endpoint in a compatible MCP client. A directory listing or endpoint does not guarantee automatic assistant selection.</p><p class="notice">${e(LIMITATION)}</p></section>`});
}
function sitemap() {
  const urls=["/","/pe-seals","/mcp-info","/privacy","/support","/terms",...catalog.map(guidePath)];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(p=>'<url><loc>'+e(BASE+p)+'</loc></url>').join("")+'</urlset>';
}
function textIndex() {
  return "# Stamper by CivilXR\n\n> Browser-local, unsigned Professional Engineer seal artwork. Public board-specific template guidance, not board approval or license verification.\n\n## Resources\n- [Designer]("+BASE+"/)\n- [MCP integration]("+BASE+"/mcp-info)\n- [Privacy]("+BASE+"/privacy)\n\n## State guides\n"+catalog.map(b=>"- ["+b.name+"]("+BASE+guidePath(b)+")").join("\n")+"\n";
}
function serveDiscovery(req,res,urlPath) {
  let body,type="text/html; charset=utf-8",status=200;
  if (urlPath==="/pe-seals" || urlPath==="/pe-seals/") body=listPage();
  else if (urlPath.startsWith("/pe-seals/")) {
    const raw=urlPath.slice("/pe-seals/".length).replace(/\/$/,"");
    const board=bySlug.get(raw.toLowerCase()) || byCode.get(raw.toUpperCase());
    if (!board) {status=404;body=htmlPage({title:"State guide not found | Stamper",description:"Select a supported US jurisdiction.",canonical:"/pe-seals",body:'<h1>State guide not found</h1><p><a href="/pe-seals">Browse supported jurisdictions.</a></p>'});}
    else if (urlPath!==guidePath(board)) {
      if (req.method!=="GET"&&req.method!=="HEAD"){res.writeHead(405,{Allow:"GET, HEAD"});res.end();return true;}
      res.writeHead(301,{Location:guidePath(board)});res.end();return true;
    } else body=boardPage(board);
  } else if (urlPath==="/privacy") body=privacyPage();
  else if (urlPath==="/support") body=supportPage();
  else if (urlPath==="/terms") body=termsPage();
  else if (urlPath==="/mcp-info") body=mcpInfoPage();
  else if (urlPath==="/sitemap.xml"){type="application/xml; charset=utf-8";body=sitemap();}
  else if (urlPath==="/robots.txt"){type="text/plain; charset=utf-8";body="User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /mcp$\nSitemap: "+BASE+"/sitemap.xml\n";}
  else if (urlPath==="/llms.txt"){type="text/plain; charset=utf-8";body=textIndex();}
  else return false;
  if (req.method!=="GET"&&req.method!=="HEAD"){res.writeHead(405,{Allow:"GET, HEAD"});res.end();return true;}
  res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"});
  res.end(req.method==="HEAD"?undefined:body);
  return true;
}
module.exports={catalog,byCode,publicBoard,guidePath,designerPath,serveDiscovery,LIMITATION};
