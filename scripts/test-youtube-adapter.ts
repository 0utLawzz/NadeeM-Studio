import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import type {AddressInfo} from 'node:net';
import crypto from 'node:crypto';

const qa=fs.mkdtempSync(path.join(os.tmpdir(),'studio-youtube-qa-'));
process.env.DATA_DIR=qa;
process.env.DRY_RUN_MODE='true';process.env.DISABLE_IN_PROCESS_SCHEDULER='true';
process.env.TOKEN_ENCRYPTION_KEY='9'.repeat(64);
process.env.YOUTUBE_CLIENT_ID='mock-client-id.apps.googleusercontent.com';
process.env.YOUTUBE_CLIENT_SECRET='mock-client-secret-only';
delete process.env.VERCEL;
const {getDb,UPLOADS_DIR,setSetting}=await import('../server/db.ts');
const {createAdminSession,validateAdminBearer}=await import('../server/auth.ts');
const {recordApproval,hasValidApproval}=await import('../server/approvals.ts');
const {registerDestinationRoutes}=await import('../server/destinationRoutes.ts');
const {getYoutubeResult}=await import('../server/youtubeRoutes.ts');
const {uploadYoutubeVideo,YOUTUBE_SCOPES}=await import('../server/youtubeClient.ts');
const {destinationContentHash}=await import('../server/destinationRules.ts');
const db=getDb();
const app=express();app.use(express.json());app.use(cookieParser());
// The same production admin-session validator and actor are used; mock server uses a random loopback port.
app.use('/api',(req,res,next)=>{const v=validateAdminBearer(req.headers.authorization);if(!v.authenticated){res.status(401).json({error:'Unauthorized'});return;}res.locals.actor=v.actor;next();});
const sess=createAdminSession('QA administrator'),other=createAdminSession('Other QA administrator');
const channel='UC'+'A'.repeat(22),wrongChannel='UC'+'B'.repeat(22);
const metadata={title:'QA video title',privacyStatus:'private' as const,categoryId:'27' as const,madeForKids:false,containsSyntheticMedia:false};
const VIDEO='A1234567890';
const scope=YOUTUBE_SCOPES.join(' ');
let count=0,networkCalls=0,uploadStarts=0,putCalls=0,selectedChannel=channel,mode:'ok'|'uncertain'|'wrong-privacy'|'unexpected-location'|'bad-range'='ok',currentVideo=VIDEO,initMetadata:unknown=null;
const pass=(s:string)=>{count++;console.log('PASS: '+s)};
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
const mockFetch=(async(input:RequestInfo|URL,init:RequestInit={})=>{
 networkCalls++;const u=new URL(String(input));
 assert.equal(u.protocol,'https:');assert.equal(init.redirect,init.method==='PUT'?'manual':'error');
 const h=new Headers(init.headers);
 if(u.hostname==='oauth2.googleapis.com'){
  assert.equal(u.pathname,'/token');assert.equal(init.method,'POST');
  const params=new URLSearchParams(String(init.body));assert.equal(params.get('client_id'),'mock-client-id.apps.googleusercontent.com');
  assert.equal(params.get('client_secret'),'mock-client-secret-only');
  if(params.get('grant_type')==='authorization_code'){assert.ok(params.get('code_verifier'));assert.ok(params.get('redirect_uri')?.endsWith('/auth/youtube/callback'));return json({access_token:'mock-access-secret',refresh_token:'mock-refresh-secret',scope});}
  assert.equal(params.get('grant_type'),'refresh_token');assert.equal(params.get('refresh_token'),'mock-refresh-secret');return json({access_token:'mock-refreshed-secret',scope});
 }
 assert.match(h.get('authorization')||'',/^Bearer mock-/);
 if(u.pathname==='/youtube/v3/channels'){
  assert.equal(u.searchParams.get('mine'),'true');return json({items:[{id:selectedChannel,snippet:{title:'Synthetic QA Channel'}}]});
 }
 if(u.pathname==='/youtube/v3/videos'){
  return json({items:[{id:currentVideo,snippet:{channelId:channel},status:{privacyStatus:'private',uploadStatus:'processed'},statistics:{viewCount:'10',likeCount:'2'}}]});
 }
 if(u.pathname==='/upload/youtube/v3/videos'){
  if(init.method==='POST'){
   uploadStarts++;initMetadata=JSON.parse(String(init.body));
   assert.equal(u.searchParams.get('uploadType'),'resumable');assert.equal(u.searchParams.get('notifySubscribers'),'false');assert.equal(h.get('x-upload-content-type'),'video/mp4');
   return new Response(null,{status:200,headers:{Location:mode==='unexpected-location'?'https://attacker.invalid/upload/youtube/v3/videos?upload_id=bad':'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=mock-opaque-session'}});
  }
  assert.equal(init.method,'PUT');putCalls++;
  if(mode==='uncertain')throw Error('synthetic lost response');
  const match=(h.get('content-range')||'').match(/^bytes (\d+)-(\d+)\/(\d+)$/);assert.ok(match);const end=Number(match[2]),total=Number(match[3]);
  if(end+1<total)return new Response(null,{status:308,headers:{Range:'bytes=0-'+(mode==='bad-range'?end-1:end)}});
  return json({id:currentVideo,snippet:{channelId:selectedChannel},status:{privacyStatus:mode==='wrong-privacy'?'private':(initMetadata as any).status.privacyStatus,uploadStatus:'uploaded'}},201);
 }
 throw Error('Unexpected mock endpoint, no network was made.');
}) as typeof fetch;
let base='';
registerDestinationRoutes(app,(req,res,next)=>{if(req.headers.origin!==base){res.status(403).json({error:'Forbidden origin'});return;}next();},{youtubeFetcher:mockFetch});
const server=app.listen(0,'127.0.0.1');
await new Promise<void>(resolve=>server.once('listening',resolve));
base='http://127.0.0.1:'+(server.address() as AddressInfo).port;process.env.APP_URL=base;
async function req(method:string,url:string,body?:unknown,expected=200,opts:{token?:string|null;origin?:string;cookie?:string}={}){
 const token=opts.token===undefined?sess.token:opts.token;
 const response=await fetch(base+url,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),Origin:opts.origin||base,...(opts.cookie?{Cookie:opts.cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
 const txt=await response.text();let data:any;try{data=JSON.parse(txt)}catch{data=txt}
 assert.equal(response.status,expected,method+' '+url+' '+JSON.stringify(data));return {data,response};
}
const pid='profile_nadeem_says',destUrl='/api/profiles/'+pid+'/destinations',board='/api/destination-board',row=(id:string)=>board+'/posts/'+id;
function seedSource(id:string,sample=false,sameBytes=false){
 const file=id+'.mp4',buf=Buffer.alloc(2048);buf.write('ftyp',4);buf.write(sameBytes?'first':id,16);
 fs.writeFileSync(path.join(UPLOADS_DIR,file),buf);
 const hash=crypto.createHash('sha256').update(buf).digest('hex');
 const stamp=new Date().toISOString();
 db.prepare("INSERT INTO posts(id,profile_id,title,caption,hashtags,media_type,media_filename,status,is_sample,idempotency_key,content_hash,created_at,updated_at) VALUES(?,?,?,?,?,'reel',?,'approved',?,?,?,?,?)").run(id,pid,'QA video', 'QA caption','#QA',file,+sample,'qa:'+id,hash,stamp,stamp);
 recordApproval(db,{entityType:'post',entityId:id,action:'final_approve',actor:'QA',contentHash:hash});
}
try{
 await req('GET',destUrl,undefined,401,{token:null});pass('Account routes require authenticated admin');
 await req('POST',destUrl,{platform:'youtube_channel',publisher:'youtube_api',label:'Wrong',external_id:'not-valid'},400);
 const y=(await req('POST',destUrl,{platform:'youtube_channel',publisher:'youtube_api',label:'QA YouTube',external_id:channel},201)).data.destination.id;
 const meta=(await req('POST',destUrl,{platform:'facebook_page',publisher:'manual',label:'QA Meta draft',external_id:'QA-FB'},201)).data.destination.id;
 const yt='/api/destinations/'+y+'/youtube';
 await req('POST',yt+'/oauth/start',{},403,{origin:'https://wrong.invalid'});pass('Mutation origin checked, exact channel ID required');
 const st=(await req('GET',yt+'/status')).data;assert.equal(st.configured,true);assert.equal(st.connected,false);assert.ok(!JSON.stringify(st).includes('mock-client-secret'));pass('Connection status is safe and disconnected before authorization');
 // Start with a deliberate wrong channel; callback must fail, no credential.
 const first=await req('POST',yt+'/oauth/start',{});const cookie1=first.response.headers.get('set-cookie')!.split(';')[0];const u1=new URL(first.data.url);
 assert.equal(u1.hostname,'accounts.google.com');assert.equal(u1.searchParams.get('code_challenge_method'),'S256');assert.equal(u1.searchParams.get('access_type'),'offline');
 selectedChannel=wrongChannel;
 await req('GET','/auth/youtube/callback?state='+first.data.attemptId+'&code=mock-code',undefined,400,{token:null,cookie:cookie1});
 assert.equal((await req('GET',yt+'/oauth/pending/'+first.data.attemptId)).data.status,'failed');
 assert.equal((db.prepare('SELECT COUNT(*) c FROM youtube_credentials').get() as any).c,0);pass('Wrong Google channel rejected without saving credentials');
 selectedChannel=channel;
 const start=await req('POST',yt+'/oauth/start',{});const cookie=start.response.headers.get('set-cookie')!.split(';')[0];
 await req('GET','/auth/youtube/callback?state='+start.data.attemptId+'&code=mock-code',undefined,400,{token:null,cookie:'studio_youtube_oauth_nonce=wrong'});
 await req('GET',yt+'/oauth/pending/'+start.data.attemptId,undefined,400,{token:other.token});
 await req('GET','/auth/youtube/callback?state='+start.data.attemptId+'&code=mock-code',undefined,200,{token:null,cookie});
 await req('GET','/auth/youtube/callback?state='+start.data.attemptId+'&code=mock-code',undefined,400,{token:null,cookie});
 const cand=(await req('GET',yt+'/oauth/pending/'+start.data.attemptId)).data;assert.equal(cand.status,'ready');assert.equal(cand.channel.id,channel);assert.ok(!JSON.stringify(cand).includes('mock-refresh'));
 assert.equal((db.prepare('SELECT COUNT(*) c FROM youtube_credentials').get() as any).c,0);pass('PKCE/state/cookie/session binding, replay blocked; explicit selection still required');
 await req('POST',yt+'/oauth/connect',{attemptId:start.data.attemptId,channelId:wrongChannel,confirm:true},400);
 await req('POST',yt+'/oauth/connect',{attemptId:start.data.attemptId,channelId:channel,confirm:false},400);
 const conn=(await req('POST',yt+'/oauth/connect',{attemptId:start.data.attemptId,channelId:channel,confirm:true})).data;assert.equal(conn.connected,true);assert.equal(conn.channelId,channel);
 const stored=db.prepare('SELECT * FROM youtube_credentials').get() as any;assert.match(stored.refresh_token_encrypted,/^v1:/);assert.ok(!JSON.stringify(stored).includes('mock-refresh-secret'));pass('Explicit selected channel verified and encrypted offline token persisted');
 // Establish one approved render; fanout uses exactly the same media for two account drafts.
 seedSource('first');seedSource('sample',true);
 const input=(id:string,md:any=metadata)=>({post_id:id,destinations:[{id:y,caption:'QA desc',hashtags:'#QA',...(md?{youtube_metadata:md}:{})}]});
 await req('POST',board+'/fanout',input('sample'),400);await req('POST',board+'/fanout',input('first',null),400);
 const f=(await req('POST',board+'/fanout',{post_id:'first',destinations:[{id:y,caption:'QA YouTube caption',hashtags:'#QA',youtube_metadata:metadata},{id:meta,caption:'QA Facebook caption',hashtags:'#QA'}]},201)).data;
 const [a,b]=f.ids;
 const assets=db.prepare('SELECT asset_id FROM destination_posts WHERE id IN (?,?)').all(a,b) as any[];assert.equal(assets[0].asset_id,assets[1].asset_id);
 await req('POST',row(a)+'/verify',{},400);await req('POST',row(a)+'/approve',{});
 const before=db.prepare('SELECT content_hash FROM destination_posts WHERE id=?').get(a) as any;
 await req('POST',row(b)+'/approve',{});
 await req('PATCH',row(a),{caption:'QA YouTube caption',hashtags:'#QA',youtube_metadata:{...metadata,title:'Revised QA title'}});
 const after=db.prepare('SELECT content_hash FROM destination_posts WHERE id=?').get(a) as any;assert.notEqual(before.content_hash,after.content_hash);assert.equal(hasValidApproval(db,a,after.content_hash,['queue_approve']),false);
 const bHash=(db.prepare('SELECT content_hash FROM destination_posts WHERE id=?').get(b) as any).content_hash;assert.ok(hasValidApproval(db,b,bHash,['queue_approve']));
 pass('Same approved render, no sample, complete metadata required, YouTube title edit invalidates only its approval');
 await req('POST',row(a)+'/approve',{});let ver=(await req('POST',row(a)+'/verify',{})).data;assert.equal(ver.connection_verified,true);assert.equal(ver.external_published,false);assert.equal(uploadStarts,0);
 await req('POST',row(a)+'/publish',{confirm_live_publish:true},400);assert.equal(uploadStarts,0);pass('Dry-run performed read-only identity verification; hard lock blocks send');
 process.env.DRY_RUN_MODE='false';setSetting(db,'dry_run_mode','false');
 await req('POST',row(a)+'/publish',{confirm_live_publish:false},400);assert.equal(uploadStarts,0);
 // Before live send, wrong channel is rejected even if stored token was verified before.
 selectedChannel=wrongChannel;await req('POST',row(a)+'/publish',{confirm_live_publish:true},400);assert.equal(uploadStarts,0);
 db.prepare("UPDATE destinations SET connection_status='verified' WHERE id=?").run(y);selectedChannel=channel;pass('Explicit consent and fresh exact channel are required before upload');
 // Concurrent requests race only in isolated mock app; exactly one can claim/write bytes.
 const outcomes=await Promise.all([fetch(base+row(a)+'/publish',{method:'POST',headers:{Authorization:'Bearer '+sess.token,Origin:base,'Content-Type':'application/json'},body:JSON.stringify({confirm_live_publish:true})}),fetch(base+row(a)+'/publish',{method:'POST',headers:{Authorization:'Bearer '+sess.token,Origin:base,'Content-Type':'application/json'},body:JSON.stringify({confirm_live_publish:true})})]);
 assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,400]);assert.equal(uploadStarts,1);assert.equal(putCalls,1);
 assert.equal((initMetadata as any).snippet.title,'Revised QA title');assert.equal((initMetadata as any).status.privacyStatus,'private');assert.equal((initMetadata as any).status.selfDeclaredMadeForKids,false);
 assert.equal(getYoutubeResult(db,a)?.video_id,VIDEO);const dp=db.prepare('SELECT * FROM destination_posts WHERE id=?').get(a) as any;assert.equal(dp.status,'published');assert.equal(dp.meta_video_id,null);assert.equal(dp.meta_post_id,null);
 await req('POST',row(a)+'/publish',{confirm_live_publish:true},400);pass('Mock upload claim atomic, acknowledgment recorded separately, no Meta IDs or duplicate resend');
 const stats=(await req('GET',yt+'/videos/'+a+'/status')).data;assert.equal(stats.statistics.views,'10');assert.equal(stats.statistics.likes,'2');assert.equal(stats.statistics.comments,null);pass('Read-only real API shape for video status and counts; unavailable values null');
 // Same bytes on a different source cannot be sent to same channel again.
 seedSource('duplicate',false,true);const dup=(await req('POST',board+'/fanout',input('duplicate'),201)).data.ids[0];await req('POST',row(dup)+'/approve',{});await req('POST',row(dup)+'/verify',{});await req('POST',row(dup)+'/publish',{confirm_live_publish:true},400);assert.equal(uploadStarts,1);pass('Identical media hash cannot be uploaded twice to same channel');
 // Session lost response: no retry, reconciliation lock.
 seedSource('second');const second=(await req('POST',board+'/fanout',input('second'),201)).data.ids[0];await req('POST',row(second)+'/approve',{});await req('POST',row(second)+'/verify',{});
 mode='uncertain';await req('POST',row(second)+'/publish',{confirm_live_publish:true},409);assert.equal(uploadStarts,2);assert.equal(putCalls,2);assert.equal((db.prepare('SELECT needs_reconciliation FROM destination_posts WHERE id=?').get(second) as any).needs_reconciliation,1);
 await req('POST',row(second)+'/verify',{},400);await req('POST',row(second)+'/publish',{confirm_live_publish:true},400);assert.equal(uploadStarts,2);pass('Uncertain transfer blocked until human reconciliation, never auto-retries');
 // Actual privacy mismatch: preserve acknowledged video ID, do not clear it with "not posted".
 seedSource('third');const third=(await req('POST',board+'/fanout',input('third',{...metadata,privacyStatus:'public'}),201)).data.ids[0];await req('POST',row(third)+'/approve',{});await req('POST',row(third)+'/verify',{});
 mode='wrong-privacy';currentVideo='B1234567890';await req('POST',row(third)+'/publish',{confirm_live_publish:true},409);
 assert.equal(getYoutubeResult(db,third)?.privacy_status,'private');await req('POST',row(third)+'/confirm-not-posted',{confirmed:true},400);assert.equal(uploadStarts,3);pass('Provider privacy differs: accepted ID retained, never mislabeled public or re-uploaded');
 const beforeDisconnect=networkCalls;await req('POST',yt+'/disconnect',{confirm:true});assert.equal((await req('GET',yt+'/status')).data.connected,false);assert.equal((db.prepare('SELECT COUNT(*) c FROM youtube_credentials').get() as any).c,0);assert.equal(networkCalls,beforeDisconnect);assert.ok(getYoutubeResult(db,a));pass('Disconnect removes encrypted credential and unpublished approvals, preserves upload history');
 // Low-level resumable test with 9 MiB synthetic bytes. Mock 308 progress exact offset.
 currentVideo='C1234567890';mode='ok';const startCount=uploadStarts,puts=putCalls;
 const payload={accessToken:'mock-access-secret',channelId:channel,buffer:Buffer.alloc(9*1024*1024),metadata,description:'Synthetic only'};
 await uploadYoutubeVideo(payload,mockFetch);assert.equal(uploadStarts,startCount+1);assert.equal(putCalls,puts+2);pass('Resumable protocol uses acknowledged byte range and second chunk');
 mode='bad-range';const p0=putCalls;await assert.rejects(uploadYoutubeVideo(payload,mockFetch));assert.equal(putCalls,p0+1);
 mode='unexpected-location';const p1=putCalls;await assert.rejects(uploadYoutubeVideo(payload,mockFetch));assert.equal(putCalls,p1);pass('Invalid progress and untrusted session endpoint both fail closed without another PUT');
 const old=destinationContentHash({assetMediaHash:'h',caption:'c',hashtags:'#h'});
 assert.equal(old,crypto.createHash('sha256').update(JSON.stringify(['h','c','#h'])).digest('hex'));pass('Existing Meta approval hashes unchanged');
 console.log('TEST SUMMARY: '+count+' passed; '+networkCalls+' mocked HTTPS requests; no real Google requests or live DB changes. QA directory '+qa);
}catch(e){console.error(e);process.exitCode=1;}finally{server.close();db.close();}
