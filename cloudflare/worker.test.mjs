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
  function stmt(sql,args=[]) {
    const boundArgs=args.map(v=>v instanceof ArrayBuffer ? new Uint8Array(v) : v);
    const s=db.prepare(sql);
    const apply=(m)=>sql.includes('?1') ? s[m](Object.fromEntries(boundArgs.map((v,i)=>['?'+(i+1),v]))) : s[m](...boundArgs);
    return {bind:(...args)=>stmt(sql,args),first:async()=>apply('get')??null,
      all:async()=>({results:apply('all')}),run:async()=>({meta:{changes:apply('run').changes}})};
  }
  return {prepare:stmt, async batch(statements){db.exec('BEGIN');try{for(const s of statements)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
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
  assert.deepEqual(new Uint8Array(await (await request(image_url)).arrayBuffer()),jpeg);
  const p={id:'teste',name:'Peça de teste',description:'',image_url,category:'conjuntos',price:19.9,size_stock:{'M/G':2,P:0},active:true};
  assert.equal((await request('/api/admin/products/teste','PUT','manager',p)).status,200);
  assert.equal((await (await request('/api/products')).json()).products[0].price,19.9);
  const sell=()=>request('/api/admin/products/teste/sold','POST','manager',{size:'M/G'});
  assert.deepEqual((await Promise.all([sell(),sell(),sell()])).map(r=>r.status).sort(),[200,200,409]);
  assert.equal((await (await request('/api/products')).json()).products[0].size_stock['M/G'],0);
  assert.equal((await request('/api/admin/products/teste','PUT','manager',{...p,active:false})).status,200);
  assert.equal((await (await request('/api/products')).json()).products.length,0);
  assert.equal((await (await request('/api/admin/products','GET','manager')).json()).products.length,1);
});
