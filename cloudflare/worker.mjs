const CATEGORIES = new Set(['conjuntos','soutias','calcinhas','pijamas','cama','camisas','cuecas','meias']);
const PRODUCT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SIZE = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,19}$/u;
const PHOTO_ID = /^[a-f0-9]{32}$/;
const PHOTO_MAX = 1_000_000;
const baseHeaders = {'X-Content-Type-Options':'nosniff', 'Cache-Control':'no-store'};
const json = (body, status=200) => Response.json(body,{status,headers:baseHeaders});
const error = (message,status) => json({error:message},status);
const SELECT = 'SELECT id, category, name, description, image_url, price_cents, size_stock, active, is_demo, created_at, updated_at FROM products';
const publicProduct = (row) => {
  const {price_cents, size_stock, active, is_demo, ...rest}=row;
  return {...rest, price:price_cents/100, size_stock:JSON.parse(size_stock), active:Boolean(active),is_demo:Boolean(is_demo)};
};
const isProductId = (value) => typeof value === 'string' && value.length <= 120 && PRODUCT_ID.test(value);
const validImage = (value) => typeof value === 'string' && (/^(?:\/?images\/[a-z0-9_-]+\.(?:jpg|jpeg|png|webp)|\/api\/photos\/[a-f0-9]{32})$/i.test(value));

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
  return (await result.json()).some(row=>row.user_id===user.id) ? 200 : 403;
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

async function route(req,env) {
  const url=new URL(req.url), path=url.pathname, method=req.method;
  if (path==='/api/products' && method==='GET') {
    const {results}=await env.DB.prepare(SELECT+' WHERE active = 1 ORDER BY created_at,rowid').all();
    return json({products:results.map(publicProduct)});
  }
  if (path.startsWith('/api/photos/') && ['GET','HEAD'].includes(method)) {
    const id=path.split('/').at(-1);
    if (!PHOTO_ID.test(id)) return error('Foto não encontrada.',404);
    const photo=await env.DB.prepare('SELECT content_type,byte_length FROM photos WHERE id=?').bind(id).first();
    if (!photo) return error('Foto não encontrada.',404);
    const h={'Content-Type':photo.content_type,'Content-Length':String(photo.byte_length),
      'Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'};
    if (method==='HEAD') return new Response(null,{headers:h});
    const {results}=await env.DB.prepare('SELECT bytes FROM photo_chunks WHERE photo_id=? ORDER BY position').bind(id).all();
    const bytes=new Uint8Array(photo.byte_length); let offset=0;
    for(const row of results) {const chunk=new Uint8Array(row.bytes);bytes.set(chunk,offset);offset+=chunk.length;}
    if(offset!==photo.byte_length) return error('Foto indisponível.',503);
    return new Response(bytes,{headers:h});
  }
  if (path.startsWith('/api/admin/')) {
    if (method!=='GET' && req.headers.get('Origin')!==url.origin) return error('Origem não autorizada.',403);
    const status=await managerStatus(req,env);
    if (status!==200) return error(status===401?'Entre para acessar o painel.':
      status===403?'Esta conta não está autorizada a gerenciar a loja.':'Não foi possível conferir o acesso.',status);
    if (path==='/api/admin/products' && method==='GET') {
      const {results}=await env.DB.prepare(SELECT+' ORDER BY created_at,rowid').all();
      return json({products:results.map(publicProduct)});
    }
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
      const time=new Date().toISOString();
      await env.DB.prepare(`INSERT INTO products (id,category,name,description,image_url,price_cents,size_stock,active,is_demo,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(id) DO UPDATE SET category=excluded.category,name=excluded.name,
        description=excluded.description,image_url=excluded.image_url,price_cents=excluded.price_cents,
        size_stock=excluded.size_stock,active=excluded.active,is_demo=0,updated_at=excluded.updated_at`)
        .bind(id,p.category,p.name.trim(),p.description.trim(),p.image_url,Math.round(p.price*100),
          JSON.stringify(p.size_stock),+p.active,time,time).run();
      return json({ok:true});
    }
    if (method==='POST' && action==='sold') {
      const p=await readJson(req);
      if (!p || typeof p.size!=='string' || !SIZE.test(p.size)) return error('Tamanho inválido.',400);
      const jpath='$.'+JSON.stringify(p.size);
      const r=await env.DB.prepare(`UPDATE products SET size_stock=json_set(size_stock,?1,CAST(json_extract(size_stock,?1) AS INTEGER)-1),
        updated_at=?2 WHERE id=?3 AND CAST(json_extract(size_stock,?1) AS INTEGER)>0`)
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
