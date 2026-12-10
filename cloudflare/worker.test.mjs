import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import worker from './worker.mjs';

const origin='https://test.example';
const manager='11111111-1111-4111-8111-111111111111';
const jpeg=Uint8Array.of(255,216,255,224,255,217);

function database() {
  const db=new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./migrations/0001_catalog.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('./migrations/0002_orders.sql',import.meta.url),'utf8'));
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
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async (url,{headers})=>{
    if(!String(url).startsWith('https://auth.example/'))return oldFetch(url,{headers});
    if(headers.authorization==='Bearer invalid')return new Response(null,{status:401});
    const allowed=headers.authorization==='Bearer manager';
    return Response.json(String(url).includes('/auth/v1/user')?{id:manager}:allowed?[{user_id:manager}]:[]);
  };
  t.after(()=>{globalThis.fetch=oldFetch});
  const env={DB:database(),ASSETS:{fetch:()=>new Response('ok')},AUTH_URL:'https://auth.example',AUTH_PUBLISHABLE_KEY:'test'};
  function request(path,method='GET',token,body,contentType='application/json',from=origin) {
    const headers={Origin:from};
    if(token)headers.Authorization='Bearer '+token;
    if(body!==undefined)headers['Content-Type']=contentType;
    return worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:contentType==='application/json'?JSON.stringify(body):body}),env);
  }
  assert.equal((await request('/api/admin/products')).status,401);
  assert.equal((await request('/api/admin/products','GET','invalid')).status,401);
  assert.equal((await request('/api/admin/products','GET','visitor')).status,403);
  assert.equal((await request('/api/admin/photos','POST','manager',jpeg,'image/jpeg','https://other.example')).status,403);
  assert.equal((await request('/api/admin/photos','POST','manager',jpeg,'image/svg+xml')).status,415);
  const photo=await request('/api/admin/photos','POST','manager',jpeg,'image/jpeg');
  assert.equal(photo.status,201);
  const {image_url}=await photo.json();
  assert.equal((await request(image_url)).status,404);
  assert.deepEqual(new Uint8Array(await (await request(image_url.replace('/api/','/api/admin/'),'GET','manager')).arrayBuffer()),jpeg);
  const p={id:'teste',name:'Peça de teste',description:'',image_url,category:'conjuntos',price:19.9,size_stock:{'M/G':2,P:0},active:true};
  assert.equal((await request('/api/admin/products/teste','PUT','manager',p)).status,200);
  assert.equal((await (await request('/api/products')).json()).products[0].price,19.9);
  const sell=()=>request('/api/admin/products/teste/sold','POST','manager',{size:'M/G'});
  assert.deepEqual((await Promise.all([sell(),sell(),sell()])).map(r=>r.status).sort(),[200,200,409]);
  assert.equal((await (await request('/api/products')).json()).products[0].size_stock['M/G'],0);
  assert.equal((await request('/api/admin/products/teste','PUT','manager',{...p,revision:0,active:false})).status,409);
  const {products:[latest]}=await (await request('/api/admin/products','GET','manager')).json();
  assert.equal((await request('/api/admin/products/teste','PUT','manager',{...p,revision:latest.revision,active:false})).status,200);
  assert.equal((await request(image_url)).status,404);
  assert.equal((await (await request('/api/products')).json()).products.length,0);
  assert.equal((await (await request('/api/admin/products','GET','manager')).json()).products.length,1);
});

test('pedido idempotente e concorrente sem baixa parcial; proteção do admin e validação no D1',async(t)=>{
  const old=globalThis.fetch;
  globalThis.fetch=async (url,{headers})=>{
    if(!String(url).startsWith('https://auth.example/'))return old(url,{headers});
    return Response.json(String(url).includes('/auth/v1/user')?{id:manager,factors:[{status:'verified'}]}:[{user_id:manager}]);
  };
  t.after(()=>{globalThis.fetch=old});
  const db=database();
  let allow=true;
  const env={DB:db,ASSETS:{fetch:()=>new Response('ok')},ORDER_RATE:{limit:async()=>({success:allow})},
    AUTH_URL:'https://auth.example',AUTH_PUBLISHABLE_KEY:'test'};
  const token=(aal)=>'stub.'+Buffer.from(JSON.stringify({sub:manager,aal})).toString('base64url')+'.stub';
  async function req(path,method='GET',body,auth) {
    const headers={Origin:origin};
    if(auth)headers.Authorization='Bearer '+auth;
    if(body!==undefined)headers['Content-Type']='application/json';
    return worker.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),env);
  }
  assert.equal((await req('/api/admin/access','GET',undefined,token('aal1'))).status,428);
  assert.equal((await req('/api/admin/access','GET',undefined,token('aal2'))).status,200);
  const image_url='images/demo.jpg', category='conjuntos',description='', price=20;
  for(const [id,qty] of [['a',1],['b',2],['c',1]]) {
    assert.equal((await req('/api/admin/products/'+id,'PUT',{id,name:id,category,description,image_url,price,active:true,size_stock:{M:qty}},token('aal2'))).status,200);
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
  const confirm=(id)=>req('/api/admin/orders/'+id,'PATCH',{status:'confirmed'},token('aal2'));
  const races=await Promise.all([confirm(first.id),confirm(second.id)]);
  assert.deepEqual(races.map(x=>x.status).sort(),[200,409]);
  const firstWon=races[0].status===200;
  assert.deepEqual(['a','b','c'].map(stock),firstWon?[0,1,1]:[0,2,0]); // no partial loss on the rejected order
  assert.equal((await confirm(firstWon?first.id:second.id)).status,200);
  assert.deepEqual(['a','b','c'].map(stock),firstWon?[0,1,1]:[0,2,0]); // duplicate confirmation cannot debit twice
  assert.equal((await req('/api/admin/orders/'+(firstWon?second.id:first.id),'PATCH',{status:'cancelled'},token('aal2'))).status,200);
  assert.equal((await req('/api/admin/orders','GET',undefined,token('aal2'))).status,200);
});
