"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const controls = ["jurisdiction","plan","units"];
  const money = cents => new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(cents/100);
  const text = (id,value) => { $(id).textContent=value; };
  const node = (tag,content,className) => {const el=document.createElement(tag); if(content!==undefined) el.textContent=content; if(className) el.className=className; return el;};
  let catalog, requestSequence=0;
  function choices(select,entries,value,label) {
    select.replaceChildren(...entries.map(entry => {
      const option=node("option",label(entry));option.value=value(entry);return option;
    }));
  }
  function showState() {
    const j=catalog.jurisdictions.find(s=>s.code===$("jurisdiction").value);
    if(!j) return;
    text("jurisdiction-name",j.name);
    text("phase",catalog.phases[j.phase]);
    text("vendor",j.vendor);
    text("specimen-state",j.name+" · educational preview");
    text("design",j.design);
    $("sources").replaceChildren(...j.sources.map(s=>{
      const a=node("a",s.label);a.href=s.url;a.rel="noopener noreferrer";a.target="_blank";
      const li=node("li");li.append(a);return li;
    }));
    const rows=j.requirements.map((s,i)=>{
      const label=node("label",undefined,"check");
      const input=node("input");input.type="checkbox";input.id="step-"+i;
      label.append(input,node("span",s));
      input.addEventListener("change",()=>{
        const done=$("requirements").querySelectorAll("input:checked").length;
        text("readiness",done+" of "+j.requirements.length+" steps reviewed. This does not authorize issuance.");
      });
      return label;
    });
    $("requirements").replaceChildren(...rows);
    text("readiness","0 of "+j.requirements.length+" steps reviewed. Issuance remains unavailable.");
    $("guidance").hidden=false;
  }
  async function showEstimate() {
    const sequence=++requestSequence;
    const plan=$("plan").value;
    const units=Number($("units").value);
    $("units").disabled=plan==="guidance";
    if(plan==="guidance") $("units").value="1";
    const quantity=plan==="guidance"?1:units;
    if(!Number.isInteger(quantity)||quantity<1||quantity>20) {text("estimate","Choose a quantity from 1 to 20.");return;}
    text("estimate","Calculating illustrative total…");
    try {
      const response=await fetch("/api/enotary/quote?"+new URLSearchParams({plan,units:String(quantity)}),{cache:"no-store",credentials:"omit"});
      if(!response.ok) throw new Error("Quote unavailable");
      const q=await response.json();
      if(sequence!==requestSequence) return;
      if(q.purchasesEnabled!==false||q.illustrative!==true||!Number.isSafeInteger(q.totalCents)) throw new Error("Invalid preview quote");
      text("estimate",money(q.totalCents)+" illustrative total · "+q.notaries+" eligible "+(q.notaries===1?"notary":"notaries")+" · not purchasable");
    } catch {if(sequence===requestSequence) text("estimate","Estimate unavailable. Purchases remain disabled.");}
  }
  async function init() {
    try{
      const response=await fetch("/api/enotary/catalog",{cache:"no-store",credentials:"omit"});
      if(!response.ok) throw new Error("Catalog unavailable");
      catalog=await response.json();
      if(Object.values(catalog.capabilities).some(flag=>flag!==false)) throw new Error("Unexpected catalog permissions");
      text("review-date","Research snapshot: "+catalog.reviewed);
      choices($("jurisdiction"),catalog.jurisdictions,s=>s.code,s=>s.name+" ("+s.code+")");
      $("plans").replaceChildren(...catalog.plans.map(p=>{
        const div=node("article",undefined,"plan");
        div.append(node("h3",p.name),node("p",money(p.unitPriceCents),"price"),node("p",p.description),node("span","Not available for purchase","tag"));return div;
      }));
      choices($("plan"),catalog.plans,p=>p.id,p=>p.name);
      $("plan").value="individual";
      for(const id of controls) $(id).disabled=false;
      $("jurisdiction").addEventListener("change",showState);
      $("plan").addEventListener("change",showEstimate);
      $("units").addEventListener("input",showEstimate);
      showState();await showEstimate();
    }catch{
      $("load-error").hidden=false;
      for(const id of controls) $(id).disabled=true;
    }
  }
  init();
})();
