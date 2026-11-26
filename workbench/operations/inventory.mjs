import {buildWorkbench, DEFAULTS, isService, key, number, replenishmentNeed} from '../src/core.mjs?v=20261126-watch';

export const INVENTORY_SETTINGS = {...DEFAULTS, minOrderQty:5};

function watchQuantity(plan, stock, cfg) {
  if(!(stock>0)||!(plan.days30>=3)||plan.rawNeed>=cfg.minOrderQty)return null;
  const stockInTwoWeeks=Math.max(0,stock-2*plan.weekly);
  const quantity=replenishmentNeed(plan.weekly,stockInTwoWeeks,plan.pending,cfg);
  return quantity>=cfg.minOrderQty?quantity:null;
}

// Read-only projection: the warehouse catalog remains the source of stock and supplier assignments.
export function buildInventoryRows(catalog, snapshot, settings={}, now=Date.now(), velocity=snapshot?.sales_velocity_by_code) {
  const cfg={...INVENTORY_SETTINGS,...settings};
  const model=snapshot?buildWorkbench(snapshot,cfg,now):null;
  const plans=new Map(model?.products.map(p=>[p.code,p])??[]);
  const salesReady=velocity?.some(sale=>Object.hasOwn(sale,'sold_m6'))??false;
  const soldByCode=new Map();
  for(const sale of velocity??[]){
    const sku=key(sale.product_code), sold=number(sale.sold_m6);
    if(sku&&sold>0)soldByCode.set(sku,(soldByCode.get(sku)??0)+sold);
  }
  const names=new Map(catalog.suppliers.map(s=>[s.supplier_id,s]));
  const archived=new Set(catalog.archived.map(p=>p.product_name));
  // The existing sales RPC is readable even when raw sales rows are not.
  // Fresh estimates and dated reference figures are separate. Expiry must not
  // make the review list disappear or turn old data into a verified buy action.
  const fresh=model?.sources.stock.fresh&&(model.sources.sales.fresh||!model.sources.sales.timestamp);
  const datedStock=model?.sources.stock.ageHours!==null&&model?.sources.stock.ageHours>=-0.1;
  const datedSales=!model?.sources.sales.timestamp||(model.sources.sales.ageHours!==null&&model.sources.sales.ageHours>=-0.1);
  const items=catalog.rows.map(row=>{
    const p=plans.get(row.product_id),supplier=names.get(row.supplier_id);
    const stock=number(row.quantity);
    const isArchived=row.is_archived??archived.has(row.product_name);
    const usable=!!(p&&p.sold60!==null&&!p.service&&!p.duplicate&&stock!==null&&stock===p.quantity&&!isArchived);
    const canEstimate=!!(fresh&&usable);
    const canReference=!!(!fresh&&datedStock&&datedSales&&usable);
    const suggestion=canEstimate?(p.rawNeed>=cfg.minOrderQty?p.rawNeed:0):null;
    const referenceSuggestion=canReference?(p.rawNeed>=cfg.minOrderQty?p.rawNeed:0):null;
    return {sku:row.product_id,name:row.product_name,stock,unit:row.unit,location:row.location,
      supplierId:row.supplier_id||'',supplier:supplier?.name||'供應商未指派',supplierOrder:supplier?.sort_order??999,
      archived:isArchived,service:isService(row.product_id),sold60:p?.sold60??null,sold180:salesReady?soldByCode.get(key(row.product_id))??0:null,
      suggestion,referenceSuggestion,rawNeed:canEstimate?p.rawNeed:null,
      watchQuantity:canEstimate||canReference?watchQuantity(p,stock,cfg):null,
      incoming:model?.sources.purchasesComplete?p?.pending??0:null,recordedIncoming:p?.pending??null,
      verified:!!(canEstimate&&p.actionable),urgent:!!(canEstimate&&p.urgent&&suggestion>0),
      coverDays:p?.coverDays??null};
  });
  const catalogCodes=new Set(items.map(p=>key(p.sku)));
  const salesOnly=[...soldByCode].filter(([sku])=>!catalogCodes.has(sku)).map(([sku,sold180])=>({
    sku,name:sku,stock:null,sold180,sold60:null,incoming:null,coverDays:null,service:isService(sku),
    supplierId:'',supplier:'供應商未指派',supplierOrder:999,salesOnly:true
  }));
  return {items,model,cfg,salesOnly,salesReady};
}
export function inventoryGroups(items) {
  const groups=new Map();
  for(const item of items){
    if(!groups.has(item.supplierId))groups.set(item.supplierId,{id:item.supplierId,name:item.supplier,order:item.supplierOrder,items:[]});
    groups.get(item.supplierId).items.push(item);
  }
  return [...groups.values()].sort((a,b)=>Number(!a.id)-Number(!b.id)||a.order-b.order||a.name.localeCompare(b.name,'zh-TW'));
}
export const displayedSuggestion=p=>p.suggestion??p.referenceSuggestion??null;
export const needsRestock=p=>!p.archived&&displayedSuggestion(p)>0;
