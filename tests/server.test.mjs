import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createApplication } from '../server.mjs';

const password='test-only-passphrase-12345';
const candidate={id:'event-1',commentId:'101',authorId:'other',authorName:'Reader',body:'Question?',context:'My note',url:'https://substack.com/@reader/note/c-101',createdAt:'2026-09-05T10:00:00Z',liked:false,relevant:true,threadComplete:true,replies:[]};
async function harness(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'reply-inbox-server-'));
  const app=createApplication({password,dataDir:dir,mode:'demo',port:8780,...options});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  app.allowOrigin(base);
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
  let cookie='';
  const request=async(path,{method='GET',body,headers={},authenticated=true}={})=>new Promise((resolve,reject)=>{
    const req=http.request(base+path,{method,headers:{...(authenticated&&cookie?{cookie}:{}),...(method==='POST'?{'Content-Type':'application/json',Origin:base}:{}),...headers}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:Object.fromEntries(Object.entries(res.headers).map(([k,v])=>[k,Array.isArray(v)?v.join(', '):v]))})));
    });req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
  });
  const login=async()=>{const r=await request('/api/login',{method:'POST',body:{password}});assert.equal(r.status,200);cookie=r.headers.get('set-cookie').split(';')[0];return r;};
  return {app,base,request,login};
}

test('private APIs require login; hostile origins and unknown hosts are rejected',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/api/inbox')).status,401);
  assert.equal((await h.request('/api/login',{method:'POST',body:{password},headers:{Origin:'https://evil.example'}})).status,403);
  assert.equal((await h.request('/api/health',{headers:{Host:'evil.example'}})).status,421);
  assert.equal((await h.request('/api/login',{method:'POST',body:{password:'wrong'}})).status,401);
  const login=await h.login();
  assert.match(login.headers.get('set-cookie'),/HttpOnly/);
  assert.match(login.headers.get('set-cookie'),/SameSite=Strict/);
  assert.equal((await h.request('/.env')).status,404);
  assert.equal((await h.request('/.data/demo.sqlite')).status,404);
});

test('page status does not collect; explicit refresh populates demo, resolve and undo persist',async t=>{
  const h=await harness(t);await h.login();
  assert.equal((await (await h.request('/api/status')).json()).lastSync,null);
  assert.deepEqual((await (await h.request('/api/inbox')).json()).items,[]);
  const sync=await h.request('/api/sync',{method:'POST',body:{}});assert.equal(sync.status,200);
  const first=(await sync.json()).items.find(i=>i.status==='needs');assert.ok(first);
  const statePath=`/api/items/${encodeURIComponent(first.id)}/state`;
  const resolved=await (await h.request(statePath,{method:'POST',body:{state:'resolved',accountId:'demo'}})).json();assert.equal(resolved.item.manualState,'resolved');
  await h.request('/api/sync',{method:'POST',body:{}});
  const saved=(await (await h.request('/api/inbox')).json()).items.find(i=>i.id===first.id);assert.equal(saved.manualState,'resolved');
  const undo=await (await h.request(statePath,{method:'POST',body:{state:'open',accountId:'demo'}})).json();assert.equal(undo.item.manualState,'open');
  assert.equal((await h.request(statePath,{method:'POST',body:{state:'bogus',accountId:'demo'}})).status,400);
  assert.equal((await h.request(statePath,{method:'POST',body:{state:'resolved',accountId:'old-account'}})).status,409);
  await h.request('/api/logout',{method:'POST',body:{}});assert.equal((await h.request('/api/inbox')).status,401);
});

test('live reads are manual, failures preserve queue and account switches isolate records',async t=>{
  let calls=0,owner='owner-a',fail=false,connected=true;
  const collector={status:async()=>connected?{state:'connected',accountId:owner,displayName:'Owner'}:{state:'disconnected'},collect:async()=>{calls++;if(fail)throw Object.assign(new Error('secret must not leak'),{code:'RATE_LIMITED'});return {accountId:owner,displayName:'Owner',candidates:[candidate],coverage:{complete:true,message:'Fixture'}};},disconnect:async()=>{connected=false;},close:async()=>{}};
  const h=await harness(t,{mode:'live',collector});await h.login();
  await h.request('/api/status');await h.request('/api/inbox');assert.equal(calls,0);
  assert.equal((await h.request('/api/sync',{method:'POST',body:{}})).status,200);assert.equal(calls,1);
  fail=true;const failed=await h.request('/api/sync',{method:'POST',body:{}});assert.equal(failed.status,502);assert.doesNotMatch(await failed.text(),/secret/);
  assert.equal((await (await h.request('/api/inbox')).json()).items.length,1);
  owner='owner-b';await h.request('/api/status');assert.equal((await (await h.request('/api/inbox')).json()).items.length,0);
  owner='owner-a';await h.request('/api/status');assert.equal((await (await h.request('/api/inbox')).json()).items.length,1);
  await h.request('/api/disconnect',{method:'POST',body:{}});assert.equal((await (await h.request('/api/inbox')).json()).items.length,0);
});

test('concurrent refresh rejected and source URLs sanitized',async t=>{
  let release;
  const pending=new Promise(resolve=>release=resolve);
  const collector={status:async()=>({state:'connected',accountId:'owner'}),collect:async()=>{await pending;return {accountId:'owner',displayName:'Owner',candidates:[{...candidate,url:'https://substack.com.evil.example/'}],coverage:{complete:false,message:'Partial'}};},close:async()=>{}};
  const h=await harness(t,{mode:'live',collector});await h.login();
  const first=h.request('/api/sync',{method:'POST',body:{}});
  for(let i=0;i<30;i++){const s=await (await h.request('/api/status')).json();if(s.syncing)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal((await h.request('/api/sync',{method:'POST',body:{}})).status,409);
  release();const result=await first;assert.equal(result.status,200);assert.equal((await result.json()).items[0].url,null);
});

test('public HTTPS cookie is secure and login throttles repeated failures',async t=>{
  const h=await harness(t,{publicOrigin:'https://inbox.example'});
  const response=await h.request('/api/login',{method:'POST',body:{password},headers:{Host:'inbox.example',Origin:'https://inbox.example'}});
  assert.equal(response.status,200);assert.match(response.headers.get('set-cookie'),/; Secure/);
  for(let i=0;i<10;i++)assert.equal((await h.request('/api/login',{method:'POST',body:{password:'wrong'}})).status,401);
  assert.equal((await h.request('/api/login',{method:'POST',body:{password}})).status,429);
});

test('pending identity verification hides the previously connected account',async t=>{
  let defer=false,release,entered;
  const started=new Promise(resolve=>entered=resolve);
  const blocked=new Promise(resolve=>release=resolve);
  const collector={status:async()=>{if(defer){entered();await blocked;return {state:'connected',accountId:'new-owner'};}return {state:'connected',accountId:'old-owner'};},collect:async()=>({accountId:'old-owner',displayName:'Owner',candidates:[candidate],coverage:{complete:true,message:'Fixture'}}),close:async()=>{}};
  const h=await harness(t,{mode:'live',collector});await h.login();
  await h.request('/api/sync',{method:'POST',body:{}});
  assert.equal((await (await h.request('/api/inbox')).json()).items.length,1);
  defer=true;const check=h.request('/api/status');await started;
  assert.deepEqual((await (await h.request('/api/inbox')).json()).items,[]);
  release();await check;
  assert.deepEqual((await (await h.request('/api/inbox')).json()).items,[]);
});

test('default Chrome bridge pairs locally, uses existing-session replies and unpairs without a browser launch',async t=>{
  const h=await harness(t,{mode:'live',publicOrigin:'https://inbox.example'});await h.login();
  const before=await (await h.request('/api/status')).json();
  assert.equal(before.authMethod,'chrome-extension');assert.equal(before.connection.state,'disconnected');assert.equal(before.canLaunchBrowser,false);
  assert.equal((await h.request('/api/extension/pair',{method:'POST',body:{},headers:{Host:'inbox.example',Origin:'https://inbox.example'}})).status,403);
  const localHeaders={Host:'127.0.0.1:8780',Origin:'http://127.0.0.1:8780'};
  const pairing=await (await h.request('/api/extension/pair',{method:'POST',body:{},headers:localHeaders})).json();
  assert.equal(pairing.port,8780);assert.equal(typeof pairing.token,'string');
  const ws=new WebSocket(h.base.replace('http:','ws:')+'/extension-bridge',{headers:{Host:'127.0.0.1:8780',Origin:'chrome-extension://'+'a'.repeat(32)}});
  t.after(()=>ws.terminate());let activities=0;
  await new Promise((resolve,reject)=>{
    ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'auth',token:pairing.token})));
    ws.on('message',bytes=>{const m=JSON.parse(bytes);if(m.type==='ready')resolve();if(m.type==='request'){
      const data=m.path.includes('activity-feed-web')?(activities++,{activityItems:[],comments:[],feedItemComments:[]}):{id:123,name:'Fixture Chrome account'};
      ws.send(JSON.stringify({type:'response',id:m.id,result:{status:200,data}}));
    }});
  });
  const connected=await (await h.request('/api/status')).json();assert.equal(connected.connection.displayName,'Fixture Chrome account');assert.equal(activities,0);
  assert.equal((await h.request('/api/sync',{method:'POST',body:{}})).status,200);assert.equal(activities,1);
  const response=await h.request('/api/disconnect',{method:'POST',body:{}});assert.equal(response.status,200);
  assert.equal((await (await h.request('/api/status')).json()).connection.state,'disconnected');
  const rotated=await (await h.request('/api/extension/pair',{method:'POST',body:{},headers:localHeaders})).json();assert.ok(rotated.token!==pairing.token);
});

test('streaming refresh emits classified items before completion and later refresh passes its watermark',async t=>{
  const sinceValues=[];
  const collector={
    status:async()=>({state:'connected',accountId:'owner',displayName:'Owner'}),
    collect:async({since,onCandidate})=>{sinceValues.push(since);await onCandidate?.(candidate,{accountId:'owner'});return {accountId:'owner',displayName:'Owner',candidates:[candidate],incremental:Boolean(since),coverage:{complete:true,message:'Fixture'}};},
    close:async()=>{},
  };
  const h=await harness(t,{mode:'live',collector});await h.login();
  const run=async()=>{
    const response=await h.request('/api/sync',{method:'POST',body:{},headers:{Accept:'application/x-ndjson'}});
    assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/x-ndjson/);
    return (await response.text()).trim().split('\n').map(JSON.parse);
  };
  const first=await run();assert.deepEqual(first.map(event=>event.type),['item','complete']);assert.equal(first[0].item.status,'needs');assert.equal(first[1].incremental,false);
  const second=await run();assert.deepEqual(second.map(event=>event.type),['item','complete']);assert.equal(second[1].incremental,true);
  assert.equal(sinceValues[0],null);assert.match(sinceValues[1],/^\d{4}-/);
});

test('an activity scan that hits its limit does not advance the safe incremental cursor',async t=>{
  const sinceValues=[];let run=0;
  const collector={
    status:async()=>({state:'connected',accountId:'owner',displayName:'Owner'}),
    collect:async({since})=>{sinceValues.push(since);run++;return {accountId:'owner',displayName:'Owner',candidates:[candidate],incremental:Boolean(since),activityComplete:run!==2,coverage:{complete:run!==2,message:'Fixture'}};},
    close:async()=>{},
  };
  const h=await harness(t,{mode:'live',collector});await h.login();
  await h.request('/api/sync',{method:'POST',body:{}});
  await h.request('/api/sync',{method:'POST',body:{}});
  await h.request('/api/sync',{method:'POST',body:{}});
  assert.equal(sinceValues[0],null);
  assert.match(sinceValues[1],/^\d{4}-/);
  assert.equal(sinceValues[2],sinceValues[1]);
});
