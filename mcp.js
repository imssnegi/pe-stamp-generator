"use strict";
const { McpServer, createMcpHandler } = require("@modelcontextprotocol/server");
const { toNodeHandler, originValidation } = require("@modelcontextprotocol/node");
const { z } = require("zod");
const { catalog, byCode, publicBoard, guidePath, designerPath } = require("./discovery");
const NAME = "io.github.imssnegi/stamper";
const VERSION = "1.0.0";
const BASE = "https://stamper.cloud.run";
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const response = data => ({
  content: [{type: "text", text: JSON.stringify(data)}],
  structuredContent: data
});
const jurisdictionOutput = z.object({stateCode:z.string(),name:z.string(),guideUrl:z.string(),designerUrl:z.string()}).strict();
const listOutput = z.object({jurisdictions:z.array(jurisdictionOutput),limitations:z.string()}).strict();
const guidanceOutput = z.object({
  stateCode:z.string(),jurisdiction:z.string(),ruleReference:z.string(),templateGuidance:z.string(),
  availableTemplateSizes:z.string(),source:z.object({title:z.string(),url:z.string(),reviewed:z.string(),scope:z.string(),exampleUrl:z.string().optional()}).strict(),
  guideUrl:z.string(),designerUrl:z.string(),limitations:z.string()
}).strict();

function makeServer() {
  const server = new McpServer({ name: NAME, title: "Stamper PE seal guidance", version: VERSION });
  server.registerTool("list_pe_seal_jurisdictions", {
    title: "List PE seal jurisdictions",
    description: "List the 50 US states and District of Columbia supported by the Stamper seal artwork catalog, with state codes, template-guide URLs and links to open the browser-local designer. Use when a user asks which jurisdictions are supported or needs a state-specific designer link. Does not verify licensing or generate, sign, or authenticate a seal.",
    inputSchema: z.object({}).strict(),
    outputSchema: listOutput,
    annotations
  }, async () => response({
    jurisdictions: catalog.map(b => ({stateCode:b.code,name:b.name,guideUrl:BASE+guidePath(b),designerUrl:BASE+designerPath(b)})),
    limitations: "US jurisdictions only. The linked designer generates unsigned artwork for the licensee; verify board requirements."
  }));
  server.registerTool("get_pe_seal_guidance", {
    title: "Get state-specific PE seal guidance",
    description: "Retrieve Stamper's template guidance for a selected US professional engineer licensing board: the recorded rule reference, available generator size presets, source and review date, and browser-local seal designer link. Useful for questions about PE seal artwork, dimensions, export formats, or the appropriate state template. Request only the two-letter board code, never name, license numbers, artwork or project files. The catalog is not legal advice, real-time board approval, license verification, or digital signing.",
    inputSchema: z.object({stateCode:z.enum(catalog.map(b=>b.code)).describe("Two-letter US licensing jurisdiction code; DC is supported. Ask the user for the jurisdiction if unclear.")}).strict(),
    outputSchema: guidanceOutput,
    annotations
  }, async ({stateCode}) => response(publicBoard(byCode.get(stateCode))));
  return server;
}
// The current SDK supports both 2026-07-28 requests and legacy stateless
// Streamable HTTP used by existing MCP clients. No sessions, auth or mutations.
const httpHandler = toNodeHandler(createMcpHandler(makeServer, {
  legacy:"stateless", responseMode:"json", maxRequestBodySize:16384,
  logger: { debug(){}, info(){}, warn(){}, error(){} }
}), {maxRequestBodySize:16384});
const validOrigin = originValidation(["stamper.cloud.run","localhost","127.0.0.1","chatgpt.com"]);
async function serveMcp(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if (!validOrigin(req,res)) return;
  try { await httpHandler(req,res); }
  catch {
    if (!res.headersSent) res.writeHead(500,{"Content-Type":"application/json"});
    if (!res.writableEnded) res.end(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32603,message:"MCP request failed"}}));
  }
}
module.exports={serveMcp,makeServer,NAME,VERSION};
