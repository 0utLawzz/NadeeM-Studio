import type { Express, RequestHandler, Request, Response } from 'express';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { z } from 'zod';
import { destination, type Destination } from './destinations.ts';
import { encryptSecret,decryptSecret,getEncryptionKey,safeEqualHex,sha256Hex } from './crypto.ts';
import { youtubeConfig,makeYoutubePKCE,youtubeAuthorizationUrl,exchangeYoutubeCode,discoverYoutubeChannel,refreshYoutubeAccess,hasYoutubeScopes,youtubeMetadataSchema,fetchYoutubeVideoStatus,YOUTUBE_CHANNEL_ID,type YoutubeMetadata,type YoutubeChannel,type YoutubeGrant,type YoutubeUploadResult } from './youtubeClient.ts';

const now=()=>new Date().toISOString();
const nonceCookie='studio_youtube_oauth_nonce';
const callbackPath='/auth/youtube/callback';
const expiryMs=10*60*1000;
const attemptLimit=100;
const pending=new Map<string,Attempt>();
type YoutubeCredential={destination_id:string;channel_id:string;channel_title:string;refresh_token_encrypted:string;scopes_json:string;refresh_expires_at:string|null;verified_at:string;version:string;};
type PendingChannel={channel:YoutubeChannel;grant:Omit<YoutubeGrant,'accessToken'|'refreshToken'>;refreshEncrypted:string;};
type Attempt={destinationId:string;expectedChannel:string;ownerHash:string;nonceHash:string;verifier:string;createdAt:number;status:'waiting'|'processing'|'ready'|'failed';candidate?:PendingChannel;error?:string};

export function applyYoutubeSchema(db:Database.Database){
 db.exec(`CREATE TABLE IF NOT EXISTS youtube_credentials (
  destination_id TEXT PRIMARY KEY REFERENCES destinations(id),channel_id TEXT NOT NULL,channel_title TEXT NOT NULL,
  refresh_token_encrypted TEXT NOT NULL,scopes_json TEXT NOT NULL,refresh_expires_at TEXT,verified_at TEXT NOT NULL,version TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS youtube_post_metadata (
  destination_post_id TEXT PRIMARY KEY REFERENCES destination_posts(id),metadata_json TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS youtube_publish_results (
  destination_post_id TEXT PRIMARY KEY REFERENCES destination_posts(id),video_id TEXT NOT NULL UNIQUE,channel_id TEXT NOT NULL,
  privacy_status TEXT NOT NULL,upload_status TEXT NOT NULL,permalink_url TEXT NOT NULL,received_at TEXT NOT NULL,checked_at TEXT
 );
 CREATE TRIGGER IF NOT EXISTS protect_delete_youtube_post_metadata BEFORE DELETE ON youtube_post_metadata BEGIN SELECT RAISE(ABORT,'Studio history is protected.'); END;
 CREATE TRIGGER IF NOT EXISTS protect_delete_youtube_publish_results BEFORE DELETE ON youtube_publish_results BEGIN SELECT RAISE(ABORT,'Studio history is protected.'); END;`);
}
function getCredential(db:Database.Database,id:string){return db.prepare('SELECT * FROM youtube_credentials WHERE destination_id=?').get(id) as YoutubeCredential|undefined;}
function configured(){
 try{const cfg=youtubeConfig();if(!getEncryptionKey().status.persistent)throw Error('Set a persistent TOKEN_ENCRYPTION_KEY before connecting YouTube.');return {config:cfg,reason:null};}
 catch(e){return {config:null,reason:e instanceof Error?e.message:'YouTube not configured.'};}
}
function requireConfig(){const c=configured();if(!c.config)throw Error(c.reason||'YouTube not configured.');return c.config;}
function parseScopes(raw:string){try{const x=JSON.parse(raw);return Array.isArray(x)?x.filter(s=>typeof s==='string') as string[]:[];}catch{return [];}}
function usableCredential(db:Database.Database,d:Destination){
 if(d.platform!=='youtube_channel'||d.publisher!=='youtube_api'||!d.external_id||!YOUTUBE_CHANNEL_ID.test(d.external_id)||d.connection_status!=='verified'||!configured().config)return undefined;
 const c=getCredential(db,d.id);
 if(!c||c.channel_id!==d.external_id||!hasYoutubeScopes(parseScopes(c.scopes_json))||(c.refresh_expires_at&&Date.parse(c.refresh_expires_at)<=Date.now()))return undefined;
 return c;
}
export function youtubeConnectionStatus(db:Database.Database,d:Destination){
 const config=configured(),c=usableCredential(db,d);
 return {configured:!!config.config,connected:!!c,channelId:c?.channel_id||d.external_id||null,title:c?.channel_title||null,
  verifiedAt:c?.verified_at||null,scopes:c?parseScopes(c.scopes_json):[],redirectUri:config.config?.redirectUri||null,
  reason:config.reason||(c?null:'Authorize the exact registered YouTube channel.')};
}
export function getYoutubeMetadata(db:Database.Database,id:string):YoutubeMetadata|null{
 const r=db.prepare('SELECT metadata_json FROM youtube_post_metadata WHERE destination_post_id=?').get(id) as {metadata_json:string}|undefined;
 if(!r)return null;return youtubeMetadataSchema.parse(JSON.parse(r.metadata_json));
}
export function saveYoutubeMetadata(db:Database.Database,id:string,m:YoutubeMetadata){
 const canonical=youtubeMetadataSchema.parse(m);
 db.prepare('INSERT INTO youtube_post_metadata(destination_post_id,metadata_json) VALUES(?,?) ON CONFLICT(destination_post_id) DO UPDATE SET metadata_json=excluded.metadata_json').run(id,JSON.stringify(canonical));
}
export function getYoutubeResult(db:Database.Database,id:string){return db.prepare('SELECT * FROM youtube_publish_results WHERE destination_post_id=?').get(id) as {destination_post_id:string;video_id:string;channel_id:string;privacy_status:string;upload_status:string;permalink_url:string;received_at:string;checked_at:string|null}|undefined;}
export function recordYoutubeResult(db:Database.Database,id:string,result:YoutubeUploadResult){
 db.prepare('INSERT INTO youtube_publish_results(destination_post_id,video_id,channel_id,privacy_status,upload_status,permalink_url,received_at,checked_at) VALUES(?,?,?,?,?,?,?,?)').run(id,result.videoId,result.channelId,result.privacyStatus,result.uploadStatus,result.permalinkUrl,now(),now());
}
export async function getVerifiedYoutubeAccess(db:Database.Database,d:Destination,fetcher:typeof fetch=fetch){
 const c=usableCredential(db,d);if(!c)throw Error('No verified YouTube credential for this exact channel.');
 const cfg=requireConfig();
 // No access token is stored. Refresh only for explicit verification, status or publish requests.
 let grant:YoutubeGrant,channel:YoutubeChannel;
 try{
  grant=await refreshYoutubeAccess(cfg,decryptSecret(c.refresh_token_encrypted),parseScopes(c.scopes_json),fetcher);
  channel=await discoverYoutubeChannel(grant.accessToken,fetcher);
 }catch{
  // A transient read failure is not proof of a revoked grant. Mark not verified and fail closed until reauthorization.
  const still=getCredential(db,d.id);
  if(still?.version===c.version)db.prepare("UPDATE destinations SET connection_status='disconnected',updated_at=? WHERE id=? AND external_id=?").run(now(),d.id,c.channel_id);
  throw Error('YouTube connection could not be verified. Reconnect the exact channel.');
 }
 if(channel.id!==c.channel_id||channel.id!==d.external_id){
  if(getCredential(db,d.id)?.version===c.version)db.prepare("UPDATE destinations SET connection_status='conflict',updated_at=? WHERE id=?").run(now(),d.id);
  throw Error('Authenticated YouTube channel does not match the registered destination.');
 }
 const current=destination(db,d.id),latest=getCredential(db,d.id);
 if(!current||current.external_id!==d.external_id||current.connection_status!=='verified'||!latest||latest.version!==c.version)throw Error('YouTube connection changed. Verify again.');
 // Google may rotate the refresh token; update only if the connection version still matches.
 const version=grant.refreshToken?crypto.randomUUID():c.version;
 db.prepare('UPDATE youtube_credentials SET channel_title=?,refresh_token_encrypted=?,scopes_json=?,refresh_expires_at=?,verified_at=?,version=? WHERE destination_id=? AND version=?').run(channel.title,grant.refreshToken?encryptSecret(grant.refreshToken):c.refresh_token_encrypted,JSON.stringify(grant.scopes),grant.refreshExpiresAt||c.refresh_expires_at,now(),version,d.id,c.version);
 return {accessToken:grant.accessToken,channelId:channel.id,version};
}
export function youtubeCredentialStillCurrent(db:Database.Database,d:Destination,version:string){return usableCredential(db,d)?.version===version;}
function assertYoutubeDestination(db:Database.Database,id:string){
 const d=destination(db,id);
 if(!d||d.platform!=='youtube_channel'||d.publisher!=='youtube_api'||!d.external_id||!YOUTUBE_CHANNEL_ID.test(d.external_id))throw Error('Register an exact YouTube channel ID (UC plus 22 characters).');
 return d;
}
function ownerHash(req:Request){return sha256Hex(req.headers.authorization||'');}
function purgeAttempts(){for(const [id,a] of pending)if(Date.now()-a.createdAt>expiryMs)pending.delete(id);}
function activeAttempt(req:Request,d:Destination,attemptId:string){
 purgeAttempts();const a=pending.get(attemptId);
 if(!a||a.destinationId!==d.id||a.expectedChannel!==d.external_id||!safeEqualHex(a.ownerHash,ownerHash(req)))throw Error('Authorization attempt expired or belongs to another Studio session.');
 return a;
}
function callbackPage(res:Response,success:boolean){
 res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});
 res.status(success?200:400).type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>YouTube authorization</title><body style="font-family:system-ui;padding:24px">'+
 (success?'Authorization received. Return to Studio to check and explicitly confirm the exact channel.':'YouTube authorization could not be completed. Return to Studio and try again.')+'</body></html>');
}
function cookieOptions(secure:boolean){return {httpOnly:true,secure,sameSite:'lax' as const,path:callbackPath,maxAge:expiryMs};}
function hasInflight(db:Database.Database,id:string){return !!db.prepare("SELECT 1 FROM destination_posts WHERE destination_id=? AND status='publishing'").get(id);}
function invalidateDestinationApprovals(db:Database.Database,id:string,reason:string){
 db.prepare("UPDATE approvals SET invalidated_at=?,invalidated_reason=? WHERE entity_type='destination_post' AND invalidated_at IS NULL AND entity_id IN (SELECT id FROM destination_posts WHERE destination_id=? AND status NOT IN ('published','publishing'))").run(now(),reason,id);
 db.prepare("UPDATE destination_posts SET status='in_review',approved_at=NULL,approved_by=NULL,queue_position=NULL,planned_at=NULL,updated_at=? WHERE destination_id=? AND status NOT IN ('published','publishing','cancelled') AND needs_reconciliation=0").run(now(),id);
}
/** All /api routes inherit the main server's admin bearer gate; all mutations use exact same-origin. */
export function registerYoutubeRoutes(app:Express,sameOrigin:RequestHandler,db:Database.Database,fetcher:typeof fetch=fetch){
 applyYoutubeSchema(db);
 const route='/api/destinations/:id/youtube';
 const fail=(res:Response,e:unknown)=>res.status(400).json({error:e instanceof Error?e.message:'Could not complete YouTube request.'});
 app.get(route+'/status',(req,res)=>{try{res.set('Cache-Control','no-store').json(youtubeConnectionStatus(db,assertYoutubeDestination(db,req.params.id)));}catch(e){fail(res,e);}});
 app.post(route+'/oauth/start',sameOrigin,(req,res)=>{try{
  const d=assertYoutubeDestination(db,req.params.id),cfg=requireConfig();
  if(hasInflight(db,d.id))throw Error('A YouTube upload is in progress.');
  purgeAttempts();while(pending.size>=attemptLimit)pending.delete(pending.keys().next().value!);
  // Each new attempt supersedes only the same session+destination (not other admins).
  for(const [id,a] of pending)if(a.destinationId===d.id&&a.ownerHash===ownerHash(req))pending.delete(id);
  const attemptId=crypto.randomBytes(32).toString('hex'),nonce=crypto.randomBytes(32).toString('hex'),pkce=makeYoutubePKCE();
  pending.set(attemptId,{destinationId:d.id,expectedChannel:d.external_id!,ownerHash:ownerHash(req),nonceHash:sha256Hex(nonce),verifier:pkce.verifier,createdAt:Date.now(),status:'waiting'});
  res.cookie(nonceCookie,nonce,cookieOptions(cfg.secureCookie));res.set('Cache-Control','no-store').json({url:youtubeAuthorizationUrl(cfg,attemptId,pkce.challenge),attemptId});
 }catch(e){fail(res,e);}});
 // OAuth callback is a browser navigation, not an authenticated API mutation. One-time nonce and state,
 // PKCE, expected destination, TTL and original bearer binding are required before explicit connect.
 app.get([callbackPath,callbackPath+'/'],async(req,res)=>{
  const state=typeof req.query.state==='string'?req.query.state:'',code=typeof req.query.code==='string'?req.query.code:'';
  purgeAttempts();const a=pending.get(state),nonce=req.cookies?.[nonceCookie];
  if(!a||a.status!=='waiting'||typeof nonce!=='string'||!safeEqualHex(a.nonceHash,sha256Hex(nonce)))return callbackPage(res,false);
  a.status='processing';
  try{
   const cfg=requireConfig();res.clearCookie(nonceCookie,{...cookieOptions(cfg.secureCookie),maxAge:undefined});
   if(req.query.error||!code)throw Error('Google authorization was cancelled or denied.');
   const d=assertYoutubeDestination(db,a.destinationId);if(d.external_id!==a.expectedChannel)throw Error('Destination changed during authorization.');
   const grant=await exchangeYoutubeCode(cfg,code,a.verifier,fetcher);const channel=await discoverYoutubeChannel(grant.accessToken,fetcher);
   if(channel.id!==a.expectedChannel)throw Error('Google returned a different YouTube channel. Choose the exact channel/Brand Account registered in Studio.');
   if(pending.get(state)!==a)throw Error('Authorization attempt no longer active.');
   a.candidate={channel,grant:{scopes:grant.scopes,refreshExpiresAt:grant.refreshExpiresAt},refreshEncrypted:encryptSecret(grant.refreshToken!)};
   a.status='ready';a.verifier='';a.nonceHash='';return callbackPage(res,true);
  }catch(e){a.status='failed';a.error=e instanceof Error?e.message:'Authorization failed.';a.candidate=undefined;a.verifier='';a.nonceHash='';return callbackPage(res,false);}
 });
 app.get(route+'/oauth/pending/:attemptId',(req,res)=>{try{
  const d=assertYoutubeDestination(db,req.params.id),a=activeAttempt(req,d,req.params.attemptId);
  res.set('Cache-Control','no-store').json({status:a.status,channel:a.status==='ready'?a.candidate?.channel:null,error:a.status==='failed'?a.error:null});
 }catch(e){fail(res,e);}});
 app.post(route+'/oauth/connect',sameOrigin,(req,res)=>{try{
  const d=assertYoutubeDestination(db,req.params.id);requireConfig();
  const x=z.object({attemptId:z.string().regex(/^[a-f0-9]{64}$/),channelId:z.string().regex(YOUTUBE_CHANNEL_ID),confirm:z.literal(true)}).strict().parse(req.body);
  const a=activeAttempt(req,d,x.attemptId),candidate=a.candidate;
  if(a.status!=='ready'||!candidate||candidate.channel.id!==x.channelId||d.external_id!==x.channelId)throw Error('Confirm the exact discovered and registered channel ID.');
  if(hasInflight(db,d.id))throw Error('A YouTube upload is in progress.');
  db.transaction(()=>{
   const old=getCredential(db,d.id);
   if(old&&old.channel_id!==x.channelId)invalidateDestinationApprovals(db,d.id,'YouTube credential account changed');
   db.prepare(`INSERT INTO youtube_credentials(destination_id,channel_id,channel_title,refresh_token_encrypted,scopes_json,refresh_expires_at,verified_at,version) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(destination_id) DO UPDATE SET channel_id=excluded.channel_id,channel_title=excluded.channel_title,refresh_token_encrypted=excluded.refresh_token_encrypted,scopes_json=excluded.scopes_json,refresh_expires_at=excluded.refresh_expires_at,verified_at=excluded.verified_at,version=excluded.version`).run(d.id,x.channelId,candidate.channel.title,candidate.refreshEncrypted,JSON.stringify(candidate.grant.scopes),candidate.grant.refreshExpiresAt||null,now(),crypto.randomUUID());
   db.prepare("UPDATE destinations SET connection_status='verified',updated_at=? WHERE id=? AND external_id=?").run(now(),d.id,x.channelId);
  })();
  pending.delete(x.attemptId);res.json(youtubeConnectionStatus(db,destination(db,d.id)!));
 }catch(e){fail(res,e);}});
 app.post(route+'/disconnect',sameOrigin,(req,res)=>{try{
  const d=assertYoutubeDestination(db,req.params.id);
  if(req.body?.confirm!==true)throw Error('Explicitly confirm disconnecting this Studio credential.');
  if(hasInflight(db,d.id))throw Error('A YouTube upload is in progress.');
  db.transaction(()=>{
   invalidateDestinationApprovals(db,d.id,'YouTube connection disconnected');
   db.prepare('DELETE FROM youtube_credentials WHERE destination_id=?').run(d.id);
   db.prepare("UPDATE destinations SET connection_status='disconnected',updated_at=? WHERE id=?").run(now(),d.id);
  })();
  for(const [key,a] of pending)if(a.destinationId===d.id)pending.delete(key);
  res.json({ok:true,connected:false,notice:'Studio credential removed. To revoke the Google grant, use Google Account third-party connections.'});
 }catch(e){fail(res,e);}});
 // Read-only video status and basic public/owner statistics, always bound to the exact verified channel.
 // No extra Analytics scope is silently added, no metrics are fabricated or retained.
 app.get(route+'/videos/:postId/status',async(req,res)=>{try{
  const d=assertYoutubeDestination(db,req.params.id);
  const r=getYoutubeResult(db,req.params.postId),row=db.prepare('SELECT destination_id FROM destination_posts WHERE id=?').get(req.params.postId) as {destination_id:string}|undefined;
  if(!r||row?.destination_id!==d.id||r.channel_id!==d.external_id)throw Error('No acknowledged YouTube video for this destination.');
  const access=await getVerifiedYoutubeAccess(db,d,fetcher);
  const v=await fetchYoutubeVideoStatus(access.accessToken,r.video_id,access.channelId,fetcher);
  if(!youtubeCredentialStillCurrent(db,destination(db,d.id)!,access.version))throw Error('Channel connection changed.');
  res.set('Cache-Control','no-store').json(v);
 }catch(e){fail(res,e);}});
}
