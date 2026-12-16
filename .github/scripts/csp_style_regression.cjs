"use strict";
// All requests are handled in-memory from local files or aborted. No external network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");
const ROOT = fs.realpathSync(process.argv[2] || ".");
const ORIGIN = "https://csp-style-fixture.invalid";
const TYPES = {".html":"text/html; charset=utf-8",".css":"text/css",".js":"application/javascript",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".svg":"image/svg+xml",".ico":"image/x-icon",".woff":"font/woff",".woff2":"font/woff2",".json":"application/json"};
async function inspect(browser, viewport, pagePath, candidateHtml, header, collect) {
  const context=await browser.newContext({viewport,reducedMotion:"reduce",serviceWorkers:"block"});
  await context.addInitScript(()=>{
    window.__styleCspReports=[];
    document.addEventListener("securitypolicyviolation",e=>{
      window.__styleCspReports.push({directive:e.effectiveDirective,disposition:e.disposition});
    });
  });
  await context.route("**/*",route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==ORIGIN||!["GET","HEAD"].includes(request.method()))return route.abort();
    if(url.pathname===pagePath) return route.fulfill({status:200,contentType:TYPES[".html"],headers:header?{"Content-Security-Policy-Report-Only":header}:{},body:candidateHtml});
    try {
      let relative=decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if(relative.split("/").some(s=>s.startsWith(".")))return route.abort();
      const file=fs.realpathSync(path.resolve(ROOT,relative));
      if(!file.startsWith(ROOT+path.sep)||!fs.statSync(file).isFile()||!TYPES[path.extname(file)])return route.abort();
      return route.fulfill({status:200,contentType:TYPES[path.extname(file)],body:fs.readFileSync(file)});
    } catch {return route.abort();}
  });
  try {
    const page=await context.newPage(), errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    const response=await page.goto(ORIGIN+pagePath,{waitUntil:"load"});
    assert.equal(response.status(),200);
    if(header)assert.equal(response.headers()["content-security-policy-report-only"],header);
    assert.equal(response.headers()["content-security-policy"],undefined);
    await page.evaluate(async()=>{await document.fonts.ready;});
    const result=await collect(page);
    await page.waitForTimeout(150);
    assert.deepEqual(errors,[]);
    if(header) assert.deepEqual(await page.evaluate(()=>window.__styleCspReports),[],"Unexpected CSP browser reports");
    return result;
  } finally {await context.close();}
}
async function main() {
  const browser=await chromium.launch({headless:true});
  try {
    for(const viewport of [{width:1440,height:900},{width:390,height:844},{width:900,height:900},{width:901,height:900}]){
      const old=await inspect(browser,viewport,PAGE,baseline,null,collect);
      const next=await inspect(browser,viewport,PAGE,html,policy,collect);
      assert.deepEqual(next,old,"CSP style refactor changed computed layout at "+viewport.width+"px");
      console.log("PASS",viewport.width+"px",JSON.stringify(next));
    }
  }finally{await browser.close();}
}
const PAGE="/services/web-design-ecommerce-digital-presence/";
const html=fs.readFileSync(path.join(ROOT,PAGE,"index.html"),"utf8");
const target=html.match(/<table\b[^>]*class=["'][^"']*\bstarting-prices-table\b[^"']*["'][^>]*>[\s\S]*?<\/table>/i);
assert.ok(target,"Expected kramdown table class on generated table");
assert.doesNotMatch(target[0],/\sstyle\s*=/i);
const oldTable=target[0].replace(/\sclass=["'][^"']*\bstarting-prices-table\b[^"']*["']/i,"")
  .replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi,row=>{
    let n=0;
    return row.replace(/<(th|td)(\b[^>]*?)>/gi,(tag,type,attrs)=>++n===2?"<"+type+attrs+' style="text-align: right">':tag);
  });
const baseline=html.replace(target[0],oldTable);
const policy="default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self'; style-src-attr 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; media-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'self'; form-action 'none';";
async function collect(page) {
  const result=await page.evaluate(()=>{
    const table=[...document.querySelectorAll("table")].find(t=>t.querySelector("th:nth-child(2)")?.textContent.trim()==="Starting price");
    if(!table)throw Error("Pricing table not found");
    const rows=[...table.rows].map(row=>[...row.cells].map(cell=>{
      const s=getComputedStyle(cell),r=cell.getBoundingClientRect();
      return {text:cell.textContent.trim(),tag:cell.tagName,align:s.textAlign,width:r.width,height:r.height,x:r.x,y:r.y,padding:s.padding,font:s.font,color:s.color};
    }));
    return {rows,overflow:table.scrollWidth,clientWidth:table.clientWidth,links:[...document.querySelectorAll("a")].map(a=>a.getAttribute("href"))};
  });
  assert.equal(result.rows.length,6);
  assert.deepEqual(result.rows[0].map(c=>c.text),["Service","Starting price","Best fit"]);
  assert.deepEqual(result.rows.slice(1).map(r=>r[1].text),["$895","$1,495","$1,795","$2,995","$5,500+"]);
  for(const row of result.rows) {
    assert.equal(row.length,3);
    assert.deepEqual(row.map(c=>c.align),["left","right","left"]);
  }
  assert.equal(result.rows[0].every(c=>c.tag==="TH"),true);
  return result;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
