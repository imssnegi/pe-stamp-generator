"use strict";
const fs = require("node:fs");
const path = require("node:path");
const jurisdictions = require("./data/enotary-jurisdictions.json");
const REVIEWED = "2026-12-27";
// Hard-disabled in this preview release. Do not derive authorization from a
// client flag, payment, environment setting, or a self-attested checklist.
const capabilities = Object.freeze({issuanceEnabled:false, downloadsEnabled:false, purchasesEnabled:false, collectionEnabled:false});
const plans = Object.freeze([
  {id:"guidance", name:"Guidance", unitPriceCents:0, seatsPerUnit:1, description:"Public state guidance and readiness checklist."},
  {id:"individual", name:"Verified seal", unitPriceCents:900, seatsPerUnit:1, description:"Proposed one-time fee for one eligible, verified notary's seal issuance."},
  {id:"team", name:"Team pack", unitPriceCents:3900, seatsPerUnit:5, description:"Proposed pack for five distinct eligible notaries, each verified independently."}
]);
const phases = Object.freeze({
  priority_review:"Priority legal review",
  certificate_gate:"Commission evidence required",
  vendor_pending:"Vendor approval pending",
  provider_review:"Additional provider review"
});
function quote(planId, units) {
  const plan = plans.find(entry=>entry.id===planId);
  if (!plan || !Number.isInteger(units) || units<1 || units>20 || (planId==="guidance" && units!==1)) throw new Error("Invalid quote");
  return {planId, units, notaries:units*plan.seatsPerUnit, totalCents:units*plan.unitPriceCents, currency:"USD", illustrative:true, purchasesEnabled:false};
}
const page=path.join(__dirname,"public","enotary.html");
function sendJson(res,status,body,headers={}) {
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers});
  res.end(JSON.stringify(body));
}
function serveEnotary(req,res,urlPath,rawUrl) {
  if (urlPath==="/enotary" || urlPath==="/enotary/" || urlPath==="/enotary.html") {
    if (!["GET","HEAD"].includes(req.method)) {res.writeHead(405,{Allow:"GET, HEAD"});res.end();return true;}
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'","Referrer-Policy":"no-referrer"});
    res.end(req.method==="HEAD"?undefined:fs.readFileSync(page));
    return true;
  }
  if (urlPath.startsWith("/enotary/")) {
    res.writeHead(404,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    res.end("Not available in preview");
    return true;
  }
  if (urlPath!=="/api/enotary" && !urlPath.startsWith("/api/enotary/")) return false;
  if (req.method!=="GET") {
    // No identity intake, payment session, vendor issuance or other mutation.
    sendJson(res,405,{error:"eNotary preview is read-only",...capabilities},{Allow:"GET"});
    return true;
  }
  if (urlPath==="/api/enotary/catalog") {
    sendJson(res,200,{reviewed:REVIEWED,capabilities,phases,jurisdictions,plans,currency:"USD",pricingStatus:"Illustrative; not a purchasable offer"});
  } else if (urlPath==="/api/enotary/quote") {
    try {
      const params=new URL(rawUrl,"http://localhost").searchParams;
      if ([...params.keys()].some(k=>!["plan","units"].includes(k)) || params.getAll("plan").length!==1 || params.getAll("units").length!==1 || !/^\d{1,2}$/.test(params.get("units")||"")) throw new Error("Invalid quote");
      sendJson(res,200,quote(params.get("plan"),Number(params.get("units"))));
    } catch {sendJson(res,400,{error:"Invalid plan or quantity"});}
  } else {
    sendJson(res,404,{error:"Not available in preview",...capabilities});
  }
  return true;
}
module.exports={serveEnotary,quote,capabilities,plans,jurisdictions};
