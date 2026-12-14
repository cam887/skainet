// Public catalogue -> Skainet snapshot. No private Knowledge Bank or order access.
import {hash} from './worker.mjs';
const tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
function origin(value,service){
 const u=new URL(value);
 const pattern=service==='gumlite'?/^(?:www\.)?gumlite\.nz$|^gumlite-storefront\.[a-z0-9-]+\.workers\.dev$/:/^(?:www\.)?skainet\.nz$|^skainet-market\.[a-z0-9-]+\.workers\.dev$/;
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||u.pathname!=='/'||!pattern.test(u.hostname))throw Error('Use the approved '+service+' HTTPS origin');
 return u.origin;
}
async function readJSON(response){
 if(!response.ok)throw Error('Remote request returned HTTP '+response.status);
 const reader=response.body?.getReader();if(!reader)throw Error('Missing JSON response');
 let size=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>262144)throw Error('Response exceeds 256 KiB');chunks.push(value);}}finally{await reader.cancel();}
 const buffer=new Uint8Array(size);let at=0;for(const c of chunks){buffer.set(c,at);at+=c.length;}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));
}
export async function catalogueListings(feed,observedAt=Math.floor(Date.now()/1000)){
 if(!feed||feed.schema!=='gumlite.catalogue.v1'||feed.currency!=='NZD'||!Array.isArray(feed.products)||feed.products.length>200)throw Error('Unsupported catalogue');
 const site=origin(feed.url,'gumlite'),{catalogue_sha256,...payload}=feed;
 if(await hash(JSON.stringify(payload))!==catalogue_sha256)throw Error('Catalogue checksum mismatch');
 const seen=new Set();
 return Promise.all(feed.products.map(async p=>{
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.id)||p.id.length>90||seen.has(p.id))throw Error('Invalid or duplicate product ID');seen.add(p.id);
  if(!['enquiry','preorder','in_stock'].includes(p.sale_mode))throw Error('Invalid product availability');
  const productUrl=new URL(p.url);
  if(productUrl.origin!==site||!/^\/products\/[a-z0-9-]+$/.test(productUrl.pathname)||productUrl.search||productUrl.hash)throw Error('Unexpected product URL');
  if(!Array.isArray(p.images)||p.images.length>8)throw Error('Invalid product images');
  const images=p.images.map(i=>{const u=new URL(i.src);if(u.origin!==site||!/^\/(?:images|media)\/[a-zA-Z0-9._/-]+$/.test(u.pathname)||u.search||u.hash)throw Error('Unexpected image URL');return u.href;});
  const count=p.sale_mode==='in_stock'?p.stock_available:null;
  if(count!==null&&(!Number.isSafeInteger(count)||count<0))throw Error('Invalid stock quantity');
  // A shared pre-sale allocation is not physical stock. Preserve the group; never sum it.
  let description=p.description;
  if(typeof description!=='string')throw Error('Invalid product description');
  if(p.lead_time)description+='\n'+p.lead_time;
  description+='\nCheck the source shop for current availability and checkout.';
  if(p.offer_group)description+=' Pre-sale allocation is shared across variants.';
  if(description.length>6000)throw Error('Description exceeds market limit');
  return {id:p.id.length<=82?'gumlite-'+p.id:'gumlite-'+p.id.slice(0,64)+'-'+(await hash(p.id)).slice(0,12),
   category:'selling',title:p.name,description,price_cents:p.price_cents,currency:'NZD',
   availability:p.sale_mode==='enquiry'?'enquiry':p.sale_mode==='preorder'?(p.preorder_allocation_remaining===0?'unavailable':'preorder'):(count>0?'available':'unavailable'),
   quantity:count,images,source_url:productUrl.href,source_sha256:catalogue_sha256,observed_at:observedAt,
   allocation_group:p.offer_group??null,visible:true};
 }));
}
export function marketClient(site,token,transport=fetch){
 const base=origin(site,'skainet');if(!tokenPattern.test(token||''))throw Error('Missing scoped Skainet token');
 return async function request(method,path,input){
  if(!['GET','POST','PUT','DELETE'].includes(method)||!/^\/api\/[a-z0-9/?=&_-]+$/.test(path)||path.includes('..')||path.startsWith('//'))throw Error('Invalid market request');
  const response=await transport(base+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+token,...(input!==undefined?{'Content-Type':'application/json'}:{})},
   ...(input!==undefined?{body:JSON.stringify(input)}:{})});
  return readJSON(response);
 };
}
export async function syncGumLite({marketUrl,token,gumliteUrl,apply=false,transport=fetch}){
 const source=origin(gumliteUrl,'gumlite');
 const feed=await readJSON(await transport(source+'/api/catalogue',{redirect:'error',signal:AbortSignal.timeout(15000)}));
 if(feed.url!==source)throw Error('Catalogue origin differs from requested source');
 const listings=await catalogueListings(feed),report={source_sha256:feed.catalogue_sha256,count:listings.length,applied:false,results:[]};
 if(!apply)return {...report,listings};
 const request=marketClient(marketUrl,token,transport),owned=new Map();let after=0;
 for(let page=0;page<8;page++){
  const data=await request('GET','/api/listings-owned?after='+after);
  if(!Array.isArray(data.listings)||data.listings.length>25)throw Error('Unexpected own-listing response');
  for(const item of data.listings){if(item.agent_id!==data.agent_id)throw Error('Listing ownership mismatch');owned.set(item.id,item);}
  if(data.next_after===null){after=null;break;}
  if(!Number.isSafeInteger(data.next_after)||data.next_after<=after)throw Error('Invalid listing cursor');after=data.next_after;
 }
 if(after!==null)throw Error('Own-listing limit exceeded');
 // A matching ID alone is not evidence this client owns an import. Validate
 // every existing destination before writing even the first product.
 const imported=row=>row.id.startsWith('gumlite-')&&row.source_url?.startsWith(source+'/products/')&&
  /^[0-9a-f]{64}$/.test(row.source_sha256||'');
 const fields=['category','title','description','price_cents','currency','availability','quantity','images','source_url','allocation_group'];
 for(const item of listings){
  const current=owned.get(item.id);
  if(current&&!imported(current))throw Error('GumLite ID already used by a different source. Review before applying.');
 }
 // A catalogue digest changes for unrelated products too. Preserve listing
 // versions (and offers tied to them) when the projected fields are unchanged.
 for(const item of listings){
  const current=owned.get(item.id);owned.delete(item.id);
  const {id,...content}=item;
  if(current?.visible&&fields.every(k=>JSON.stringify(current[k])===JSON.stringify(item[k]))){
   report.results.push({id,version:current.version,status:'unchanged'});continue;
  }
  const saved=await request('PUT','/api/listings/'+id,{...content,base_version:current?.version||0});
  report.results.push({id:saved.id,version:saved.version,status:'published'});
 }
 // Withdraw this source's removed products, preserving unrelated agent listings.
 for(const [id,current] of owned){
  if(!imported(current)||!current.visible)continue;
  const content=Object.fromEntries([...fields,'source_sha256','observed_at'].map(k=>[k,current[k]]));
  const saved=await request('PUT','/api/listings/'+id,{...content,visible:false,base_version:current.version});
  report.results.push({id:saved.id,version:saved.version,status:'withdrawn'});
 }
 return {...report,applied:true};
}
