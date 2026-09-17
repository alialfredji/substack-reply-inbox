import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SubstackCollector } from './src/collector.mjs';
import { classifyCandidates } from './src/model.mjs';
import { InboxStore } from './src/store.mjs';
import { demoCollection } from './src/demo.mjs';
import { ChromeBridge } from './src/chrome-bridge.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SESSION_MS = 12 * 60 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest();
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/docs.css', ['docs.css', 'text/css; charset=utf-8']],
  ['/report.html', ['report.html', 'text/html; charset=utf-8']],
  ['/setup.html', ['setup.html', 'text/html; charset=utf-8']],
]);

class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function operationError(error) {
  const code=String(error?.code||'');
  const messages={AUTH_REQUIRED:'Substack sign-in is required in Chrome. Saved records were not changed.',SUBSTACK_DISCONNECTED:'Substack sign-in is required in Chrome. Saved records were not changed.',RATE_LIMITED:'Substack asked us to slow down. Wait before refreshing again.',SOURCE_CHANGED:'Substack returned an unsupported response. Saved records were not changed.',BROWSER_UNAVAILABLE:'The optional dedicated browser could not start.',TIMEOUT:'Substack took too long to respond. Saved records were not changed.',BRIDGE_OFFLINE:'The Chrome extension is offline. Keep Chrome and this computer awake, then check the connection.',NO_SUBSTACK_TAB:'Open a Substack tab in your current Chrome, then check the connection.',BRIDGE_TIMEOUT:'Chrome did not answer in time. Check the extension connection and retry.'};
  return {code:messages[code]?code:'SYNC_FAILED',message:messages[code]||'The operation could not finish. Your saved inbox is unchanged; check Chrome and retry.'};
}

async function jsonBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'JSON_REQUIRED', 'Send application/json.');
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString('utf8');
    if (Buffer.byteLength(body) > 4096) throw new AppError(413, 'BODY_TOO_LARGE', 'Request is too large.');
  }
  try { const value = JSON.parse(body || '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(); return value; }
  catch { throw new AppError(400, 'INVALID_JSON', 'Invalid JSON object.'); }
}

function safeItem(item) {
  const result = { ...item };
  try {
    const url = new URL(result.url);
    if (url.protocol !== 'https:' || url.username || url.password || !(url.hostname === 'substack.com' || url.hostname.endsWith('.substack.com'))) result.url = null;
  } catch { result.url = null; }
  return result;
}

export function createApplication({password, mode = 'live', dataDir = join(ROOT,'.data'), publicOrigin = '', port = 8780, headless = false, collectorKind = 'chrome', collector: suppliedCollector, store: suppliedStore, publicDir = join(ROOT,'public')} = {}) {
  if (typeof password !== 'string' || password.length < 12 || password === 'replace-with-at-least-12-characters') throw Error('Set a unique REPLY_INBOX_PASSWORD of at least 12 characters. Run npm run setup.');
  if (!['demo','live'].includes(mode)) throw Error('REPLY_INBOX_MODE must be live or demo.');
  if (!['chrome','browser'].includes(collectorKind)) throw Error('REPLY_INBOX_COLLECTOR must be chrome or browser.');
  if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith('https://'))) throw Error('REPLY_INBOX_PUBLIC_ORIGIN must be an exact HTTPS origin.');
  mkdirSync(dataDir,{recursive:true,mode:0o700});
  chmodSync(dataDir,0o700);
  const store = suppliedStore || new InboxStore(join(dataDir,mode+'.sqlite'));
  const bridge = mode==='live' && collectorKind==='chrome' && !suppliedCollector ? new ChromeBridge({tokenFile:join(dataDir,'extension-token')}) : null;
  const reader = bridge ? new SubstackCollector({profileDir:join(dataDir,'unused-extension-profile'),transport:(path,options)=>bridge.request(path,options)}) : null;
  const collector = mode !== 'live' ? null : suppliedCollector || (bridge ? {
    status:()=>bridge.connected ? reader.status() : Promise.resolve({state:'disconnected',message:'Pair the Chrome extension on this computer. It reuses Chrome’s existing Substack session.'}),
    collect:options=>reader.collect(options),
    connect:async()=>({message:'Load the extension in your current Chrome, pair it using the local app, and keep a Substack tab open. No separate browser is launched.'}),
    disconnect:()=>bridge.disconnect(),
    close:()=>bridge.close(),
  } : new SubstackCollector({profileDir:join(dataDir,'substack-profile'),headless}));
  const origins = new Set([`http://127.0.0.1:${port}`,`http://localhost:${port}`,...(publicOrigin?[publicOrigin]:[])]);
  const hosts = new Set([...origins].map(o=>new URL(o).host));
  const sessions = new Map();
  const attempts = new Map();
  const passwordHash = hash(password);
  let accountId = mode === 'demo' ? 'demo' : null;
  let connection = mode === 'demo' ? {state:'connected',displayName:'Fictional sample account'} : {state:'disconnected',message:'Connect Substack on the computer running this app.'};
  let syncing = false;
  let connecting = false;
  let statusPromise = null;

  const statusCheck = async () => {
    if (mode === 'demo' || syncing || connecting) return connection;
    if (!statusPromise) {
      accountId=null;
      connection={state:'checking',message:'Checking the dedicated Substack session.'};
      statusPromise = (async()=>{
      const result = await collector.status();
      accountId = result.state === 'connected' && result.accountId ? String(result.accountId) : null;
      connection = {state:accountId?'connected':result.state === 'connected'?'error':result.state, ...(result.displayName?{displayName:result.displayName}:{}), ...(result.message?{message:result.message}:{})};
      return connection;
    })().catch(error=>{accountId=null;connection={state:'error',message:'Substack connection could not be verified.'};throw error;}).finally(()=>{statusPromise=null;});
    }
    return statusPromise;
  };
  const items = () => accountId ? store.list(accountId).map(safeItem) : [];
  const payload = () => ({mode,connection,lastSync:accountId?store.meta(accountId).lastSync:null,coverage:accountId?store.meta(accountId).coverage:null,syncing,authMethod:collectorKind==='chrome'?'chrome-extension':'host-browser',canLaunchBrowser:mode==='live'&&collectorKind==='browser'&&!headless});
  const requireAccount = () => { if (!accountId) throw new AppError(409,'SUBSTACK_DISCONNECTED','Connect Substack, then check the connection before refreshing.'); };

  const server = http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, value) => { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value)); };
    try {
      if (!hosts.has(req.headers.host)) throw new AppError(421,'INVALID_HOST','Use the configured app address.');
      const url = new URL(req.url,'http://localhost');
      const path = url.pathname;
      if (req.method === 'GET' && assets.has(path)) {
        const [file,type]=assets.get(path);
        const bytes=readFileSync(join(publicDir,file));
        res.writeHead(200,{'Content-Type':type});res.end(bytes);return;
      }
      if (req.method==='GET' && path==='/api/health') return send(200,{ok:true});
      if (!path.startsWith('/api/')) throw new AppError(404,'NOT_FOUND','Not found.');
      if (!['GET','POST'].includes(req.method)) throw new AppError(405,'METHOD_NOT_ALLOWED','Method not allowed.');
      if (req.method==='POST' && !origins.has(req.headers.origin)) throw new AppError(403,'ORIGIN_REJECTED','Open the app at its configured address and retry.');
      if (path==='/api/login' && req.method==='POST') {
        const key=req.socket.remoteAddress;
        const now=Date.now();
        for(const [ip,entry] of attempts) if(entry.until<now) attempts.delete(ip);
        const attempt=attempts.get(key)||{count:0,until:now+60_000};
        if(attempt.count>=10) throw new AppError(429,'TRY_LATER','Too many attempts. Wait one minute.');
        const body=await jsonBody(req);
        if(typeof body.password!=='string'||!timingSafeEqual(hash(body.password),passwordHash)) {
          attempt.count++;attempts.set(key,attempt);
          if(attempts.size>1024) attempts.delete(attempts.keys().next().value);
          throw new AppError(401,'INVALID_PASSWORD','Incorrect app passphrase.');
        }
        attempts.delete(key);
        for(const [id,expiry] of sessions) if(expiry<now) sessions.delete(id);
        if(sessions.size>=100) sessions.delete(sessions.keys().next().value);
        const session=randomBytes(32).toString('base64url');
        sessions.set(session,now+SESSION_MS);
        const secure=publicOrigin && req.headers.host===new URL(publicOrigin).host;
        res.setHeader('Set-Cookie',`reply_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS/1000}${secure?'; Secure':''}`);
        return send(200,{ok:true});
      }
      const session=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('reply_session='))?.slice(14);
      if(!session || !sessions.has(session) || sessions.get(session)<Date.now()) {
        if(session) sessions.delete(session);
        throw new AppError(401,'APP_LOGIN_REQUIRED','Enter your app passphrase.');
      }
      if(path==='/api/logout'&&req.method==='POST') {
        sessions.delete(session);res.setHeader('Set-Cookie','reply_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(200,{ok:true});
      }
      if(path==='/api/status'&&req.method==='GET') {await statusCheck();return send(200,payload());}
      if(path==='/api/extension/pair'&&req.method==='POST') {
        await jsonBody(req);
        if(!bridge) throw new AppError(409,'EXTENSION_UNAVAILABLE','Start live mode with the Chrome collector to pair an extension.');
        if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host) || ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','cf-connecting-ip'].some(h=>Object.hasOwn(req.headers,h))) throw new AppError(403,'LOCAL_PAIRING_ONLY','Pair from localhost on the computer running this app. Your phone can use Refresh after pairing.');
        return send(200,await bridge.getPairing());
      }
      if(path==='/api/inbox'&&req.method==='GET') return send(200,{items:items()});
      if(path==='/api/sync'&&req.method==='POST') {
        await jsonBody(req);
        if(syncing||connecting||statusPromise) throw new AppError(409,'BUSY','A connection check or refresh is already running.');
        const streamed=(req.headers.accept||'').split(',').some(value=>value.trim().startsWith('application/x-ndjson'));
        const previousOwner=accountId;
        const previousMeta=mode==='live'&&previousOwner?store.meta(previousOwner):{cursorAt:null};
        const since=previousMeta.cursorAt;
        const previousByOwner=new Map();
        let progressCount=0;
        const writeEvent=value=>{
          if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'});
          res.write(`${JSON.stringify(value)}\n`);
        };
        syncing=true;
        try {
          let collection;
          try {
            collection=mode==='demo'?demoCollection():await collector.collect({since,onCandidate:streamed?async(candidate,identity)=>{
              const owner=String(identity.accountId);
              if(!previousByOwner.has(owner))previousByOwner.set(owner,new Map(store.list(owner).map(item=>[item.id,item])));
              const item=classifyCandidates([candidate],owner,new Date().toISOString())[0];
              if(!item)return;
              const saved=previousByOwner.get(owner).get(item.id);
              if(saved?.manualState==='resolved')item.manualState='resolved';
              progressCount+=1;
              writeEvent({type:'item',item:safeItem(item),progressCount});
            }:null});
          }catch(error){
            if(streamed&&res.headersSent){writeEvent({type:'error',error:operationError(error)});res.end();return;}
            throw error;
          }
          if(!collection.accountId || !Array.isArray(collection.candidates)) throw new AppError(502,'SOURCE_CHANGED','Substack returned an unsupported response. Your saved inbox is unchanged.');
          const owner=String(collection.accountId);
          const lastSync=new Date().toISOString();
          const normalized=classifyCandidates(collection.candidates,owner,lastSync);
          const ownerCursor=owner===previousOwner?previousMeta.cursorAt:store.meta(owner).cursorAt;
          const cursorAt=collection.activityComplete===false?ownerCursor:lastSync;
          store.applySync(owner,normalized,{lastSync,coverage:collection.coverage,cursorAt});
          accountId=owner;
          connection={state:'connected',displayName:collection.displayName};
          const result={items:items(),lastSync,coverage:collection.coverage,connection,incremental:Boolean(collection.incremental)};
          if(streamed){writeEvent({type:'complete',...result});res.end();return;}
          return send(200,result);
        } catch(error) {
          if(streamed&&res.headersSent){writeEvent({type:'error',error:operationError(error)});res.end();return;}
          throw error;
        } finally {syncing=false;}
      }
      if(path==='/api/connect'&&req.method==='POST') {
        await jsonBody(req);
        if(mode==='demo') return send(200,{message:'Demo uses fictional data. Start live mode to connect Substack.'});
        if(collectorKind==='browser' && headless) throw new AppError(409,'HOST_LOGIN_REQUIRED','Restart with REPLY_INBOX_HEADLESS=false on a computer with a display to sign in.');
        if(syncing||connecting||statusPromise) throw new AppError(409,'BUSY','Wait for the current operation to finish.');
        connecting=true;
        try {return send(200,await collector.connect());} finally {connecting=false;}
      }
      if(path==='/api/disconnect'&&req.method==='POST') {
        await jsonBody(req);
        if(mode==='demo') return send(200,{message:'Demo has no Substack session to disconnect.'});
        if(syncing||connecting||statusPromise) throw new AppError(409,'BUSY','Wait for the current operation to finish.');
        connecting=true;
        try {await collector.disconnect();accountId=null;connection={state:'disconnected',message:bridge?'Extension unpaired. Chrome stays signed into Substack. Saved records are hidden until the same account reconnects.':'Substack disconnected. Saved records are hidden until the same account reconnects.'};return send(200,{message:connection.message});} finally {connecting=false;}
      }
      const match=path.match(/^\/api\/items\/([^/]+)\/state$/);
      if(match&&req.method==='POST') {
        requireAccount();const owner=accountId;const body=await jsonBody(req);
        if(accountId!==owner || body.accountId!==owner) throw new AppError(409,'ACCOUNT_CHANGED','The connected account changed. Reload the inbox before changing this item.');
        if(!['open','resolved'].includes(body.state)) throw new AppError(400,'INVALID_STATE','Choose open or resolved.');
        let id;try{id=decodeURIComponent(match[1]);}catch{throw new AppError(400,'INVALID_ID','Invalid item ID.');}
        const item=store.setState(owner,id,body.state);
        if(!item) throw new AppError(404,'NOT_FOUND','Comment not found.');
        return send(200,{item:safeItem(item)});
      }
      throw new AppError(404,'NOT_FOUND','Not found.');
    } catch(error) {
      if(res.headersSent) {res.end();return;}
      if(error instanceof AppError) return send(error.status,{error:{code:error.code,message:error.message}});
      // Collector messages are deliberately not forwarded: browser errors may contain session URLs.
      return send(502,{error:operationError(error)});
    }
  });
  server.requestTimeout=30_000;
  server.headersTimeout=15_000;
  bridge?.attach(server,{port});
  return {server, async close(){bridge?.close();await new Promise(resolve=>server.close(resolve));if(!bridge)await collector?.close();store.close();},allowOrigin(origin){origins.add(origin);hosts.add(new URL(origin).host);}};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const envFile=join(ROOT,'.env');if(existsSync(envFile)) process.loadEnvFile(envFile);
    const port=Number(process.env.PORT||8780);
    if(!Number.isInteger(port)||port<1024||port>65535) throw Error('PORT must be an integer from 1024 to 65535.');
    const app=createApplication({password:process.env.REPLY_INBOX_PASSWORD,mode:process.argv.includes('--demo')?'demo':process.env.REPLY_INBOX_MODE||'live',port,publicOrigin:process.env.REPLY_INBOX_PUBLIC_ORIGIN||'',headless:process.env.REPLY_INBOX_HEADLESS==='true',collectorKind:process.env.REPLY_INBOX_COLLECTOR||'chrome'});
    app.server.listen(port,'127.0.0.1',()=>console.log(`Reply inbox: http://127.0.0.1:${port} (${process.argv.includes('--demo')?'demo':process.env.REPLY_INBOX_MODE||'live'}). Manual refresh only.`));
    app.server.once('error',error=>{console.error(error.code==='EADDRINUSE'?`Port ${port} is already in use. Stop the existing preview or choose another PORT in .env.`:'The local app could not start. Check the configured port.');app.close().finally(()=>{process.exitCode=1;});});
    for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>app.close().then(()=>process.exit(0)));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
