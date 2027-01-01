import type { Express, RequestHandler, Response } from 'express';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { destination, destinationInventory, ensureDefault, saveDestination, syncDefaultConnection, type Destination, PLATFORMS } from './destinations.ts';
import { destinationContentHash, KARACHI_OFFSET_MS, ROLLING_WINDOW_MS, slotsToFill } from './destinationRules.ts';
import { getDb, UPLOADS_DIR, getMetaApiVersion, isDryRunEnabled, type ProfileRow, type PostRow, logActivity } from './db.ts';
import { recordApproval, hasValidApproval, invalidatePostApprovals } from './approvals.ts';
import { decryptSecret, redactText } from './crypto.ts';
import { publishReelThreePhase } from './metaClient.ts';
import { youtubeMetadataSchema,youtubeDescription,uploadYoutubeVideo,type YoutubeMetadata } from './youtubeClient.ts';
import { registerYoutubeRoutes,youtubeConnectionStatus,getYoutubeMetadata,saveYoutubeMetadata,getYoutubeResult,recordYoutubeResult,getVerifiedYoutubeAccess,youtubeCredentialStillCurrent } from './youtubeRoutes.ts';

const stamp=()=>new Date().toISOString();
const actor=(res:Response)=>String(res.locals['actor']||'Studio Admin');
type Asset={id:string;brand_profile_id:string;kind:string;title:string;media_filename:string|null;media_hash:string|null;status:string;is_sample:number;legacy_post_id:string|null;final_approved_at:string|null;};
type DestPost={id:string;asset_id:string;destination_id:string;caption:string;hashtags:string;content_hash:string;status:string;planned_at:string|null;needs_reconciliation:number;meta_post_id:string|null;meta_video_id:string|null;queue_position:number|null;approved_at:string|null;legacy_post_id:string|null;};
const media=(filename:string|null)=>{
 if(!filename||path.basename(filename)!==filename||!filename.toLowerCase().endsWith('.mp4'))throw Error('A local MP4 is required.');
 const p=path.join(UPLOADS_DIR,filename);
 const b=fs.readFileSync(p);if(b.length<1024||b.length>100*1024*1024||b.subarray(4,8).toString()!=='ftyp')throw Error('Invalid MP4 size or signature.');
 return {p,b,hash:crypto.createHash('sha256').update(b).digest('hex')};
};
const getAsset=(db:Database.Database,id:string)=>db.prepare('SELECT * FROM reel_assets WHERE id=?').get(id) as Asset|undefined;
const getPost=(db:Database.Database,id:string)=>db.prepare('SELECT * FROM destination_posts WHERE id=?').get(id) as DestPost|undefined;
function approvedContext(db:Database.Database,id:string,allowMissingYoutubeMetadata=false){
 const row=getPost(db,id); if(!row||row.legacy_post_id)throw Error('Destination post not found.');
 const d=destination(db,row.destination_id); const a=getAsset(db,row.asset_id);
 if(!d||!a)throw Error('Missing destination or reel.');
 if(!d.is_active)throw Error('Destination paused.');
 if(a.is_sample||a.status!=='approved'||!a.media_hash||!hasValidApproval(db,a.id,a.media_hash,['final_approve']))throw Error('Final reel approval required.');
 if(a.brand_profile_id!==d.profile_id)throw Error('Cross-brand reuse needs explicit permission and is not supported by this screen.');
 const file=media(a.media_filename);
 const youtubeMetadata=d.publisher==='youtube_api'?getYoutubeMetadata(db,row.id):null;
 if(d.publisher==='youtube_api'&&!youtubeMetadata&&!allowMissingYoutubeMetadata)throw Error('Explicit YouTube metadata required. Edit the account draft.');
 if(youtubeMetadata)youtubeDescription(row.caption,row.hashtags);
 if(file.hash!==a.media_hash||row.content_hash!==destinationContentHash({assetMediaHash:file.hash,caption:row.caption,hashtags:row.hashtags,youtubeMetadata}))throw Error('Media, caption or YouTube metadata changed; approve again.');
 return {row,d,a,file,youtubeMetadata};
}
const bodySchema=z.object({caption:z.string().trim().min(1).max(2200),hashtags:z.string().max(500).default(''),youtube_metadata:youtubeMetadataSchema.optional()}).refine(x=>[x.caption,x.hashtags].filter(Boolean).join('\n\n').length<=2200,{message:'Caption and hashtags combined must be at most 2200 characters.'});
const draftHash=(a:Asset,caption:string,hashtags:string,youtubeMetadata:YoutubeMetadata|null=null)=>destinationContentHash({assetMediaHash:a.media_hash,caption,hashtags,youtubeMetadata});
function accountPayload(d:Destination,input:unknown){
 const c=bodySchema.parse(input);
 if(d.publisher==='youtube_api'){
  if(!c.youtube_metadata)throw Error('YouTube title, visibility, category, and explicit audience/synthetic-media declarations are required.');
  youtubeDescription(c.caption,c.hashtags);
 }else if(c.youtube_metadata)throw Error('YouTube metadata only belongs to YouTube drafts.');
 return c;
}
function invalidate(db:Database.Database,id:string,reason:string){db.prepare('UPDATE approvals SET invalidated_at=?,invalidated_reason=? WHERE entity_id=? AND invalidated_at IS NULL').run(stamp(),reason,id);}
function plan(db:Database.Database,d:Destination,force=false,now=Date.now()){
 if(!d.is_active)return 0;
 const quota=destinationInventory(db,d,now);let remain=force?Math.max(0,d.weekly_target-quota.count):quota.fillable;if(!remain)return 0;
 const until=now+ROLLING_WINDOW_MS;const occupied=new Set((db.prepare("SELECT planned_at FROM destination_posts WHERE destination_id=? AND status IN ('planned','approved','scheduled','publishing','dry_run_verified') AND planned_at IS NOT NULL").all(d.id) as {planned_at:string}[]).map(x=>x.planned_at));
 const candidates=(db.prepare("SELECT * FROM destination_posts WHERE destination_id=? AND legacy_post_id IS NULL AND status IN ('approved','dry_run_verified') AND planned_at IS NULL AND needs_reconciliation=0 ORDER BY queue_position ASC,approved_at ASC,id ASC").all(d.id) as DestPost[]).filter(x=>{try{approvedContext(db,x.id);return hasValidApproval(db,x.id,x.content_hash,['queue_approve']);}catch{return false;}});
 let n=0;
 const today=new Date(now+KARACHI_OFFSET_MS).toISOString().slice(0,10);
 for(let day=0;day<=7&&remain&&candidates.length;day++){
  const date=new Date(Date.parse(today+'T00:00:00Z')+day*86400000).toISOString().slice(0,10);
  for(const t of d.slot_times.split(',').sort()){
   if(!remain||!candidates.length)break;
   const slot=new Date(date+'T'+t+':00+05:00').toISOString();const ms=Date.parse(slot);
   if(ms<now||ms>=until||occupied.has(slot))continue;
   const item=candidates.shift()!;db.prepare("UPDATE destination_posts SET status='scheduled',planned_at=?,updated_at=? WHERE id=?").run(slot,stamp(),item.id);
   occupied.add(slot);n++;remain--;
  }
 }
 return n;
}
function currentCredential(db:Database.Database,d:Destination){
 if(d.publisher!=='direct_meta'||d.platform!=='facebook_page'||!d.external_id||d.connection_status==='conflict')return undefined;
 const matches=(db.prepare("SELECT * FROM profiles WHERE page_id=? AND connection_status='verified' AND token_encrypted IS NOT NULL").all(d.external_id) as ProfileRow[]).filter(p=>!p.token_expires_at||Date.parse(p.token_expires_at)>Date.now());
 return matches.length===1?matches[0]:undefined;
}

export function registerDestinationRoutes(app:Express,sameOrigin:RequestHandler,options:{youtubeFetcher?:typeof fetch}={}){
 const db=getDb();
 registerYoutubeRoutes(app,sameOrigin,db,options.youtubeFetcher);
 db.prepare("UPDATE destination_posts SET status='failed',needs_reconciliation=1,last_error='Interrupted publishing; check destination before retry.',updated_at=? WHERE status='publishing'").run(stamp());
 const auto=setInterval(()=>{try{
  for(const d of db.prepare("SELECT d.* FROM destinations d JOIN studio_pipeline_settings s ON d.profile_id=s.profile_id WHERE d.is_active=1 AND s.publish_auto=1").all() as Destination[]) db.transaction(()=>plan(db,d))();
 }catch(e){console.error('Destination planner cycle:',e instanceof Error?e.message:'failed');}},5000);auto.unref();
 function fail(res:Response,e:unknown){res.status(400).json({error:redactText(e instanceof Error?e.message:'Could not complete request.')});}
 const list=(pid:string)=>{
  syncDefaultConnection(db,pid);
  return (db.prepare('SELECT * FROM destinations WHERE profile_id=? ORDER BY legacy_default DESC,created_at ASC').all(pid) as Destination[]).map(d=>({...d,connection_status:d.publisher==='direct_meta'&&currentCredential(db,d)?'verified':d.publisher==='youtube_api'?(youtubeConnectionStatus(db,d).connected?'verified':d.connection_status==='conflict'?'conflict':'disconnected'):d.publisher==='manual'?'manual':d.connection_status==='verified'?'disconnected':d.connection_status,inventory:destinationInventory(db,d)}));
 };
 app.get('/api/profiles/:profileId/destinations',(req,res)=>{try{res.json({destinations:list(req.params.profileId),platforms:PLATFORMS});}catch(e){fail(res,e);}});
 app.post('/api/profiles/:profileId/destinations',sameOrigin,(req,res)=>{try{ensureDefault(db,req.params.profileId);const d=saveDestination(db,{...req.body,profile_id:req.params.profileId});logActivity(db,{level:'info',category:'destinations',profileId:d.profile_id,message:'Created publishing destination '+d.label});res.status(201).json({destination:d});}catch(e){fail(res,e);}});
 app.patch('/api/destinations/:id',sameOrigin,(req,res)=>{try{
  const old=destination(db,req.params.id);if(!old)throw Error('Destination not found.');
  if(['profile_id','platform','publisher'].some(k=>k in (req.body||{})))throw Error('Platform and sending method cannot be changed. Add a new account instead.');
  const p=z.object({label:z.string().optional(),external_id:z.string().nullable().optional(),weekly_target:z.number().optional(),low_water_pct:z.union([z.literal(10),z.literal(25)]).optional(),slot_times:z.string().optional()}).strict().parse(req.body);
  if(!Object.keys(p).length)throw Error('No changes submitted.');
  const d=saveDestination(db,{...old,...p,is_active:!!old.is_active},old.id);
  if(d.legacy_default)db.prepare('UPDATE studio_pipeline_settings SET publish_target=?,target=?,low_water_pct=?,low=?,times=? WHERE profile_id=?').run(d.weekly_target,d.weekly_target,d.low_water_pct,d.low_water_pct,d.slot_times,d.profile_id);
  res.json({destination:d});
 }catch(e){fail(res,e);}});
 for(const action of ['pause','resume'])app.post('/api/destinations/:id/'+action,sameOrigin,(req,res)=>{try{
  const old=destination(db,req.params.id);if(!old)throw Error('Destination not found.');
  const d=saveDestination(db,{...old,is_active:action==='resume'},old.id);
  res.json({destination:d});
 }catch(e){fail(res,e);}});
 app.get('/api/profiles/:profileId/destination-board',(req,res)=>{try{
  const pid=req.params.profileId;
  const destinations=list(pid);
  const source=db.prepare("SELECT id,title,caption,hashtags,media_filename,media_url,status,approved_at FROM posts p WHERE profile_id=? AND media_type='reel' AND is_sample=0 AND status IN ('approved','dry_run_verified') AND meta_post_id IS NULL AND meta_video_id IS NULL AND needs_reconciliation=0 AND EXISTS(SELECT 1 FROM approvals a WHERE a.entity_id=p.id AND a.action='final_approve' AND a.content_hash=p.content_hash AND a.invalidated_at IS NULL) ORDER BY approved_at").all(pid);
  const posts=(db.prepare("SELECT dp.*,a.title,a.media_filename,a.status AS asset_status,d.label AS destination_label,d.publisher AS destination_publisher FROM destination_posts dp JOIN reel_assets a ON dp.asset_id=a.id JOIN destinations d ON dp.destination_id=d.id WHERE d.profile_id=? AND dp.legacy_post_id IS NULL ORDER BY COALESCE(dp.planned_at,dp.created_at) ASC").all(pid) as (DestPost&{destination_publisher:string})[]).map(p=>({...p,youtube_metadata:p.destination_publisher==='youtube_api'?getYoutubeMetadata(db,p.id):null,youtube_result:p.destination_publisher==='youtube_api'?getYoutubeResult(db,p.id)||null:null}));
  res.json({destinations,source,posts,dry_run:isDryRunEnabled(db)});
 }catch(e){fail(res,e);}});
 // Bind the approved local MP4 to its actual bytes, and create account-specific drafts.
 app.post('/api/destination-board/fanout',sameOrigin,(req,res)=>{try{
  const x=z.object({post_id:z.string(),destinations:z.array(z.object({id:z.string(),caption:z.string(),hashtags:z.string().default(''),youtube_metadata:youtubeMetadataSchema.optional()})).min(1).max(56)}).parse(req.body);
  if(new Set(x.destinations.map(y=>y.id)).size!==x.destinations.length)throw Error('Select each destination only once.');
  const p=db.prepare('SELECT * FROM posts WHERE id=?').get(x.post_id) as PostRow|undefined;
  if(!p||p.is_sample||p.media_type!=='reel'||!['approved','dry_run_verified'].includes(p.status)||p.meta_post_id||p.meta_video_id||p.needs_reconciliation||!hasValidApproval(db,p.id,p.content_hash,['final_approve']))throw Error('Choose a final-approved unpublished real reel.');
  const f=media(p.media_filename);
  const id='asset_legacy_'+p.id;const a0=getAsset(db,id);if(a0?.status==='approved'&&a0.media_hash!==f.hash)throw Error('Reel bytes changed. Return for a new render.');
  const ids=db.transaction(()=>{
   if(!a0)db.prepare("INSERT INTO reel_assets(id,brand_profile_id,kind,title,media_filename,media_hash,status,is_sample,legacy_post_id,created_at,updated_at) VALUES(?,?,?,?,?,?,'approved',0,?,?,?)").run(id,p.profile_id,p.media_type,p.title,p.media_filename,f.hash,p.id,stamp(),stamp());
   else db.prepare("UPDATE reel_assets SET media_filename=?,media_hash=?,status='approved',updated_at=? WHERE id=?").run(p.media_filename,f.hash,stamp(),id);
   db.prepare("UPDATE reel_assets SET final_approved_at=COALESCE(final_approved_at,?),final_approved_by=COALESCE(final_approved_by,?) WHERE id=?").run(stamp(),actor(res),id);
   if(!hasValidApproval(db,id,f.hash,['final_approve']))recordApproval(db,{entityType:'reel_asset',entityId:id,action:'final_approve',actor:actor(res),contentHash:f.hash,note:'Confirmed rendered file for account-specific queue'});
   const a=getAsset(db,id)!;
   const result=x.destinations.map(y=>{
    const d=destination(db,y.id);if(!d||!d.is_active||d.profile_id!==p.profile_id)throw Error('Select an active account for the same brand.');
    const c=accountPayload(d,y);const h=draftHash(a,c.caption,c.hashtags,c.youtube_metadata||null);
    const old=db.prepare('SELECT * FROM destination_posts WHERE asset_id=? AND destination_id=?').get(id,d.id) as DestPost|undefined;
    if(old&&!old.legacy_post_id)throw Error('This reel is already queued for '+d.label+'.');
    if(old&&(old.meta_post_id||old.meta_video_id||old.needs_reconciliation||old.status==='published'))throw Error('Publishing history already exists for '+d.label+'.');
    const dp=old?.id||'dp_'+crypto.randomUUID();const idem=crypto.createHash('sha256').update(d.id+'|'+id+'|'+h).digest('hex');
    if(old)db.prepare("UPDATE destination_posts SET legacy_post_id=NULL,caption=?,hashtags=?,content_hash=?,idempotency_key=?,status='planned',planned_at=NULL,updated_at=? WHERE id=?").run(c.caption,c.hashtags,h,idem,stamp(),dp);
    else db.prepare("INSERT INTO destination_posts(id,asset_id,destination_id,caption,hashtags,content_hash,status,idempotency_key,created_at,updated_at) VALUES(?,?,?,?,?,?,'planned',?,?,?)").run(dp,id,d.id,c.caption,c.hashtags,h,idem,stamp(),stamp());
    if(c.youtube_metadata)saveYoutubeMetadata(db,dp,c.youtube_metadata);
    return dp;
   });
   db.prepare("UPDATE studio_intake SET stage='planned',planned_at=NULL,updated_at=? WHERE post_id=? AND stage='approved'").run(stamp(),p.id);
   return result;
  })();res.status(201).json({ids});
 }catch(e){fail(res,e);}});

 app.post('/api/destination-board/posts/:id/return-reel',sameOrigin,(req,res)=>{try{
  const note=z.string().trim().min(3).max(500).parse(req.body?.note);
  const row=getPost(db,req.params.id);const a=row?getAsset(db,row.asset_id):undefined;
  if(!row||!a||!a.legacy_post_id||a.status!=='approved')throw Error('Approved reel not found.');
  if(db.prepare("SELECT 1 FROM destination_posts WHERE asset_id=? AND (status='publishing' OR needs_reconciliation=1)").get(a.id))throw Error('Resolve outstanding publishing outcomes before returning this reel.');
  db.transaction(()=>{
   invalidate(db,a.id,'reel returned for revision');invalidatePostApprovals(db,a.legacy_post_id!,'reel returned for revision: '+note);
   db.prepare("UPDATE reel_assets SET status='returned',updated_at=? WHERE id=?").run(stamp(),a.id);
   const intake=db.prepare('SELECT id FROM studio_intake WHERE post_id=?').get(a.legacy_post_id) as {id:string}|undefined;
   if(intake){invalidate(db,intake.id,'reel returned for revision');db.prepare("UPDATE studio_intake SET stage='intake',post_id=NULL,planned_at=NULL,revision_note=?,updated_at=? WHERE id=?").run(note,stamp(),intake.id);}
   db.prepare("UPDATE posts SET stage='production',status='draft',last_error=?,updated_at=? WHERE id=? AND status NOT IN ('published','publishing')").run(note,stamp(),a.legacy_post_id);
  })();res.json({ok:true});
 }catch(e){fail(res,e);}});
 app.patch('/api/destination-board/posts/:id',sameOrigin,(req,res)=>{try{
  const ctx=approvedContext(db,req.params.id,true);
  const {row,a,d}=ctx;const c=accountPayload(d,req.body);if(['published','publishing','cancelled'].includes(row.status)||row.needs_reconciliation||getYoutubeResult(db,row.id))throw Error('This item cannot be edited.');
  const h=draftHash(a,c.caption,c.hashtags,c.youtube_metadata||null);if(h!==row.content_hash)db.transaction(()=>{
   if(c.youtube_metadata)saveYoutubeMetadata(db,row.id,c.youtube_metadata);
   invalidate(db,row.id,'destination caption changed');db.prepare("UPDATE destination_posts SET caption=?,hashtags=?,content_hash=?,status='planned',approved_at=NULL,approved_by=NULL,queue_position=NULL,planned_at=NULL,updated_at=? WHERE id=?").run(c.caption,c.hashtags,h,stamp(),row.id);
  })();res.json({ok:true});
 }catch(e){fail(res,e);}});
 app.post('/api/destination-board/posts/:id/approve',sameOrigin,(req,res)=>{try{
  const {row,d}=approvedContext(db,req.params.id);if(!['planned','in_review','approved'].includes(row.status)||row.needs_reconciliation)throw Error('Not awaiting account approval.');
  db.transaction(()=>{
   if(!hasValidApproval(db,row.id,row.content_hash,['queue_approve']))recordApproval(db,{entityType:'destination_post',entityId:row.id,action:'queue_approve',actor:actor(res),contentHash:row.content_hash});
   const n=(db.prepare('SELECT COALESCE(MAX(queue_position),0)+1 AS n FROM destination_posts WHERE destination_id=?').get(d.id) as {n:number}).n;
   db.prepare("UPDATE destination_posts SET status='approved',approved_at=COALESCE(approved_at,?),approved_by=?,queue_position=COALESCE(queue_position,?),updated_at=? WHERE id=?").run(stamp(),actor(res),n,stamp(),row.id);
  })();res.json({ok:true});
 }catch(e){fail(res,e);}});
 app.post('/api/destinations/:id/plan',sameOrigin,(req,res)=>{try{const d=destination(db,req.params.id);if(!d||!d.is_active)throw Error('Destination paused or missing.');res.json({count:db.transaction(()=>plan(db,d,req.body?.force===true))()});}catch(e){fail(res,e);}});
 app.post('/api/destination-board/posts/:id/verify',sameOrigin,async(req,res)=>{try{
  const {row,d}=approvedContext(db,req.params.id);if(!['approved','scheduled','dry_run_verified','failed'].includes(row.status)||row.needs_reconciliation||!hasValidApproval(db,row.id,row.content_hash,['queue_approve']))throw Error('Account approval required.');
  if(getYoutubeResult(db,row.id))throw Error('YouTube already acknowledged this upload. Check the external video status.');
  let verified=!!currentCredential(db,d);
  if(d.publisher==='youtube_api'&&youtubeConnectionStatus(db,d).connected){
   try{await getVerifiedYoutubeAccess(db,d,options.youtubeFetcher);verified=true;}catch{verified=false;}
  }
  const latest=approvedContext(db,row.id);
  if(latest.row.content_hash!==row.content_hash||latest.d.external_id!==d.external_id||!['approved','scheduled','dry_run_verified','failed'].includes(latest.row.status)||latest.row.needs_reconciliation||!hasValidApproval(db,row.id,row.content_hash,['queue_approve']))throw Error('Approval or account changed; verify again.');
  db.prepare("UPDATE destination_posts SET status='dry_run_verified',updated_at=? WHERE id=?").run(stamp(),row.id);res.json({ok:true,payload_verified:true,connection_verified:verified,external_published:false});
 }catch(e){fail(res,e);}});
 // Deliberately manual-only live call. No scheduled timer sends externally.
 app.post('/api/destination-board/posts/:id/publish',sameOrigin,async(req,res)=>{try{
  const {row,d,file,youtubeMetadata}=approvedContext(db,req.params.id);
  if(isDryRunEnabled(db))throw Error('Dry-run is locked. No external post sent.');
  if(req.body?.confirm_live_publish!==true)throw Error('Explicit live consent is required.');
  if(row.status!=='dry_run_verified'||!hasValidApproval(db,row.id,row.content_hash,['queue_approve'])||row.needs_reconciliation||row.meta_post_id||row.meta_video_id)throw Error('Current account approval and dry-run verification required.');
  if(getYoutubeResult(db,row.id))throw Error('YouTube already acknowledged this video; a duplicate upload is blocked.');
  let token:string;let youtubeAccess:Awaited<ReturnType<typeof getVerifiedYoutubeAccess>>|null=null;
  if(d.publisher==='youtube_api'){
   if(!youtubeMetadata||!d.external_id)throw Error('YouTube destination metadata and exact channel identity required.');
   youtubeAccess=await getVerifiedYoutubeAccess(db,d,options.youtubeFetcher);token=youtubeAccess.accessToken;
  }else{
   const p=currentCredential(db,d);if(!p||!p.token_encrypted||!d.external_id)throw Error('No verified unique Meta credential for this exact Facebook Page.');
   token=decryptSecret(p.token_encrypted);
  }
  const claim=db.transaction(()=>{
   const latest=approvedContext(db,row.id);
   if(isDryRunEnabled(db)||latest.row.status!=='dry_run_verified'||latest.row.content_hash!==row.content_hash||latest.d.external_id!==d.external_id||latest.row.needs_reconciliation||!hasValidApproval(db,row.id,row.content_hash,['queue_approve'])||getYoutubeResult(db,row.id))throw Error('Account, bytes, consent or approval changed; verify again.');
   if(youtubeAccess&&!youtubeCredentialStillCurrent(db,latest.d,youtubeAccess.version))throw Error('YouTube connection changed; verify again.');
   if(db.prepare("SELECT 1 FROM destination_posts dp JOIN reel_assets a ON a.id=dp.asset_id WHERE dp.destination_id=? AND dp.id<>? AND a.media_hash=? AND (dp.status IN ('publishing','published') OR dp.needs_reconciliation=1)").get(d.id,row.id,file.hash))throw Error('Duplicate media already published, pending reconciliation, or in flight for this destination.');
   const n=db.prepare("UPDATE destination_posts SET status='publishing',updated_at=? WHERE id=? AND status='dry_run_verified' AND needs_reconciliation=0 AND meta_post_id IS NULL AND meta_video_id IS NULL").run(stamp(),row.id).changes;
   if(n)recordApproval(db,{entityType:'destination_post',entityId:row.id,action:'live_consent',actor:actor(res),contentHash:row.content_hash});
   return n;
  })();if(claim!==1)throw Error('Publishing is already in progress.');
  try{
   if(youtubeAccess&&youtubeMetadata){
    const result=await uploadYoutubeVideo({accessToken:token,channelId:youtubeAccess.channelId,buffer:file.b,metadata:youtubeMetadata,description:youtubeDescription(row.caption,row.hashtags)},options.youtubeFetcher);
    const acknowledged=result.privacyStatus===youtubeMetadata.privacyStatus&&!['failed','rejected','deleted','unknown'].includes(result.uploadStatus);
    db.transaction(()=>{
     recordYoutubeResult(db,row.id,result);
     db.prepare("UPDATE destination_posts SET status=?,needs_reconciliation=?,last_error=?,published_at=?,updated_at=? WHERE id=?").run(acknowledged?'published':'failed',acknowledged?0:1,acknowledged?null:'YouTube accepted a video ID but visibility or processing status needs review.',acknowledged?stamp():null,stamp(),row.id);
    })();
    logActivity(db,{level:'info',category:'destination_publish',profileId:d.profile_id,message:'YouTube acknowledged video '+result.videoId+' on '+d.label+' ('+result.privacyStatus+', '+result.uploadStatus+')'});
    if(!acknowledged){res.status(409).json({error:'YouTube accepted the video ID but actual visibility or processing status differs. Check YouTube Studio; do not upload again.',videoId:result.videoId,permalinkUrl:result.permalinkUrl,privacyStatus:result.privacyStatus,uploadStatus:result.uploadStatus});return;}
    res.json({ok:true,provider:'youtube',videoId:result.videoId,permalinkUrl:result.permalinkUrl,privacyStatus:result.privacyStatus,uploadStatus:result.uploadStatus});return;
   }
   const result=await publishReelThreePhase({version:getMetaApiVersion(db),pageId:d.external_id,pageToken:token,buffer:file.b,fileSize:file.b.length,description:[row.caption,row.hashtags].filter(Boolean).join('\n\n')});
   if(!result.videoId)throw Error('Meta did not return a video ID.');
   db.prepare("UPDATE destination_posts SET status='published',meta_post_id=?,meta_video_id=?,meta_permalink_url=?,published_at=?,updated_at=? WHERE id=?").run(result.postId,result.videoId,result.permalinkUrl,stamp(),stamp(),row.id);
   logActivity(db,{level:'info',category:'destination_publish',profileId:d.profile_id,message:'Meta acknowledged reel '+result.videoId+' on '+d.label});
   res.json({ok:true,videoId:result.videoId,permalinkUrl:result.permalinkUrl});
  }catch(e){
   db.prepare("UPDATE destination_posts SET status='failed',needs_reconciliation=1,last_error=?,updated_at=? WHERE id=?").run(redactText(e instanceof Error?e.message:'Unknown outcome'),stamp(),row.id);
   res.status(409).json({error:'Publishing outcome uncertain. Check '+(d.publisher==='youtube_api'?'YouTube Studio':'Facebook')+' before any retry.'});
  }
 }catch(e){fail(res,e);}});
 app.post('/api/destination-board/posts/:id/confirm-not-posted',sameOrigin,(req,res)=>{try{
  const row=getPost(db,req.params.id);if(!row||row.status!=='failed'||!row.needs_reconciliation||req.body?.confirmed!==true||getYoutubeResult(db,row.id))throw Error('Confirm you checked the destination and the reel was not posted. An acknowledged video ID cannot be cleared.');
  db.prepare("UPDATE destination_posts SET needs_reconciliation=0,updated_at=? WHERE id=?").run(stamp(),row.id);res.json({ok:true});
 }catch(e){fail(res,e);}});
}
