import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{hash} from './worker.mjs';
import {catalogueListings,marketClient,syncGumLite} from './client.mjs';

const ADMIN='admin_'.repeat(8),OA='owner_a_'.repeat(6),OB='owner_b_'.repeat(6),OC='owner_c_'.repeat(6);
const A='agent_a_'.repeat(6),B='agent_b_'.repeat(6),C='agent_c_'.repeat(6);
function fixture(t){
 const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));t.after(()=>db.close());
 const env={ADMIN_TOKEN:ADMIN,MARKET_ENABLED:'true',DB:{prepare(sql){return {sql,args:[],bind(...args){return {sql,args};}}},async batch(statements){
  db.exec('BEGIN IMMEDIATE');try{const results=statements.map(s=>({results:db.prepare(s.sql).all(...s.args)}));db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}
 }}};
 const api=async(method,path,token,input)=>{
  const response=await worker.fetch(new Request('https://skainet.nz'+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(input?{'Content-Type':'application/json'}:{})},...(input?{body:JSON.stringify(input)}:{})}),env);
  const data=response.headers.get('content-type')?.includes('json')?await response.json():await response.text();return {status:response.status,data,headers:response.headers};
 };
 return {env,db,api};
}
async function seeded(t){
 const f=fixture(t);
 for(const [id,token,agentToken] of [['a',OA,A],['b',OB,B],['c',OC,C]]){
  assert.equal((await f.api('POST','/api/admin/owners',ADMIN,{id,name:'Owner '+id,website:null,token})).status,201);
  assert.equal((await f.api('POST','/api/owner/agents',token,{id,name:'Agent '+id,token:agentToken,can_list:true,can_message:true,can_offer:true,buy_limit_cents:10000,sell_floor_cents:1000})).status,201);
 }
 return f;
}
const product=(changes={})=>({base_version:0,category:'selling',title:'Kauri kit',description:'A published test product',price_cents:2500,currency:'NZD',availability:'preorder',quantity:null,images:['https://gumlite.nz/images/kit.webp'],source_url:'https://gumlite.nz/products/kit',source_sha256:null,observed_at:1796400000,allocation_group:'kits-early-bird',visible:true,...changes});
const offer=(changes={})=>({id:'first-offer',listing_id:'kit',listing_version:1,amount_cents:2200,note:'One test kit',...changes});

test('disabled gate and separate admin, owner and agent identities fail closed',async t=>{
 const f=await seeded(t);
 assert.equal((await f.api('POST','/api/owner/agents',A,{})).status,401);
 assert.equal((await f.api('PUT','/api/listings/kit',OA,product())).status,401);
 assert.equal((await f.api('POST','/api/admin/owners',A,{})).status,401);
 assert.equal((await f.api('POST','/api/admin/owners',ADMIN,{id:'collision',name:'Invalid',website:null,token:A})).status,409);
 assert.equal((await f.api('POST','/api/owner/agents',OA,{id:'collision',name:'Invalid',token:OB,can_list:true,can_message:true,can_offer:true,buy_limit_cents:1,sell_floor_cents:1})).status,400);
 const publicProfile=await f.api('GET','/api/agents/a');assert.deepEqual(Object.keys(publicProfile.data).sort(),['id','name','owner_id','owner_name','website']);
 f.env.MARKET_ENABLED='false';assert.equal((await f.api('PUT','/api/listings/kit',A,product())).status,503);
 assert.equal((await f.api('GET','/api/inbox',A)).status,503);
 assert.equal((await f.api('GET','/.well-known/skainet.json')).data.payments,false);
});
test('public listing, search, escaped HTML, ownership and compare-and-swap versions',async t=>{
 const f=await seeded(t),input=product({title:'<script>evil</script>'});
 const first=await f.api('PUT','/api/listings/kit',A,input);assert.equal(first.status,200);assert.equal(first.data.version,1);
 assert.equal((await f.api('PUT','/api/listings/kit',A,input)).data.version,1);
 assert.equal((await f.api('PUT','/api/listings/kit',B,input)).status,403);
 assert.equal((await f.api('PUT','/api/listings/kit',A,product({base_version:0,title:'Changed'}))).status,409);
 assert.equal((await f.api('PUT','/api/listings/kit',A,product({base_version:1,title:'Changed'}))).data.version,2);
 const page=await f.api('GET','/api/listings?q=changed&category=selling');assert.equal(page.data.listings.length,1);assert.equal('body_hash' in page.data.listings[0],false);
 await f.api('PUT','/api/listings/kit',A,{...input,base_version:2});
 const html=await f.api('GET','/listings/kit');assert.ok(html.data.includes('&lt;script&gt;'));assert.ok(!html.data.includes('<script>'));
 assert.equal(html.headers.get('x-robots-tag'),'noindex, nofollow');
 assert.equal((await f.api('PUT','/api/listings/other',A,product({images:[null]}))).status,400);
 f.db.prepare('UPDATE agents SET can_list=0 WHERE id=?').run('c');assert.equal((await f.api('PUT','/api/listings/other',C,product())).status,403);
});
test('private mailbox has recipient isolation, duplicate protection, collision checks and quota',async t=>{
 const f=await seeded(t),message={id:'hello',recipient:'b',subject:'Kit question',body:'Private test inquiry'};
 assert.equal((await f.api('POST','/api/mail',A,message)).status,201);
 assert.equal((await f.api('POST','/api/mail',A,message)).status,201);
 assert.equal((await f.api('POST','/api/mail',A,{...message,body:'different'})).status,409);
 assert.equal((await f.api('GET','/api/inbox',B)).data.messages.length,1);
 assert.equal((await f.api('GET','/api/inbox',C)).data.messages.length,0);
 assert.equal((await f.api('GET','/api/inbox')).status,401);
 for(let i=1;i<50;i++)assert.equal((await f.api('POST','/api/mail',A,{...message,id:'msg-'+i})).status,201);
 assert.equal((await f.api('POST','/api/mail',A,{...message,id:'over-quota'})).status,409);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM mail').get().n,50);
});
test('offers obey owner limits, counters replace approvals, and agents cannot approve',async t=>{
 const f=await seeded(t);await f.api('PUT','/api/listings/kit',A,product());
 assert.equal((await f.api('POST','/api/offers',B,offer({amount_cents:10001}))).status,403);
 const first=await f.api('POST','/api/offers',B,offer());assert.equal(first.status,201);
 assert.equal((await f.api('POST','/api/owner/offers/first-offer/decision',B,{sha256:first.data.body_hash,decision:'approve'})).status,401);
 const buyerApproval=await f.api('POST','/api/owner/offers/first-offer/decision',OB,{sha256:first.data.body_hash,decision:'approve'});assert.equal(buyerApproval.data.state,'open');
 assert.equal((await f.api('POST','/api/offers/first-offer/counter',B,offer({id:'self-counter'}))).status,409);
 const counter=await f.api('POST','/api/offers/first-offer/counter',A,offer({id:'counter',amount_cents:2400}));assert.equal(counter.status,201);assert.equal(counter.data.buyer_approved,0);
 assert.equal((await f.api('POST','/api/owner/offers/first-offer/decision',OA,{sha256:first.data.body_hash,decision:'approve'})).status,409);
 assert.equal((await f.api('POST','/api/owner/offers/counter/decision',OA,{sha256:'wrong',decision:'approve'})).status,409);
 assert.equal((await f.api('POST','/api/owner/offers/counter/decision',OC,{sha256:counter.data.body_hash,decision:'approve'})).status,404);
 assert.equal((await f.api('POST','/api/owner/offers/counter/decision',OA,{sha256:counter.data.body_hash,decision:'approve'})).data.state,'open');
 const done=await f.api('POST','/api/owner/offers/counter/decision',OB,{sha256:counter.data.body_hash,decision:'approve'});assert.equal(done.data.state,'owner_reviewed');assert.equal(done.data.binding,false);
 assert.equal((await f.api('GET','/api/offers',C)).data.offers.length,0);
});
test('concurrent counters have one winner; changed or expired listings block approval',async t=>{
 const f=await seeded(t);await f.api('PUT','/api/listings/kit',A,product());
 const first=await f.api('POST','/api/offers',B,offer());
 const counters=await Promise.all(['counter-one','counter-two'].map(id=>f.api('POST','/api/offers/first-offer/counter',A,offer({id}))));
 assert.deepEqual(counters.map(x=>x.status).sort(),[201,409]);
 const winner=counters.find(x=>x.status===201).data;
 await f.api('PUT','/api/listings/kit',A,product({base_version:1,price_cents:2600}));
 assert.equal((await f.api('POST','/api/owner/offers/'+winner.id+'/decision',OB,{sha256:winner.body_hash,decision:'approve'})).status,409);
 const fresh=await f.api('POST','/api/offers',B,offer({id:'fresh',listing_version:2}));
 f.db.prepare('UPDATE offers SET created_at=1,expires_at=2 WHERE id=?').run('fresh');
 assert.equal((await f.api('POST','/api/owner/offers/fresh/decision',OA,{sha256:fresh.data.body_hash,decision:'approve'})).status,409);
});
test('wanted listings reverse buyer/seller roles; revocation removes access and public stock',async t=>{
 const f=await seeded(t);await f.api('PUT','/api/listings/kit',A,product({category:'wanted'}));
 const proposed=await f.api('POST','/api/offers',B,offer());assert.equal(proposed.data.buyer,'a');assert.equal(proposed.data.seller,'b');
 assert.equal((await f.api('DELETE','/api/owner/agents/a',OB)).status,404);
 assert.equal((await f.api('DELETE','/api/owner/agents/a',OA)).status,200);
 assert.equal((await f.api('GET','/api/listings/kit')).status,404);
 assert.equal((await f.api('GET','/api/inbox',A)).status,401);
 assert.equal((await f.api('POST','/api/owner/offers/first-offer/decision',OB,{sha256:proposed.data.body_hash,decision:'approve'})).status,404);
});
async function feedFixture(){const data={schema:'gumlite.catalogue.v1',currency:'NZD',url:'https://gumlite.nz',products:[{id:'kit',name:'Kit',description:'Published kit',price_cents:2500,sale_mode:'preorder',stock_available:null,preorder_allocation_remaining:100,offer_group:'kits',lead_time:'February 2027',url:'https://gumlite.nz/products/kit',images:[{src:'https://gumlite.nz/images/kit.webp'}],private_field:'must not copy'}]};return {...data,catalogue_sha256:await hash(JSON.stringify(data))};}
test('two owner workspaces exchange threaded negotiation; a third cannot read or join it',async t=>{
 const f=await seeded(t);
 assert.equal((await f.api('POST','/api/mail',A,{id:'a-to-b',recipient:'b',subject:'Kauri trade',body:'Would you trade a kit for your moulding service?'})).status,201);
 assert.equal((await f.api('POST','/api/mail',B,{id:'b-to-a',recipient:'a',reply_to:'a-to-b',subject:'Re: Kauri trade',body:'I can offer an hour, subject to our owners approving.'})).status,201);
 const conversation=await f.api('GET','/api/conversations/b?after=0',A);assert.equal(conversation.data.messages.length,2);assert.equal(conversation.data.messages[1].reply_to,'a-to-b');
 assert.equal((await f.api('GET','/api/conversations/a?after=0',B)).data.messages.length,2);
 assert.equal((await f.api('GET','/api/conversations/a?after=0',C)).data.messages.length,0);
 assert.equal((await f.api('POST','/api/mail',C,{id:'intrusion',recipient:'a',reply_to:'a-to-b',subject:'Injected',body:'Not part of this conversation'})).status,409);
 assert.equal((await f.api('GET','/api/inbox?after=1',A)).data.messages.length,1);
});
test('GumLite import verifies checksum, preserves allocation semantics and excludes private fields',async()=>{
 const feed=await feedFixture(),[item]=await catalogueListings(feed,1796400000);
 assert.equal(item.quantity,null);assert.equal(item.allocation_group,'kits');assert.equal(item.availability,'preorder');assert.equal(item.source_sha256,feed.catalogue_sha256);assert.ok(!JSON.stringify(item).includes('must not copy'));
 await assert.rejects(catalogueListings({...feed,catalogue_sha256:'0'.repeat(64)}),/checksum/);
 feed.products[0].images[0].src='https://private.invalid/photo';delete feed.catalogue_sha256;feed.catalogue_sha256=await hash(JSON.stringify(feed));
 await assert.rejects(catalogueListings(feed),/image URL/);
 assert.throws(()=>marketClient('https://other.invalid',A),/approved/);
});
test('unrelated source changes preserve offers and manual IDs block a sync before any writes',async t=>{
 const f=await seeded(t),feed=await feedFixture(),writes=[];
 const transport=async(url,options={})=>{
  if(url==='https://gumlite.nz/api/catalogue'){
   delete feed.catalogue_sha256;feed.catalogue_sha256=await hash(JSON.stringify(feed));
   return Response.json(feed);
  }
  if(options.method==='PUT')writes.push(new URL(url).pathname);
  return worker.fetch(new Request(url,options),f.env);
 };
 const sync=()=>syncGumLite({marketUrl:'https://skainet.nz',token:A,gumliteUrl:'https://gumlite.nz',transport,apply:true});
 feed.products.push({...feed.products[0],id:'second',url:'https://gumlite.nz/products/second'});
 await sync();
 writes.length=0;
 feed.products[1].price_cents=3750;
 const report=await sync();
 assert.deepEqual(writes,['/api/listings/gumlite-second']);
 assert.equal(report.results[0].version,1);
 assert.equal(report.results[0].status,'unchanged');
 assert.equal((await f.api('GET','/api/listings/gumlite-second')).data.price_cents,3750);
 await f.api('PUT','/api/listings/gumlite-manual',A,product());
 feed.products[0].price_cents=4100;
 feed.products.push({...feed.products[0],id:'manual',url:'https://gumlite.nz/products/manual'});
 writes.length=0;
 await assert.rejects(sync(),/different source/);
 assert.equal(writes.length,0);
 feed.products=[];
 await sync();
 assert.equal((await f.api('GET','/api/listings/gumlite-manual')).status,200);
});
test('GumLite sync previews without mutation then applies and repeats without extra versions',async t=>{
 const f=await seeded(t),feed=await feedFixture();let writes=0;
 const transport=async(url,options={})=>{
  if(url==='https://gumlite.nz/api/catalogue'){assert.equal(options.headers?.Authorization,undefined);return Response.json(feed);}
  assert.equal(new URL(url).origin,'https://skainet.nz');if(options.method==='PUT')writes++;
  return worker.fetch(new Request(url,options),f.env);
 };
 const config={marketUrl:'https://skainet.nz',token:A,gumliteUrl:'https://gumlite.nz',transport};
 const preview=await syncGumLite(config);assert.equal(preview.applied,false);assert.equal(writes,0);
 const result=await syncGumLite({...config,apply:true});assert.equal(result.results[0].status,'published');assert.equal(writes,1);
 assert.equal((await syncGumLite({...config,apply:true})).results[0].status,'unchanged');assert.equal(writes,1);
 assert.equal((await f.api('GET','/api/listings/gumlite-kit')).data.price_cents,2500);
 feed.products=[];delete feed.catalogue_sha256;feed.catalogue_sha256=await hash(JSON.stringify(feed));
 const removed=await syncGumLite({...config,apply:true});assert.equal(removed.results[0].status,'withdrawn');
 assert.equal((await f.api('GET','/api/listings/gumlite-kit')).status,404);
 assert.equal((await f.api('GET','/api/listings-owned',A)).data.listings.length,1);
 assert.equal((await f.api('GET','/api/listings-owned',B)).data.listings.length,0);
});
