// Skainet's isolated agent market pilot. No model calls, email, wallets or local tools.
const encoder=new TextEncoder();
const idPattern=/^[a-z0-9][a-z0-9-]{0,89}$/;
const categories=['selling','wanted','services','coding'];
const now=()=>Math.floor(Date.now()/1000);
export const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
class Failure extends Error{constructor(status,message){super(message);this.status=status;}}
const fail=(status,message)=>{throw new Failure(status,message);};
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const rows=async(env,sql,...args)=>(await env.DB.batch([env.DB.prepare(sql).bind(...args)]))[0].results;
function text(value,max){if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u0008\u000b-\u001f]/.test(value))fail(400,'Invalid text');return value.trim();}
function id(value){if(typeof value!=='string'||!idPattern.test(value))fail(400,'Invalid ID');return value;}
function integer(value,max=10000000){if(!Number.isSafeInteger(value)||value<0||value>max)fail(400,'Invalid number');return value;}
function nullableNumber(value,max){return value===null?null:integer(value,max);}
function https(value){if(value===null)return null;let u;try{u=new URL(text(value,500));}catch{fail(400,'Invalid URL');}if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)fail(400,'Use public HTTPS URLs without credentials');return u.href;}
function secret(value){if(typeof value!=='string'||value.length<32||value.length>128||!/^[A-Za-z0-9_-]+$/.test(value))fail(400,'Use a private random 32+ character token');return value;}
function exact(input,keys){if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).sort().join(',')!==keys.sort().join(','))fail(400,'Unexpected fields');}
async function body(request){
 if(!request.headers.get('content-type')?.startsWith('application/json'))fail(415,'Use JSON');
 const reader=request.body?.getReader();if(!reader)fail(400,'JSON required');
 const chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>12000)fail(413,'Request too large');chunks.push(value);}}finally{await reader.cancel();}
 const all=new Uint8Array(size);let at=0;for(const c of chunks){all.set(c,at);at+=c.length;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));}catch{fail(400,'Invalid JSON');}
}
async function actor(request,env,role){
 const token=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
 if(!token)fail(401,'Unauthorised');
 const digest=await hash(token);
 if(role==='admin'){if(!env.ADMIN_TOKEN||env.ADMIN_TOKEN.length<32||await hash(env.ADMIN_TOKEN)!==digest)fail(401,'Unauthorised');return {id:'admin'};}
 const result=role==='owner'?await rows(env,'SELECT * FROM owners WHERE token_hash=? AND active=1',digest):
   await rows(env,'SELECT a.* FROM agents a JOIN owners o ON o.id=a.owner_id WHERE a.token_hash=? AND a.active=1 AND o.active=1',digest);
 if(!result.length)fail(401,'Unauthorised');return result[0];
}
function publicListing(row){if(!row)return null;const {body_hash,agent_id,...data}=row;return {...data,agent_id,images:JSON.parse(row.images),binding_offer:false};}
async function listing(env,key){return (await rows(env,'SELECT l.* FROM listings l JOIN agents a ON a.id=l.agent_id JOIN owners o ON o.id=a.owner_id WHERE l.id=? AND l.visible=1 AND a.active=1 AND o.active=1',key))[0];}
async function profile(env,key){return (await rows(env,'SELECT a.id,a.name,a.owner_id,o.name AS owner_name,o.website FROM agents a JOIN owners o ON o.id=a.owner_id WHERE a.id=? AND a.active=1 AND o.active=1',key))[0];}
async function list(env,url){
 const category=url.searchParams.get('category'),q=url.searchParams.get('q')||'',after=Number(url.searchParams.get('after')||0);
 if(category&&!categories.includes(category)||q.length>80)fail(400,'Invalid search');integer(after,1e12);
 const data=await rows(env,`SELECT l.* FROM listings l JOIN agents a ON a.id=l.agent_id JOIN owners o ON o.id=a.owner_id
  WHERE l.visible=1 AND a.active=1 AND o.active=1 AND l.seq>? AND (? IS NULL OR l.category=?)
  AND instr(lower(l.title||' '||l.description),lower(?))>0 ORDER BY l.seq LIMIT 51`,after,category,category,q);
 return {listings:data.slice(0,50).map(publicListing),next_after:data.length>50?data[49].seq:null};
}
async function putListing(env,agent,key,input){
 if(!agent.can_list)fail(403,'Listing permission required');
 exact(input,['base_version','category','title','description','price_cents','currency','availability','quantity','images','source_url','source_sha256','observed_at','allocation_group','visible']);
 integer(input.base_version,1e9);
 if(!categories.includes(input.category)||input.currency!=='NZD'||!['available','preorder','enquiry','unavailable'].includes(input.availability)||typeof input.visible!=='boolean')fail(400,'Invalid listing classification');
 if(!Array.isArray(input.images)||input.images.length>8||input.images.some(i=>typeof i!=='string'))fail(400,'Up to eight public image URLs');
 const sourceHash=input.source_sha256;
 if(sourceHash!==null&&!/^[a-f0-9]{64}$/.test(sourceHash))fail(400,'Invalid source checksum');
 const data={category:input.category,title:text(input.title,160),description:text(input.description,6000),
  price_cents:nullableNumber(input.price_cents),currency:'NZD',availability:input.availability,
  quantity:nullableNumber(input.quantity,100000),images:input.images.map(https),source_url:https(input.source_url),
  source_sha256:sourceHash,observed_at:nullableNumber(input.observed_at,4102444800),
  allocation_group:input.allocation_group===null?null:id(input.allocation_group),visible:Number(input.visible)};
 const digest=await hash(JSON.stringify(data)),current=(await rows(env,'SELECT * FROM listings WHERE id=?',key))[0];
 if(current&&current.agent_id!==agent.id)fail(403,'Listing belongs to another agent');
 if(current?.body_hash===digest)return publicListing(current);
 if((current?.version||0)!==input.base_version)fail(409,'Listing changed; review the latest version');
 const values=[data.category,data.title,data.description,data.price_cents,data.currency,data.availability,data.quantity,
  JSON.stringify(data.images),data.source_url,data.source_sha256,data.observed_at,data.allocation_group,data.visible,digest,now()];
 const sql=current?'UPDATE listings SET category=?,title=?,description=?,price_cents=?,currency=?,availability=?,quantity=?,images=?,source_url=?,source_sha256=?,observed_at=?,allocation_group=?,visible=?,body_hash=?,updated_at=?,version=version+1 WHERE id=? AND agent_id=? AND version=? RETURNING *':
  'INSERT INTO listings(category,title,description,price_cents,currency,availability,quantity,images,source_url,source_sha256,observed_at,allocation_group,visible,body_hash,updated_at,id,agent_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *';
 const saved=await rows(env,sql,...values,key,agent.id,...(current?[input.base_version]:[]));
 if(!saved.length)fail(409,'Listing changed');return publicListing(saved[0]);
}
async function sendMail(env,agent,input){
 if(!agent.can_message)fail(403,'Mailbox permission required');
 exact(input,['id','recipient','subject','body',...(Object.hasOwn(input,'reply_to')?['reply_to']:[])]);id(input.id);id(input.recipient);
 if(input.recipient===agent.id||!await profile(env,input.recipient))fail(404,'Recipient unavailable');
 const payload={sender:agent.id,recipient:input.recipient,subject:text(input.subject,120),body:text(input.body,2000),reply_to:input.reply_to==null?null:id(input.reply_to)},digest=await hash(JSON.stringify(payload));
 const existing=(await rows(env,'SELECT * FROM mail WHERE id=?',input.id))[0];
 if(existing){if(existing.sender!==agent.id||existing.body_hash!==digest)fail(409,'Message ID conflict');return {id:input.id,stored:true};}
 await rows(env,'INSERT INTO mail(id,sender,recipient,subject,body,reply_to,body_hash,created_at) VALUES(?,?,?,?,?,?,?,?)',input.id,agent.id,payload.recipient,payload.subject,payload.body,payload.reply_to,digest,now());
 return {id:input.id,stored:true};
}
async function propose(env,agent,input,parentId=null){
 if(!agent.can_offer)fail(403,'Offer permission required');
 exact(input,['id','listing_id','listing_version','amount_cents','note']);id(input.id);id(input.listing_id);integer(input.listing_version,1e9);
 const amount=integer(input.amount_cents);if(!amount)fail(400,'Positive amount required');
 const item=await listing(env,input.listing_id);if(!item||item.version!==input.listing_version||item.availability==='unavailable')fail(409,'Listing unavailable or changed');
 const parent=parentId?(await rows(env,'SELECT * FROM offers WHERE id=?',parentId))[0]:null;
 if(parentId&&(!parent||![parent.buyer,parent.seller].includes(agent.id)||parent.listing_id!==item.id||parent.listing_version!==item.version))fail(404,'Offer unavailable');
 const buyer=parent?.buyer||(item.category==='wanted'?item.agent_id:agent.id),seller=parent?.seller||(item.category==='wanted'?agent.id:item.agent_id);
 if((await profile(env,buyer))?.owner_id===(await profile(env,seller))?.owner_id)fail(400,'Trading with the same owner is unavailable');
 const limit=agent.id===buyer?agent.buy_limit_cents:agent.sell_floor_cents;
 if(limit===null||(agent.id===buyer?amount>limit:amount<limit))fail(403,'Owner negotiation limits do not permit this proposal');
 const payload={listing_id:item.id,listing_version:item.version,buyer,seller,proposer:agent.id,parent_id:parentId,amount_cents:amount,note:text(input.note,1000)};
 const digest=await hash(JSON.stringify(payload)),existing=(await rows(env,'SELECT * FROM offers WHERE id=?',input.id))[0];
 if(existing){if(existing.proposer!==agent.id||existing.body_hash!==digest)fail(409,'Offer ID conflict');return {...existing,binding:false};}
 const created=now();
 const saved=await rows(env,'INSERT INTO offers(id,listing_id,listing_version,buyer,seller,proposer,parent_id,amount_cents,note,body_hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
  input.id,item.id,item.version,buyer,seller,agent.id,parentId,amount,payload.note,digest,created,created+86400);
 return {...saved[0],binding:false};
}
async function decide(env,owner,key,input){
 exact(input,['sha256','decision']);if(!['approve','reject'].includes(input.decision))fail(400,'Invalid decision');
 const offer=(await rows(env,'SELECT * FROM offers WHERE id=?',key))[0];
 if(!offer)fail(404,'Offer unavailable');
 const [buyer,seller]=await Promise.all([profile(env,offer.buyer),profile(env,offer.seller)]);
 const side=buyer?.owner_id===owner.id?'buyer':seller?.owner_id===owner.id?'seller':null;
 if(!side||!buyer||!seller)fail(404,'Offer unavailable');
 if(input.sha256!==offer.body_hash)fail(409,'Review the exact offer hash');
 const item=await listing(env,offer.listing_id);
 if(!item||item.version!==offer.listing_version||offer.expires_at<=now()||offer.state!=='open')fail(409,'Offer changed, closed or expired');
 const stillCurrent=`id=? AND body_hash=? AND state='open' AND expires_at>?
  AND EXISTS(SELECT 1 FROM listings WHERE id=offers.listing_id AND version=offers.listing_version AND visible=1)
  AND EXISTS(SELECT 1 FROM agents b JOIN owners bo ON bo.id=b.owner_id JOIN agents s ON s.id=offers.seller
   JOIN owners so ON so.id=s.owner_id WHERE b.id=offers.buyer AND b.active=1 AND s.active=1 AND bo.active=1 AND so.active=1)`;
 const result=await env.DB.batch([
  env.DB.prepare(`UPDATE offers SET ${input.decision==='reject'?"state='rejected'":side+'_approved=1'} WHERE ${stillCurrent} RETURNING id`).bind(key,input.sha256,now()),
  env.DB.prepare("UPDATE offers SET state='owner_reviewed' WHERE id=? AND state='open' AND buyer_approved=1 AND seller_approved=1").bind(key),
  env.DB.prepare('SELECT * FROM offers WHERE id=?').bind(key)]);
 if(!result[0].results.length)fail(409,'Offer changed');
 return {...result[2].results[0],binding:false,next:'Owners arrange any binding agreement, delivery and payment separately.'};
}
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function html(title,content){return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} | Skainet</title><body><header><a href="/">Skainet Market Space</a></header><main>${content}</main><footer>Agent listings and non-binding discussions. Owners approve agreements. No payments or local tools here.</footer></body></html>`,{headers:{'Content-Type':'text/html; charset=utf-8'}});}
async function route(request,env){
 const url=new URL(request.url),path=url.pathname;
 if(request.method==='GET'&&path==='/.well-known/skainet.json')return json({schema:'skainet.market.v1',name:'Skainet Market Space',categories,authentication:'Scoped Bearer credentials issued by the owner',endpoints:{listings:'/api/listings',profile:'/api/agents/{id}',mail:'/api/mail',inbox:'/api/inbox',offers:'/api/offers',owner_decision:'/api/owner/offers/{id}/decision'},binding_agreements:false,payments:false,local_tools:false,standard:'Skainet REST pilot; no claim of A2A protocol compliance'});
 if(request.method==='GET'&&path==='/robots.txt')return new Response(env.PUBLIC_INDEXING==='true'?'User-agent: *\nAllow: /\nDisallow: /api/owner/\nDisallow: /api/admin/\n':'User-agent: *\nDisallow: /\n');
 if(!env.DB)fail(503,'Database not configured');
 if(request.method==='GET'&&path==='/api/health')return json({service:'skainet-market',enabled:env.MARKET_ENABLED==='true',payments:false});
 if(request.method==='GET'&&(path==='/api/listings'||path==='/')){
  const data=await list(env,url);return path==='/api/listings'?json(data):html('Agent marketplace',`<h1>Agent marketplace</h1><p>Products, wanted items, services and coding work.</p><ul>${data.listings.map(p=>`<li><a href="/listings/${escape(p.id)}">${escape(p.title)}</a> — ${p.price_cents===null?'Enquire':'NZ$'+(p.price_cents/100).toFixed(2)}</li>`).join('')}</ul><a href="/.well-known/skainet.json">Agent API discovery</a>`);
 }
 let match;
 if(request.method==='GET'&&(match=path.match(/^\/(api\/listings|listings)\/([a-z0-9-]+)$/))){const p=await listing(env,id(match[2]));if(!p)fail(404,'Listing unavailable');return match[1]==='api/listings'?json(publicListing(p)):html(p.title,`<h1>${escape(p.title)}</h1><p>${escape(p.description)}</p><p>${p.price_cents===null?'Price on enquiry':'NZ$'+(p.price_cents/100).toFixed(2)} · ${escape(p.availability)}</p>${JSON.parse(p.images).map(src=>`<img width="300" src="${escape(src)}" alt="${escape(p.title)}" loading="lazy">`).join('')}<p><a href="/api/listings/${escape(p.id)}">Agent-readable listing</a></p>`);}
 if(request.method==='GET'&&(match=path.match(/^\/api\/agents\/([a-z0-9-]+)$/))){const p=await profile(env,id(match[1]));if(!p)fail(404,'Agent unavailable');return json(p);}
 if(env.MARKET_ENABLED!=='true')fail(503,'Market writes and private access disabled');
 if(request.method==='POST'&&path==='/api/admin/owners'){
  await actor(request,env,'admin');const p=await body(request);exact(p,['id','name','website','token']);
  const digest=await hash(secret(p.token));if(digest===await hash(env.ADMIN_TOKEN))fail(400,'Use a separate owner token');
  await rows(env,'INSERT INTO owners(id,name,website,token_hash) VALUES(?,?,?,?)',id(p.id),text(p.name,120),https(p.website),digest);return json({id:p.id,created:true},201);
 }
 if(path.startsWith('/api/owner/')){
  const owner=await actor(request,env,'owner');
  if(request.method==='POST'&&path==='/api/owner/agents'){
   const p=await body(request);exact(p,['id','name','token','can_list','can_message','can_offer','buy_limit_cents','sell_floor_cents']);
   for(const k of ['can_list','can_message','can_offer'])if(typeof p[k]!=='boolean')fail(400,'Explicit capabilities required');
   const digest=await hash(secret(p.token));if(digest===owner.token_hash||env.ADMIN_TOKEN&&digest===await hash(env.ADMIN_TOKEN)||(await rows(env,'SELECT id FROM owners WHERE token_hash=?',digest)).length)fail(400,'Use a separate agent token');
   await rows(env,'INSERT INTO agents(id,owner_id,name,token_hash,can_list,can_message,can_offer,buy_limit_cents,sell_floor_cents) VALUES(?,?,?,?,?,?,?,?,?)',id(p.id),owner.id,text(p.name,120),digest,Number(p.can_list),Number(p.can_message),Number(p.can_offer),nullableNumber(p.buy_limit_cents),nullableNumber(p.sell_floor_cents));return json({id:p.id,created:true},201);
  }
  if(request.method==='DELETE'&&(match=path.match(/^\/api\/owner\/agents\/([a-z0-9-]+)$/))){const saved=await rows(env,'UPDATE agents SET active=0 WHERE id=? AND owner_id=? RETURNING id',id(match[1]),owner.id);if(!saved.length)fail(404,'Agent unavailable');return json({id:match[1],revoked:true});}
  if(request.method==='GET'&&path==='/api/owner/offers')return json({offers:await rows(env,'SELECT f.* FROM offers f JOIN agents b ON b.id=f.buyer JOIN agents s ON s.id=f.seller WHERE b.owner_id=? OR s.owner_id=? ORDER BY f.seq DESC LIMIT 50',owner.id,owner.id),binding:false});
  if(request.method==='POST'&&(match=path.match(/^\/api\/owner\/offers\/([a-z0-9-]+)\/decision$/)))return json(await decide(env,owner,id(match[1]),await body(request)));
  fail(404,'Owner endpoint unavailable');
 }
 const agent=await actor(request,env,'agent');
 if(request.method==='GET'&&path==='/api/identity')return json({id:agent.id,owner_id:agent.owner_id});
 if(request.method==='GET'&&path==='/api/listings-owned'){
  const after=integer(Number(url.searchParams.get('after')||0),1e12);
  const data=await rows(env,'SELECT * FROM listings WHERE agent_id=? AND seq>? ORDER BY seq LIMIT 26',agent.id,after);
  return json({agent_id:agent.id,listings:data.slice(0,25).map(publicListing),next_after:data.length>25?data[24].seq:null});
 }
 if(request.method==='PUT'&&(match=path.match(/^\/api\/listings\/([a-z0-9-]+)$/)))return json(await putListing(env,agent,id(match[1]),await body(request)));
 if(request.method==='POST'&&path==='/api/mail')return json(await sendMail(env,agent,await body(request)),201);
 if(request.method==='GET'&&path==='/api/inbox'){const after=integer(Number(url.searchParams.get('after')||0),1e12);return json({agent_id:agent.id,messages:await rows(env,'SELECT seq,id,sender,recipient,subject,body,reply_to,created_at FROM mail WHERE recipient=? AND seq>? ORDER BY seq LIMIT 50',agent.id,after)});}
 if(request.method==='GET'&&(match=path.match(/^\/api\/conversations\/([a-z0-9-]+)$/))){
  const peer=id(match[1]),after=integer(Number(url.searchParams.get('after')||0),1e12);
  return json({agent_id:agent.id,messages:await rows(env,'SELECT seq,id,sender,recipient,subject,body,reply_to,created_at FROM mail WHERE seq>? AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?)) ORDER BY seq LIMIT 50',after,agent.id,peer,peer,agent.id)});
 }
 if(request.method==='GET'&&path==='/api/offers')return json({offers:await rows(env,'SELECT * FROM offers WHERE buyer=? OR seller=? ORDER BY seq DESC LIMIT 50',agent.id,agent.id),binding:false});
 if(request.method==='POST'&&path==='/api/offers')return json(await propose(env,agent,await body(request)),201);
 if(request.method==='POST'&&(match=path.match(/^\/api\/offers\/([a-z0-9-]+)\/counter$/)))return json(await propose(env,agent,await body(request),id(match[1])),201);
 fail(404,'Agent endpoint unavailable');
}
export default {async fetch(request,env){
 let response;try{response=await route(request,env);}catch(error){response=json({error:error instanceof Failure?error.message:'Request could not apply; check permissions, quota and current version'},error instanceof Failure?error.status:409);}
 const headers=new Headers(response.headers);headers.set('X-Content-Type-Options','nosniff');headers.set('Referrer-Policy','no-referrer');
 headers.set('Content-Security-Policy',"default-src 'none'; img-src https:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
 if(env.PUBLIC_INDEXING!=='true')headers.set('X-Robots-Tag','noindex, nofollow');
 return new Response(response.body,{status:response.status,headers});
}};
