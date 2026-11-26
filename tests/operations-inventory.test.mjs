import test from 'node:test';
import assert from 'node:assert/strict';
import {loadInventoryCatalog,loadSnapshot} from '../workbench/src/data.mjs';
import {buildInventoryRows,inventoryGroups,needsRestock} from '../workbench/operations/inventory.mjs';
import {liveInventory,restockOverview} from '../workbench/operations/views.mjs';
import {drawerModel} from '../workbench/operations/drawers.mjs';
const now=Date.parse('2026-11-11T11:00:00Z'),stamp=new Date(now).toISOString();
const suppliers=[{supplier_id:'hcx',name:'Supplier <ZTE>',sort_order:2},{supplier_id:'ahw',name:'Huawei',sort_order:1}];
const rows=[{product_id:'MF296R',product_name:'Router',quantity:2,supplier_id:'hcx'},{product_id:'NR5103e',product_name:'Router',quantity:4,supplier_id:'ahw'},{product_id:'Unknown',product_name:'Unknown',quantity:0,supplier_id:null}];
const catalog={rows,suppliers,archived:[],importedAt:stamp};
const base={inventory:rows,suppliers,archived:[],inventory_meta:{last_import:stamp},canonical:true,sales_freshness:{latest_sync:stamp},sales_velocity_by_code:[{product_code:'MF296R',sold_m2:60},{product_code:'NR5103e',sold_m2:22}],pending_orders:[],purchase_sync:{complete:true,checked_at:stamp}};
const item=(result,sku)=>result.items.find(p=>p.sku===sku);
test('exact SKU demand separates same-name products and subtracts only paid outstanding units',()=>{
 const result=buildInventoryRows(catalog,{...base,pending_orders:[
  {id:'paid',status:'paid',items:[{sku:'MF296R',quantity:10,received_qty:3}]},
  {id:'unpaid',status:'submitted_unpaid',items:[{sku:'MF296R',quantity:100}]},
  {id:'cancelled',status:'cancelled',items:[{sku:'MF296R',quantity:100}]}
 ]},{},now);
 assert.equal(item(result,'MF296R').incoming,7);
 assert.equal(item(result,'MF296R').suggestion,27);
 assert.equal(item(result,'NR5103e').suggestion,9);
 assert.equal(item(result,'MF296R').verified,true);
 assert.equal(item(result,'Unknown').suggestion,null);
});
test('incomplete incoming is unknown and estimates cannot become verified purchase actions',()=>{
 const result=buildInventoryRows(catalog,{...base,purchase_sync:{complete:false}},{},now);
 assert.equal(item(result,'MF296R').incoming,null);
 assert.equal(item(result,'MF296R').verified,false);
 assert.equal(item(result,'MF296R').suggestion,34);
});
test('stale sales or failed plan reads preserve inventory without a purchase recommendation',()=>{
 const stale={...base,sales_freshness:{latest_sync:'2026-11-08T00:00:00Z'}};
 assert.equal(item(buildInventoryRows(catalog,stale,{},now),'MF296R').suggestion,null);
 const failed=buildInventoryRows(catalog,null,{},now);
 assert.equal(item(failed,'MF296R').stock,2);
 assert.equal(item(failed,'MF296R').incoming,null);
 assert.equal(item(failed,'MF296R').suggestion,null);
});
test('supplier grouping preserves assignments and puts unassigned products in their own group',()=>{
 const result=buildInventoryRows(catalog,base,{},now);
 assert.deepEqual(inventoryGroups(result.items).map(g=>g.id),['ahw','hcx','']);
 assert.equal(result.items.filter(needsRestock).length,2);
});
test('inventory and dashboard link to one replenishment view with readable quantities and escaped names',()=>{
 const result=buildInventoryRows(catalog,base,{},now);
 const state={stock:{...result,importedAt:stamp},supplier:'all',filter:'all',query:'',gallery:'table',page:1,sort:'sku'};
 const landing=liveInventory(state);
 assert.match(landing,/補貨規劃/);assert.match(landing,/data-supplier="hcx"/);assert.match(landing,/Supplier &lt;ZTE&gt;/);
 const detail=liveInventory({...state,supplier:'hcx',filter:'restock'});
 assert.match(detail,/採購在途/);assert.match(detail,/建議量/);assert.match(detail,/剩餘週數/);assert.match(detail,/>34<\/strong>/);
 assert.doesNotMatch(detail,/aria-label="NR5103e"/);
 assert.match(restockOverview(state),/data-go="inventory" data-jump="restock"/);
});

test('readable sales RPC with unknown sync time gives estimates, never verified purchases',()=>{
 const result=buildInventoryRows(catalog,{...base,sales_freshness:{latest_sync:undefined}},{},now);
 assert.equal(item(result,'NR5103e').suggestion,9);
 assert.equal(item(result,'NR5103e').verified,false);
 assert.equal(result.model.sources.sales.fresh,false);
});

test('expired sources keep the supplier review list and reference amounts without verifying a purchase',()=>{
 const expiredNow=now+72*3600000;
 const result=buildInventoryRows(catalog,{...base,purchase_sync:{complete:false}},{},expiredNow);
 const p=item(result,'NR5103e');
 assert.equal(p.suggestion,null);
 assert.equal(p.referenceSuggestion,9);
 assert.equal(p.verified,false);
 assert.equal(p.incoming,null);
 assert.equal(result.model.stats.ready,0);
 assert.equal(result.items.filter(needsRestock).length,2);
 const state={liveMode:true,stock:{...result,importedAt:stamp},supplier:'all',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 for(const [index,html] of [liveInventory(state),liveInventory({...state,gallery:'gallery'}),restockOverview(state)].entries()){
  assert.match(html,/NR5103e/);
  assert.match(html,/MF296R/);
  assert.match(html,/舊資料參考/);
  assert.match(html,/資料待更新/);
  assert.match(html,/>9<\/strong>/);
  assert.equal((html.match(/class="restock-supplier(?: planner-supplier)?"/g)||[]).length,index===2?2:3);
  assert.doesNotMatch(html,/找不到符合的商品|暫停計算|data-page=/);
 }
 const filtered=liveInventory({...state,query:'NR5103e'});
 assert.match(filtered,/aria-label="NR5103e"/);
 assert.doesNotMatch(filtered,/aria-label="MF296R"/);
 const drawer=JSON.stringify(drawerModel('inventory-live','NR5103e',state,{}));
 assert.match(drawer,/舊資料參考/);
 assert.match(drawer,/資料待更新/);
});

test('missing, invalid or future stock provenance and failed reads cannot invent a reference list',()=>{
 for(const timestamp of [null,'invalid','2027-01-01T00:00:00Z']){
  const result=buildInventoryRows(catalog,{...base,inventory_meta:{last_import:timestamp}},{},now);
  assert.equal(item(result,'NR5103e').referenceSuggestion,null);
  assert.equal(item(result,'NR5103e').suggestion,null);
  assert.equal(result.items.filter(needsRestock).length,0);
 }
 const result=buildInventoryRows(catalog,null,{},now);
 const state={stock:{...result,importedAt:stamp},supplier:'all',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 assert.equal(result.items.filter(needsRestock).length,0);
 assert.match(liveInventory(state),/補貨資料尚未齊全/);
 assert.doesNotMatch(liveInventory(state),/找不到符合的商品/);
});

test('replenishment shows every product immediately under its supplier, including beyond the old page limit',()=>{
 const result=buildInventoryRows(catalog,base,{},now);
 const source=item(result,'MF296R');
 const items=Array.from({length:28},(_,i)=>({...source,sku:`RESTOCK-${String(i+1).padStart(2,'0')}`}));
 items.push(item(result,'NR5103e'),{...source,sku:'UNASSIGNED',supplierId:'',supplier:'供應商未指派',supplierOrder:999});
 const state={stock:{...result,items,importedAt:stamp},supplier:'all',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 for(const html of [liveInventory(state),liveInventory({...state,gallery:'gallery'}),restockOverview(state)]){
  assert.equal((html.match(/data-open="inventory-live"/g)||[]).length,30);
  assert.match(html,/RESTOCK-28/);
  assert.match(html,/NR5103e/);
  assert.match(html,/UNASSIGNED/);
  assert.match(html,/Supplier &lt;ZTE&gt;/);
  assert.match(html,/供應商未指派/);
  assert.equal((html.match(/class="restock-supplier(?: planner-supplier)?"/g)||[]).length,3);
  assert.doesNotMatch(html,/class="card supplier-card"|data-page=/);
 }
 const filtered=liveInventory({...state,query:'RESTOCK-28'});
 assert.equal((filtered.match(/data-open="inventory-live"/g)||[]).length,1);
 assert.doesNotMatch(filtered,/aria-label="RESTOCK-27"/);
 const oneSupplier=liveInventory({...state,supplier:'ahw'});
 assert.match(oneSupplier,/aria-label="NR5103e"/);
 assert.doesNotMatch(oneSupplier,/aria-label="RESTOCK-01"/);
 const planner=liveInventory(state);
 assert.equal((planner.match(/class="restock-supplier planner-supplier" open/g)||[]).length,3);
 assert.ok(planner.indexOf('planner-supplier:hcx')<planner.indexOf('planner-supplier:ahw'));
 assert.match(planner,/<dt>建議量合計<\/dt><dd>995<\/dd>/);
});

test('steady sellers with stock show a two-week estimate without increasing the buy-now total',()=>{
 const upcoming=[
  {product_id:'WATCH-MODEL',product_name:'Weekly seller',quantity:40,supplier_id:'hcx'},
  {product_id:'SLOW-MODEL',product_name:'One-off seller',quantity:40,supplier_id:'hcx'},
  {product_id:'WELL-STOCKED',product_name:'Well stocked',quantity:80,supplier_id:'hcx'}
 ];
 const stock={...catalog,rows:[...rows,...upcoming]};
 const snapshot={...base,inventory:stock.rows,sales_velocity_by_code:[
  ...base.sales_velocity_by_code,
  ...upcoming.map((row,i)=>({product_code:row.product_id,sold_m2:60,days_m1:i===1?2:3}))
 ]};
 const result=buildInventoryRows(stock,snapshot,{},now);
 assert.equal(item(result,'WATCH-MODEL').suggestion,0);
 assert.equal(item(result,'WATCH-MODEL').watchQuantity,10);
 assert.equal(item(result,'SLOW-MODEL').watchQuantity,null);
 assert.equal(item(result,'WELL-STOCKED').watchQuantity,null);
 const covered=buildInventoryRows(stock,{...snapshot,pending_orders:[{id:'paid-watch',status:'paid',items:[{sku:'WATCH-MODEL',quantity:20}]}]}, {},now);
 assert.equal(item(covered,'WATCH-MODEL').watchQuantity,null);
 assert.equal(item(buildInventoryRows(stock,null,{},now),'WATCH-MODEL').watchQuantity,null);
 const state={stock:{...result,importedAt:stamp},supplier:'hcx',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 const both=liveInventory(state), watch=liveInventory({...state,plannerScope:'watch'}), due=liveInventory({...state,plannerScope:'now'});
 assert.ok(both.indexOf('aria-label="MF296R"')<both.indexOf('aria-label="WATCH-MODEL"'));
 assert.match(both,/<dt>建議量合計<\/dt><dd>34<\/dd>/);
 assert.match(watch,/class="planner-soon planner-watch"[\s\S]*aria-label="WATCH-MODEL"[\s\S]*>10<\/strong><small class="planner-quantity-label">兩週估算/);
 assert.doesNotMatch(watch,/aria-label="MF296R"/);
 assert.doesNotMatch(due,/aria-label="WATCH-MODEL"/);
 assert.doesNotMatch(watch,/aria-label="SLOW-MODEL"|aria-label="WELL-STOCKED"/);
 assert.match(both,/aria-label="SLOW-MODEL"/);
 assert.match(both,/aria-label="WELL-STOCKED"/);
});

test('planner includes separate phone variants, stockouts without a purchase quantity, and safe stock',()=>{
 const phoneRows=[
  {product_id:'X301P',product_name:'Desk phone',quantity:1,supplier_id:'hcx'},
  {product_id:'X303P',product_name:'Desk phone',quantity:11,supplier_id:'hcx'},
  {product_id:'X303P w/o Adapter',product_name:'Desk phone without adapter',quantity:0,supplier_id:'hcx'},
  {product_id:'G000001',product_name:'Service',quantity:0,supplier_id:'hcx'},
  {product_id:'ARCHIVED',product_name:'Retired phone',quantity:0,supplier_id:'hcx',is_archived:true}
 ];
 const stock={...catalog,rows:phoneRows};
 const snapshot={...base,inventory:phoneRows,sales_velocity_by_code:[
  {product_code:'X301P',sold_m2:96,days_m1:3},{product_code:'X303P',sold_m2:10,days_m1:2}
 ]};
 const state={stock:{...buildInventoryRows(stock,snapshot,{},now),importedAt:stamp},supplier:'all',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 const all=liveInventory(state);
 const findRow=(html,sku)=>html.split('</tr>').find(row=>row.includes(`aria-label="${sku}"`))??'';
 assert.match(findRow(all,'X301P'),/planner-urgent[\s\S]*>急需</);
 assert.match(findRow(all,'X303P'),/planner-safe[\s\S]*>0<\/strong>[\s\S]*>安全</);
 assert.match(findRow(all,'X303P w/o Adapter'),/planner-urgent[\s\S]*>—<\/strong>[\s\S]*>缺貨</);
 assert.doesNotMatch(all,/aria-label="G000001"|aria-label="ARCHIVED"/);
 assert.match(findRow(liveInventory({...state,plannerScope:'safe'}),'X303P'),/planner-safe/);
 assert.doesNotMatch(liveInventory({...state,plannerScope:'urgent'}),/aria-label="X303P"/);
});

test('six-month planner keeps archived sales and exact sold SKUs without an inventory row',()=>{
 const archivedSku={product_id:'C270',product_name:'Webcam C270',quantity:0,supplier_id:'hcx',is_archived:true};
 const stock={...catalog,rows:[...rows,archivedSku]};
 const velocity=[
   {product_code:'MF296R',sold_m2:60,sold_m6:100},
   {product_code:'C270',sold_m2:0,sold_m6:16},
   {product_code:'H927 Pro w/o Adapter',sold_m2:0,sold_m6:131}
 ];
 const result=buildInventoryRows(stock,{...base,inventory:stock.rows,sales_velocity_by_code:velocity},{},now);
 assert.equal(result.salesReady,true);
 assert.deepEqual(result.salesOnly.map(p=>[p.sku,p.stock,p.sold180]),[['H927 Pro w/o Adapter',null,131]]);
 assert.equal(item(result,'C270').sold180,16);
 assert.equal(item(result,'NR5103e').sold180,0);
 const state={liveMode:true,stock:{...result,importedAt:stamp,checkedAt:now},supplier:'all',filter:'restock',query:'',gallery:'table',page:1,sort:'sku'};
 const recent=liveInventory(state);
 assert.match(recent,/<option value="sold" selected>近6個月有售 3/);
 assert.match(recent,/<td class="planner-sold">131<\/td>/);
 assert.match(recent,/無庫存檔/);
 assert.match(recent,/已封存/);
 assert.doesNotMatch(recent,/aria-label="NR5103e"/);
 assert.match(liveInventory({...state,plannerScope:'all'}),/aria-label="NR5103e"/);
 assert.match(JSON.stringify(drawerModel('inventory-live','H927 Pro w/o Adapter',state,{})),/無庫存檔/);
 const salesWithoutPlan=buildInventoryRows(stock,null,{},now,velocity);
 assert.equal(salesWithoutPlan.salesOnly[0].sold180,131);
 assert.equal(item(salesWithoutPlan,'MF296R').suggestion,null);
});

test('a legacy rename uses the newest exact SKU in both stock and replenishment',async()=>{
 const old={product_id:'BATTERY',product_name:'Old battery name',quantity:0,supplier_id:'hcx',imported_at:'2026-06-07T00:00:00Z'};
 const renamed={...old,product_name:'Renamed battery',quantity:5,supplier_id:null,imported_at:stamp};
 const separate={...renamed,product_id:'OTHER-BATTERY',quantity:7,supplier_id:'ahw'};
 const tables={inventory:[renamed,separate,old],inventory_meta:[{id:1,last_import:stamp,row_count:2}],supplier_rules:suppliers};
 const client={
  from(table){return {select(){return {order(){return {
   range:async()=>({data:tables[table]??[],error:null}),
   limit:async()=>({data:[],error:null})
  };}};}};},
  rpc(){return {order(){return {range:async()=>({data:[],error:null})};}};}
 };
 const [catalog,snapshot]=await Promise.all([loadInventoryCatalog(client),loadSnapshot(client)]);
 const expected=[{...renamed,supplier_id:'hcx'},separate];
 assert.deepEqual(catalog.rows,expected);
 assert.deepEqual(snapshot.inventory,expected);
 assert.deepEqual(snapshot.tracker.inventory,expected);
 tables.inventory=[{...old,imported_at:stamp},renamed,separate];
 await assert.rejects(loadInventoryCatalog(client),/無法確認最新紀錄/);
});
