const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {createAppServer,createMemoryStore} = require("../server");
const {catalog,guidePath} = require("../discovery");
const {buildCatalog} = require("../scripts/build-board-catalog");

async function withServer(fn) {
  const server=createAppServer({store:createMemoryStore(8,{TX:2})});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try { await fn("http://127.0.0.1:"+server.address().port); }
  finally { await new Promise(resolve=>server.close(resolve)); }
}
async function rpc(base,method,params={},id=1,extras={}) {
  const response=await fetch(base+"/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream","MCP-Protocol-Version":"2025-11-25",...extras},
    body:JSON.stringify({jsonrpc:"2.0",...(id===null?{}:{id}),method,params})});
  const text=await response.text();
  const value=response.headers.get("content-type")?.includes("text/event-stream")?JSON.parse(text.match(/^data: (.*)$/m)[1]):text?JSON.parse(text):null;
  return {status:response.status,value};
}
test("catalog matches the browser source for all 51 boards",()=>{
  assert.deepEqual(catalog,buildCatalog());
  assert.equal(catalog.length,51);
  assert.equal(new Set(catalog.map(b=>b.code)).size,51);
});
test("MCP initialization, stateless discovery and read-only guidance use valid schemas",async()=>{
  await withServer(async base=>{
    const init=await rpc(base,"initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"test",version:"1"}});
    assert.equal(init.status,200);assert.equal(init.value.result.serverInfo.name,"io.github.imssnegi/stamper");
    assert.equal((await rpc(base,"notifications/initialized",{},null)).status,202);
    const {value}=await rpc(base,"tools/list");
    assert.deepEqual(value.result.tools.map(t=>t.name),["list_pe_seal_jurisdictions","get_pe_seal_guidance"]);
    for(const tool of value.result.tools) {
      assert.equal(tool.annotations.readOnlyHint,true);
      assert.equal(tool.annotations.destructiveHint,false);
      assert.equal(tool.inputSchema.additionalProperties,false);
    }
    const list=await rpc(base,"tools/call",{name:"list_pe_seal_jurisdictions",arguments:{}});
    assert.equal(list.value.result.structuredContent.jurisdictions.length,51);
    for(const code of ["TX","FL","DC","OR","MN"]){
      const got=await rpc(base,"tools/call",{name:"get_pe_seal_guidance",arguments:{stateCode:code}});
      const b=got.value.result.structuredContent;
      assert.equal(b.stateCode,code);assert.match(b.designerUrl,new RegExp("state="+code+"#previewCard"));
      assert.match(b.source.url,/^https:\/\//);assert.match(b.limitations,/unsigned seal artwork/);
      assert.ok(b.availableTemplateSizes);
    }
    for(const args of [{stateCode:"XX"},{stateCode:"TX",licenseNumber:"test"},{}, {stateCode:"tx"}]) {
      const invalid=await rpc(base,"tools/call",{name:"get_pe_seal_guidance",arguments:args});
      assert.equal(invalid.value.result.isError,true);
      assert.ok(!invalid.value.result.structuredContent);
    }
    const bogus=await rpc(base,"tools/call",{name:"sign_seal",arguments:{}});
    assert.ok(bogus.value.error||bogus.value.result.isError);
    const rejected=await rpc(base,"tools/list",{},1,{Origin:"https://untrusted.example"});
    assert.equal(rejected.status,403);
    assert.deepEqual(await (await fetch(base+"/api/downloads")).json(),{count:8});
    assert.deepEqual(await (await fetch(base+"/api/state-downloads")).json(),{counts:{TX:2}});
  });
});
test("all canonical state pages are server-rendered, indexable, linked, and have accurate deep links",async()=>{
  await withServer(async base=>{
    const directory=await (await fetch(base+"/pe-seals")).text();
    const sitemap=await (await fetch(base+"/sitemap.xml")).text();
    for(const board of catalog){
      const href=guidePath(board);
      assert.ok(directory.includes('href="'+href+'"'));
      assert.ok(sitemap.includes("https://stamper.cloud.run"+href));
      const result=await fetch(base+href);
      assert.equal(result.status,200);
      const html=await result.text();
      assert.ok(html.includes('rel="canonical" href="https://stamper.cloud.run'+href+'"'));
      assert.ok(html.includes('state='+board.code+'#previewCard'));
      assert.match(html,/unsigned seal artwork/);
    }
    assert.equal((await fetch(base+"/pe-seals/not-a-state")).status,404);
    const alias=await fetch(base+"/pe-seals/tx",{redirect:"manual"});
    assert.equal(alias.status,301);assert.equal(alias.headers.get("location"),"/pe-seals/texas");
    assert.match(await (await fetch(base+"/robots.txt")).text(),/Sitemap: https:\/\/stamper.cloud.run\/sitemap.xml/);
    for(const p of ["/llms.txt","/privacy","/terms","/support","/mcp-info"]) assert.equal((await fetch(base+p)).status,200);
    assert.match(await (await fetch(base+"/privacy")).text(),/ssn@dotmail.com/);
    const home=await (await fetch(base+"/?state=TX")).text();
    assert.match(home,/new URLSearchParams\(window.location.search\).get\("state"\)/);
  });
});

test("official current MCP SDK client discovers and calls the public tools",async()=>{
  const {Client,StreamableHTTPClientTransport}=require("@modelcontextprotocol/client");
  await withServer(async base=>{
    const client=new Client({name:"stamper-integration-test",version:"1.0.0"});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+"/mcp")));
    try {
      assert.equal((await client.listTools()).tools.length,2);
      const result=await client.callTool({name:"get_pe_seal_guidance",arguments:{stateCode:"NV"}});
      assert.equal(result.structuredContent.stateCode,"NV");
      assert.match(result.structuredContent.designerUrl,/state=NV/);
    } finally { await client.close(); }
  });
});
