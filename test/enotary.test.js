const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {createAppServer,createMemoryStore,LICENSE_TYPES}=require("../server");
const {quote,jurisdictions,capabilities}=require("../enotary");
async function withServer(fn) {
  const server=createAppServer({store:createMemoryStore(11,{TX:4})});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await fn("http://127.0.0.1:"+server.address().port);}
  finally{await new Promise(resolve=>server.close(resolve));}
}
test("all priority jurisdiction records are sourced and fail closed",()=>{
  assert.deepEqual(jurisdictions.map(j=>j.code).sort(),["AZ","CA","FL","GA","IL","MO","NC","NV","NY","OH","OR","TX","WA"]);
  assert.deepEqual(capabilities,{issuanceEnabled:false,downloadsEnabled:false,purchasesEnabled:false,collectionEnabled:false});
  for(const j of jurisdictions) {
    assert.ok(j.requirements.length>=2);
    assert.ok(j.sources.length>=2);
    assert.ok(j.sources.every(s=>s.url.startsWith("https://")));
    assert.ok(j.vendor&&j.design);
  }
  assert.match(jurisdictions.find(j=>j.code==="MO").vendor,/not been confirmed/);
  assert.match(jurisdictions.find(j=>j.code==="AZ").vendor,/four years/);
  assert.match(jurisdictions.find(j=>j.code==="OR").vendor,/Certificate of Authorization/);
  assert.ok(!LICENSE_TYPES.includes("notary"));
});
test("read-only quotes use integer cents, reject invalid inputs and cannot be purchased",()=>{
  assert.deepEqual(quote("individual",2),{planId:"individual",units:2,notaries:2,totalCents:1800,currency:"USD",illustrative:true,purchasesEnabled:false});
  assert.equal(quote("team",2).notaries,10);
  assert.equal(quote("team",2).totalCents,7800);
  for(const [plan,units] of [["bad",1],["individual",0],["individual",1.1],["team",21],["guidance",2],["team",NaN]]) assert.throws(()=>quote(plan,units));
});
test("eNotary page and APIs remain non-issuing, non-collecting, no checkout or export",async()=>{
  await withServer(async base=>{
    const page=await fetch(base+"/enotary");
    assert.equal(page.status,200);
    assert.match(page.headers.get("content-security-policy"),/form-action 'none'/);
    const html=await page.text();
    assert.match(html,/SPECIMEN — NOT VALID/);
    assert.match(html,/disabled>Purchases disabled/);
    assert.doesNotMatch(html,/<a[^>]+download\b|<form|<input[^>]+type="(?:file|email|password)"/i);
    const home=await (await fetch(base)).text();
    assert.equal((home.match(/href="\/enotary"/g)||[]).length,1);
    assert.match(home,/<\/footer>\s*<a class="card" href="\/enotary"[^>]*>[\s\S]*?<\/a>\s*<\/div>/);
    assert.equal((await fetch(base+"/enotary/download")).status,404);
    const catalog=await fetch(base+"/api/enotary/catalog");
    assert.equal(catalog.headers.get("cache-control"),"no-store");
    assert.deepEqual((await catalog.json()).capabilities,capabilities);
    const estimate=await fetch(base+"/api/enotary/quote?plan=individual&units=3");
    assert.equal((await estimate.json()).totalCents,2700);
    for(const url of ["/api/enotary/quote?plan=individual&units=1&name=abc","/api/enotary/quote?plan=individual&units=1&units=2","/api/enotary/quote?plan=bogus&units=1"]) assert.equal((await fetch(base+url)).status,400);
    for(const action of ["checkout","purchase","issue","download","upload","verify","catalog","quote"]) {
      assert.equal((await fetch(base+"/api/enotary/"+action,{method:"POST",body:"{}"})).status,405);
      if(!["catalog","quote"].includes(action)) assert.equal((await fetch(base+"/api/enotary/"+action)).status,404);
    }
    assert.deepEqual(await (await fetch(base+"/api/downloads")).json(),{count:11});
    assert.deepEqual(await (await fetch(base+"/api/state-downloads")).json(),{counts:{TX:4}});
    assert.equal((await fetch(base+"/api/downloads?type=notary",{method:"POST"})).status,400);
  });
});
test("preview browser script has no payment, identity collection, seal export or storage code",()=>{
  const s=fs.readFileSync(path.join(__dirname,"../public/enotary-preview.js"),"utf8");
  assert.doesNotMatch(s,/localStorage|sessionStorage|createObjectURL|triggerDownload|\.innerHTML|method:\s*["']POST/);
  assert.match(s,/q\.purchasesEnabled!==false/);
});
