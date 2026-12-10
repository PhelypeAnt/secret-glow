import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {generateKeyPairSync,sign} from 'node:crypto';
import worker from './worker.mjs';

const origin='https://test.example';
const manager='manager@example.test';
const issuer='https://fixture-secret-glow.cloudflareaccess.com', audience='fixture-valid-audience';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256'};
const enc=(x)=>Buffer.from(JSON.stringify(x)).toString('base64url');
function session(overrides={}) {
  const {now=Math.floor(Date.now()/1000),...extra}=overrides;
  const text=enc({alg:'RS256',kid:'fixture'})+'.'+enc({iss:issuer,aud:[audience],email:manager,iat:now,exp:now+3600,...extra});
  return text+'.'+sign('RSA-SHA256',Buffer.from(text),privateKey).toString('base64url');
}
function useAccess(t) {
  const old=globalThis.fetch;
  globalThis.fetch=async (url, options)=>{
    if(String(url)!==issuer+'/cdn-cgi/access/certs')return old(url,options);
    assert.equal(options.redirect,'manual');
    return Response.json({keys:[jwk]});
  };
  t.after(()=>{globalThis.fetch=old});
}
const jpeg=Uint8Array.of(255,216,255,224,255,217);

function database() {
  const db=new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./migrations/0001_catalog.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('./migrations/0002_orders.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('./migrations/0003_managers.sql',import.meta.url),'utf8'));
  db.prepare('INSERT INTO managers(email) VALUES (?)').run(manager);
  function stmt(sql,args=[]) {
    const boundArgs=args.map(v=>v instanceof ArrayBuffer ? new Uint8Array(v) : v);
    const s=db.prepare(sql);
    const apply=(m)=>sql.includes('?1') ? s[m](Object.fromEntries(boundArgs.map((v,i)=>['?'+(i+1),v]))) : s[m](...boundArgs);
    return {bind:(...args)=>stmt(sql,args),first:async()=>apply('get')??null,
      all:async()=>({results:apply('all')}),run:()=>({meta:{changes:apply('run').changes}})};
  }
  return {raw:db,prepare:stmt, async batch(statements){db.exec('BEGIN');try{for(const s of statements)s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
}
test('catálogo público, acesso do painel, baixa atômica, fotos e ocultação',async(t)=>{
  useAccess(t);
  const env={DB:database(),ASSETS:{fetch:()=>new Response('ok')},ACCESS_ISSUER:issuer,ACCESS_AUD:audience};
  function request(path,method='GET',token,body,contentType='application/json',from=origin) {
    const headers={Origin:from};
    if(token)headers['Cf-Access-Jwt-Assertion']=token==='manager'?session():token==='visitor'?session({email:'visitor@example.test'}):token;
    if(body!==undefined)headers['Content-Type']=contentType;
    return worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:contentType==='application/json'?JSON.stringify(body):body}),env);
  }
  assert.equal((await request('/painel/api/products')).status,401);
  assert.equal((await request('/painel/api/products','GET','invalid')).status,401);
  assert.equal((await request('/painel/api/products','GET','visitor')).status,403);
  assert.equal((await request('/painel/api/photos','POST','manager',jpeg,'image/jpeg','https://other.example')).status,403);
  assert.equal((await request('/painel/api/photos','POST','manager',jpeg,'image/svg+xml')).status,415);
  const photo=await request('/painel/api/photos','POST','manager',jpeg,'image/jpeg');
  assert.equal(photo.status,201);
  const {image_url}=await photo.json();
  assert.equal((await request(image_url)).status,404);
  assert.deepEqual(new Uint8Array(await (await request(image_url.replace('/api/','/painel/api/'),'GET','manager')).arrayBuffer()),jpeg);
  const p={id:'teste',name:'Peça de teste',description:'',image_url,category:'conjuntos',price:19.9,size_stock:{'M/G':2,P:0},active:true};
  assert.equal((await request('/painel/api/products/teste','PUT','manager',p)).status,200);
  assert.equal((await (await request('/api/products')).json()).products[0].price,19.9);
  const sell=()=>request('/painel/api/products/teste/sold','POST','manager',{size:'M/G'});
  assert.deepEqual((await Promise.all([sell(),sell(),sell()])).map(r=>r.status).sort(),[200,200,409]);
  assert.equal((await (await request('/api/products')).json()).products[0].size_stock['M/G'],0);
  assert.equal((await request('/painel/api/products/teste','PUT','manager',{...p,revision:0,active:false})).status,409);
  const {products:[latest]}=await (await request('/painel/api/products','GET','manager')).json();
  assert.equal((await request('/painel/api/products/teste','PUT','manager',{...p,revision:latest.revision,active:false})).status,200);
  assert.equal((await request(image_url)).status,404);
  assert.equal((await (await request('/api/products')).json()).products.length,0);
  assert.equal((await (await request('/painel/api/products','GET','manager')).json()).products.length,1);
});

test('pedido idempotente e concorrente sem baixa parcial; proteção do admin e validação no D1',async(t)=>{
  useAccess(t);
  const db=database();
  let allow=true;
  const env={DB:db,ASSETS:{fetch:()=>new Response('ok')},ORDER_RATE:{limit:async()=>({success:allow})},
    ACCESS_ISSUER:issuer,ACCESS_AUD:audience};
  const token=()=>session();
  async function req(path,method='GET',body,auth) {
    const headers={Origin:origin};
    if(auth)headers['Cf-Access-Jwt-Assertion']=auth;
    if(body!==undefined)headers['Content-Type']='application/json';
    return worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env);
  }
  assert.equal((await req('/painel/api/access','GET',undefined,session({aud:['wrong']}))).status,401);
  assert.equal((await req('/painel/api/access','GET',undefined,session({now:1}))).status,401);
  const [hh,pp,ss]=session().split('.');
  const altered=hh+'.'+pp+'.'+(ss[0]==='a'?'b':'a')+ss.slice(1);
  assert.equal((await req('/painel/api/access','GET',undefined,altered)).status,401);
  assert.equal((await req('/painel/api/access','GET',undefined,token())).status,200);
  assert.equal((await req('/api/admin/access','GET',undefined,token())).status,404);
  const redirect=await req('/admin');
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),origin+'/painel');
  db.raw.prepare('UPDATE managers SET enabled=0 WHERE email=?').run(manager);
  assert.equal((await req('/painel/api/access','GET',undefined,token())).status,403);
  db.raw.prepare('UPDATE managers SET enabled=1 WHERE email=?').run(manager);
  const image_url='images/demo.jpg', category='conjuntos',description='', price=20;
  for(const [id,qty] of [['a',1],['b',2],['c',1]]) {
    assert.equal((await req('/painel/api/products/'+id,'PUT',{id,name:id,category,description,image_url,price,active:true,size_stock:{M:qty}},token())).status,200);
  }
  assert.throws(()=>db.raw.exec("UPDATE products SET size_stock = '{\"M\":-1}' WHERE id='a'"),/invalid_product_stock/);
  const make=(product='b')=>({id:crypto.randomUUID(),items:[{id:'a',size:'M',qty:1},{id:product,size:'M',qty:1}]});
  allow=false;assert.equal((await req('/api/orders','POST',make())).status,429);allow=true;
  const first=make(),second=make('c');
  const duplicate=await Promise.all([req('/api/orders','POST',first),req('/api/orders','POST',first)]);
  assert.deepEqual(duplicate.map(x=>x.status).sort(),[200,201]);
  const {order}=await duplicate[0].json();
  assert.equal(order.subtotal_cents,4000);assert.equal(order.shipping_cents,1500);
  assert.equal((await req('/api/orders','POST',second)).status,201);
  const stock=(id)=>JSON.parse(db.raw.prepare('SELECT size_stock FROM products WHERE id=?').get(id).size_stock).M;
  assert.deepEqual(['a','b','c'].map(stock),[1,2,1]); // registering does not reserve
  const confirm=(id)=>req('/painel/api/orders/'+id,'PATCH',{status:'confirmed'},token());
  const races=await Promise.all([confirm(first.id),confirm(second.id)]);
  assert.deepEqual(races.map(x=>x.status).sort(),[200,409]);
  const firstWon=races[0].status===200;
  assert.deepEqual(['a','b','c'].map(stock),firstWon?[0,1,1]:[0,2,0]); // no partial loss on the rejected order
  assert.equal((await confirm(firstWon?first.id:second.id)).status,200);
  assert.deepEqual(['a','b','c'].map(stock),firstWon?[0,1,1]:[0,2,0]); // duplicate confirmation cannot debit twice
  assert.equal((await req('/painel/api/orders/'+(firstWon?second.id:first.id),'PATCH',{status:'cancelled'},token())).status,200);
  assert.equal((await req('/painel/api/orders','GET',undefined,token())).status,200);
});

test('a validação do acesso não segue redirecionamento do servidor de chaves',async(t)=>{
  const otherIssuer='https://fixture-redirect.cloudflareaccess.com';
  const oldFetch=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async (url, options)=>{
    assert.equal(String(url),otherIssuer+'/cdn-cgi/access/certs');
    assert.equal(options.redirect,'manual');
    calls++;
    return new Response(null,{status:302,headers:{Location:'https://untrusted.example/keys'}});
  };
  t.after(()=>{globalThis.fetch=oldFetch});
  const env={DB:database(),ACCESS_ISSUER:otherIssuer,ACCESS_AUD:audience};
  const headers={'Cf-Access-Jwt-Assertion':session({iss:otherIssuer})};
  const response=await worker.fetch(new Request(origin+'/painel/api/access',{headers}),env);
  assert.equal(response.status,503);
  assert.equal(calls,1);
});
