const CATEGORIES = new Set(['conjuntos','soutias','calcinhas','pijamas','cama','camisas','cuecas','meias']);
const PRODUCT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SIZE = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,19}$/u;
const PHOTO_ID = /^[a-f0-9]{32}$/;
const PHOTO_MAX = 1_000_000;
const baseHeaders = {'X-Content-Type-Options':'nosniff', 'Cache-Control':'no-store'};
const json = (body, status=200) => Response.json(body,{status,headers:baseHeaders});
const error = (message,status) => json({error:message},status);
const SELECT = 'SELECT id, category, name, description, image_url, price_cents, size_stock, active, is_demo, created_at, updated_at, revision FROM products';
const viewProduct = (row, admin=false) => {
  const {price_cents, size_stock, active, is_demo, revision, ...rest}=row;
  return {...rest, ...(admin?{revision}:{}), price:price_cents/100, size_stock:JSON.parse(size_stock), active:Boolean(active),is_demo:Boolean(is_demo)};
};
const isProductId = (value) => typeof value === 'string' && value.length <= 120 && PRODUCT_ID.test(value);
const validImage = (value) => typeof value === 'string' && (/^(?:\/?images\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp)|\/api\/photos\/[a-f0-9]{32})$/i.test(value));

function hasAal2(authorization,userId){
  try{
    const claim=authorization.slice(7).split('.')[1].replaceAll('-','+').replaceAll('_','/');
    const payload=JSON.parse(atob(claim));
    return payload.sub===userId && payload.aal==='aal2';
  }catch{return false}
}

async function managerStatus(req, env) {
  const authorization=req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return 401;
  if (!env.AUTH_URL || !env.AUTH_PUBLISHABLE_KEY) return 503;
  const options={headers:{authorization,apikey:env.AUTH_PUBLISHABLE_KEY},redirect:'error',signal:AbortSignal.timeout(5000)};
  const check=await fetch(new URL('/auth/v1/user',env.AUTH_URL),options);
  if (check.status===401 || check.status===403) return 401;
  if (!check.ok) return 503;
  const user=await check.json();
  if (!/^[a-f\d-]{36}$/i.test(user.id??'')) return 401;
  // Preserve the existing manager allowlist; do not grant access to every authenticated user.
  const url=new URL('/rest/v1/store_managers',env.AUTH_URL);
  url.searchParams.set('select','user_id');
  url.searchParams.set('user_id','eq.'+user.id);
  url.searchParams.set('limit','1');
  const result=await fetch(url,options);
  if (!result.ok) return result.status===403 ? 403 : 503;
  if(!(await result.json()).some(row=>row.user_id===user.id))return 403;
  const requiresMfa=env.REQUIRE_MANAGER_MFA==='true'||user.factors?.some(f=>f.status==='verified');
  // The exact Bearer token was verified by the issuer's /user API above.
  if(requiresMfa && !hasAal2(authorization,user.id))return 428;
  return 200;
}

async function readBody(req, max) {
  const declared=Number(req.headers.get('Content-Length') || 0);
  if (declared>max) throw new RangeError('Limite de tamanho excedido.');
  const reader=req.body?.getReader();
  if (!reader) return new Uint8Array();
  const blocks=[]; let length=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    length+=value.length;
    if (length>max) {await reader.cancel(); throw new RangeError('Limite de tamanho excedido.');}
    blocks.push(value);
  }
  const bytes=new Uint8Array(length); let offset=0;
  for (const block of blocks) {bytes.set(block,offset); offset+=block.length;}
  return bytes;
}
const readJson=async (req)=>JSON.parse(new TextDecoder().decode(await readBody(req,16_384)));

function checkProduct(p, id) {
  if (!p || p.id!==id || !CATEGORIES.has(p.category) || typeof p.name!=='string' ||
      !p.name.trim() || p.name.length>80 || typeof p.description!=='string' ||
      p.description.length>240 || !validImage(p.image_url) ||
      typeof p.price!=='number' || !Number.isFinite(p.price) || p.price<0 || p.price>99999999.99 ||
      Math.abs(p.price*100-Math.round(p.price*100))>0.00001 || typeof p.active!=='boolean') return false;
  if (!p.size_stock || typeof p.size_stock!=='object' || Array.isArray(p.size_stock)) return false;
  const sizes=Object.entries(p.size_stock);
  return sizes.length>0 && sizes.length<=30 && sizes.every(([size,qty])=>SIZE.test(size) &&
    !['constructor','__proto__','prototype'].includes(size) && Number.isInteger(qty) && qty>=0 && qty<=99999);
}

const signature=(b,mime)=>(
  mime==='image/jpeg' ? b.length>=4 && b[0]===255 && b[1]===216 && b[2]===255 :
  mime==='image/png' ? b.length>=8 && [137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v) :
  mime==='image/webp' ? b.length>=16 && new TextDecoder().decode(b.slice(0,4))==='RIFF' &&
    new TextDecoder().decode(b.slice(8,12))==='WEBP' : false
);

async function uploadPhoto(req,env) {
  const mime=req.headers.get('Content-Type')?.split(';')[0]??'';
  const bytes=await readBody(req,PHOTO_MAX);
  if (!signature(bytes,mime)) return error('Envie uma foto JPG, PNG ou WebP válida, de até 1 MB.',415);
  const id=crypto.randomUUID().replaceAll('-','');
  const statements=[env.DB.prepare('INSERT INTO photos (id,content_type,byte_length) VALUES (?,?,?)').bind(id,mime,bytes.length)];
  for (let i=0;i<bytes.length;i+=49152) {
    statements.push(env.DB.prepare('INSERT INTO photo_chunks (photo_id,position,bytes) VALUES (?,?,?)').bind(id,i/49152,bytes.slice(i,i+49152).buffer));
  }
  await env.DB.batch(statements);
  return json({image_url:'/api/photos/'+id},201);
}

const ORDER_ID=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const SHIPPING_CENTS=1500;
const STOCK_ERROR=/stock_or_price_changed|stock_conflict|order_expired_or_empty/i;
const orderColumns='id, status, shipping_cents, subtotal_cents, created_at, updated_at, expires_at';
const requestedSize=(x)=>typeof x==='string'&&SIZE.test(x)&&!['constructor','__proto__','prototype'].includes(x);
const centsProduct=(a,b)=>a*b;

function normalizeOrderItems(value) {
  if(!Array.isArray(value)||!value.length||value.length>20)return null;
  const rows=new Map();
  for(const item of value) {
    if(!item||!isProductId(item.id)||!requestedSize(item.size)||!Number.isInteger(item.qty)||item.qty<1||item.qty>99)return null;
    // SIZE and PRODUCT_ID reject separators, so the key is unambiguous.
    const key=item.id+'|'+item.size;
    const quantity=(rows.get(key)?.qty||0)+item.qty;
    if(quantity>99)return null;
    rows.set(key,{id:item.id,size:item.size,qty:quantity});
  }
  return [...rows.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,item])=>item);
}

async function findOrder(env,id) {
  const entry=await env.DB.prepare('SELECT '+orderColumns+',items_key FROM orders WHERE id=?').bind(id).first();
  if(!entry)return null;
  const {results}=await env.DB.prepare('SELECT product_id AS id,size,quantity AS qty,unit_cents,name,image_url,is_demo FROM order_items WHERE order_id=? ORDER BY product_id,size').bind(id).all();
  const {items_key,...order}=entry;
  return {key:items_key,order:{...order,items:results}};
}

async function registerOrder(req,env) {
  const url=new URL(req.url);
  if(req.headers.get('Origin')!==url.origin)return error('Origem não autorizada.',403);
  if(req.headers.get('Content-Type')?.split(';')[0]!=='application/json')return error('Envie o pedido em JSON.',415);
  if(!env.ORDER_RATE)return error('O registro do pedido está indisponível.',503);
  const rate=await env.ORDER_RATE.limit({key:req.headers.get('CF-Connecting-IP')||'anonymous'});
  if(!rate.success)return error('Muitas tentativas. Aguarde um minuto.',429);
  const p=await readJson(req);
  const items=normalizeOrderItems(p?.items);
  if(!items||typeof p.id!=='string'||!ORDER_ID.test(p.id))return error('Confira os itens da sacola.',400);
  const id=p.id.toLowerCase(), key=JSON.stringify(items), now=new Date();
  const reuse=(existing)=>{
    if(existing.key!==key || existing.order.status!=='pending' || existing.order.expires_at<=now.toISOString())
      return error('Este pedido já foi encerrado ou não corresponde à sacola.',409);
    return json({order:existing.order});
  };
  let existing=await findOrder(env,id);
  if(existing)return reuse(existing);

  const ids=[...new Set(items.map(item=>item.id))];
  const {results}=await env.DB.prepare(SELECT+' WHERE active=1 AND id IN ('+ids.map(()=>'?').join(',')+')').bind(...ids).all();
  const available=new Map(results.map(row=>[row.id,{...row,stock:JSON.parse(row.size_stock)}]));
  let subtotal=0;
  for(const i of items) {
    const row=available.get(i.id);
    if(!row||!Object.hasOwn(row.stock,i.size)||row.stock[i.size]<i.qty)
      return error('O estoque mudou. Confira os itens e tente novamente.',409);
    subtotal+=centsProduct(row.price_cents,i.qty);
  }
  const timestamp=now.toISOString(), expires=new Date(now.getTime()+86_400_000).toISOString();
  const inserts=[env.DB.prepare('INSERT INTO orders (id,items_key,shipping_cents,subtotal_cents,created_at,updated_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id,key,SHIPPING_CENTS,subtotal,timestamp,timestamp,expires)];
  for(const i of items) {
    const row=available.get(i.id);
    inserts.push(env.DB.prepare('INSERT INTO order_items (order_id,product_id,size,quantity,unit_cents,name,image_url,is_demo) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id,i.id,i.size,i.qty,row.price_cents,row.name,row.image_url,row.is_demo));
  }
  try{await env.DB.batch(inserts)}catch(e){
    existing=await findOrder(env,id);
    if(existing)return reuse(existing);
    if(STOCK_ERROR.test(String(e)))return error('Preço ou estoque mudou. Confira a sacola.',409);
    throw e;
  }
  return json({order:(await findOrder(env,id)).order},201);
}

async function updateOrder(req,env,id) {
  const p=await readJson(req);
  if(!p||!['confirmed','cancelled'].includes(p.status))return error('Ação de pedido inválida.',400);
  try{
    const result=await env.DB.prepare("UPDATE orders SET status=?, updated_at=? WHERE id=? AND status='pending'")
      .bind(p.status,new Date().toISOString(),id).run();
    if(result.meta.changes)return json({ok:true,status:p.status});
  }catch(e){
    if(STOCK_ERROR.test(String(e)))return error('Estoque insuficiente ou pedido expirado. Nada foi baixado.',409);
    throw e;
  }
  const found=await env.DB.prepare('SELECT status FROM orders WHERE id=?').bind(id).first();
  if(!found)return error('Pedido não encontrado.',404);
  return found.status===p.status?json({ok:true,status:p.status}):error('O pedido já foi encerrado.',409);
}

async function adminOrders(env) {
  const now=new Date().toISOString();
  const {results}=await env.DB.prepare("SELECT "+orderColumns+" FROM orders WHERE (status='pending' AND expires_at>?) OR (status<>'pending' AND updated_at>?) ORDER BY created_at DESC LIMIT 40")
    .bind(now,new Date(Date.now()-7*86_400_000).toISOString()).all();
  const ids=results.map(row=>row.id);
  if(!ids.length)return json({orders:[]});
  const items=(await env.DB.prepare('SELECT order_id,product_id AS id,size,quantity AS qty,unit_cents,name,is_demo FROM order_items WHERE order_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY product_id,size').bind(...ids).all()).results;
  const map=new Map(ids.map(id=>[id,[]]));
  for(const {order_id,...item} of items)map.get(order_id)?.push(item);
  return json({orders:results.map(o=>({...o,items:map.get(o.id)}))});
}

async function readPhoto(req,env,admin){
  const method=req.method,path=new URL(req.url).pathname;
    const id=path.split('/').at(-1);
    if (!PHOTO_ID.test(id)) return error('Foto não encontrada.',404);
    if(!admin && !(await env.DB.prepare("SELECT 1 FROM products WHERE active=1 AND image_url=? LIMIT 1").bind('/api/photos/'+id).first())) return error('Foto não encontrada.',404);
    const photo=await env.DB.prepare('SELECT content_type,byte_length FROM photos WHERE id=?').bind(id).first();
    if (!photo) return error('Foto não encontrada.',404);
    const h={'Content-Type':photo.content_type,'Content-Length':String(photo.byte_length),
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    if (method==='HEAD') return new Response(null,{headers:h});
    const {results}=await env.DB.prepare('SELECT bytes FROM photo_chunks WHERE photo_id=? ORDER BY position').bind(id).all();
    const bytes=new Uint8Array(photo.byte_length); let offset=0;
    for(const row of results) {const chunk=new Uint8Array(row.bytes);bytes.set(chunk,offset);offset+=chunk.length;}
    if(offset!==photo.byte_length) return error('Foto indisponível.',503);
    return new Response(bytes,{headers:h});
}

async function route(req,env) {
  const url=new URL(req.url), path=url.pathname, method=req.method;
  if (path==='/api/products' && method==='GET') {
    const {results}=await env.DB.prepare(SELECT+' WHERE active = 1 ORDER BY created_at,rowid').all();
    return json({products:results.map(row=>viewProduct(row))});
  }
  if (path==='/api/orders'&&method==='POST') return registerOrder(req,env);
  if (path.startsWith('/api/photos/') && ['GET','HEAD'].includes(method)) return readPhoto(req,env,false);
  if (path.startsWith('/api/admin/')) {
    if (method!=='GET' && req.headers.get('Origin')!==url.origin) return error('Origem não autorizada.',403);
    const status=await managerStatus(req,env);
    if (status!==200) return error(status===401?'Entre para acessar o painel.':
      status===403?'Esta conta não está autorizada a gerenciar a loja.':
      status===428?'Confirme o segundo fator para acessar o painel.':'Não foi possível conferir o acesso.',status);
    if(path==='/api/admin/access'&&method==='GET')return json({ok:true});
    if (path==='/api/admin/products' && method==='GET') {
      const {results}=await env.DB.prepare(SELECT+' ORDER BY created_at,rowid').all();
      return json({products:results.map(row=>viewProduct(row,true))});
    }
    if(path==='/api/admin/orders'&&method==='GET')return adminOrders(env);
    const orderPath=/^\/api\/admin\/orders\/([a-f0-9-]+)$/.exec(path);
    if(orderPath&&method==='PATCH'&&ORDER_ID.test(orderPath[1]))return updateOrder(req,env,orderPath[1]);
    if(path.startsWith('/api/admin/photos/')&&method==='GET')return readPhoto(req,env,true);
    if (path==='/api/admin/photos' && method==='POST') return uploadPhoto(req,env);
    const [, , , collection, id, action, ...extra]=path.split('/');
    if (collection!=='products' || !isProductId(id) || extra.length) return error('Rota não encontrada.',404);
    if (method==='PUT' && action===undefined) {
      const p=await readJson(req);
      if (!checkProduct(p,id)) return error('Confira os dados do produto, o preço e o estoque.',400);
      if (p.image_url.startsWith('/api/photos/') &&
          !(await env.DB.prepare('SELECT id FROM photos WHERE id=?').bind(p.image_url.split('/').at(-1)).first())) return error('Foto não encontrada.',400);
      if (!p.image_url.startsWith('/api/photos/') &&
          !(await env.ASSETS.fetch(new Request(new URL('/'+p.image_url.replace(/^\//,''),req.url),{method:'HEAD'}))).ok) return error('Foto não encontrada.',400);
      const time=new Date().toISOString(), fields=[p.category,p.name.trim(),p.description.trim(),p.image_url,
        Math.round(p.price*100),JSON.stringify(p.size_stock),+p.active];
      let result;
      if(p.revision===null||p.revision===undefined) {
        result=await env.DB.prepare(`INSERT INTO products (category,name,description,image_url,price_cents,size_stock,active,is_demo,created_at,updated_at,id)
          VALUES (?,?,?,?,?,?,?,0,?,?,?) ON CONFLICT(id) DO NOTHING`).bind(...fields,time,time,id).run();
      } else {
        if(!Number.isSafeInteger(p.revision)||p.revision<0)return error('Versão do estoque inválida.',400);
        result=await env.DB.prepare(`UPDATE products SET category=?,name=?,description=?,image_url=?,
           price_cents=?,size_stock=?,active=?,is_demo=0,updated_at=?,revision=revision+1 WHERE id=? AND revision=?`)
          .bind(...fields,time,id,p.revision).run();
      }
      if(!result.meta.changes)return error('O produto já existe ou foi alterado. Recarregue o estoque e tente novamente.',409);
      return json({ok:true});
    }
    if (method==='POST' && action==='sold') {
      const p=await readJson(req);
      if (!p || typeof p.size!=='string' || !SIZE.test(p.size)) return error('Tamanho inválido.',400);
      const jpath='$.'+JSON.stringify(p.size);
      const r=await env.DB.prepare(`UPDATE products SET size_stock=json_set(size_stock,?1,CAST(json_extract(size_stock,?1) AS INTEGER)-1),
        updated_at=?2,revision=revision+1 WHERE id=?3 AND CAST(json_extract(size_stock,?1) AS INTEGER)>0`)
        .bind(jpath,new Date().toISOString(),id).run();
      return r.meta.changes ? json({ok:true}) : error('Este tamanho está esgotado ou não existe.',409);
    }
  }
  return error('Rota não encontrada.',404);
}

export default {
  async fetch(req,env) {
    const path=new URL(req.url).pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {return await route(req,env);}
    catch(e) {
      if (e instanceof RangeError) return error('Arquivo ou conteúdo grande demais.',413);
      if (e instanceof SyntaxError) return error('Conteúdo inválido.',400);
      console.error('Secret Glow API error:',e?.name);
      return error('O serviço está indisponível. Tente novamente em instantes.',503);
    }
  }
};
