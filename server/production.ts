import type { Express, RequestHandler } from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { DATA_DIR, UPLOADS_DIR, computeContentHash, getDb, logActivity, type ProfileRow } from './db.ts';

const specSchema=z.object({profileId:z.string().min(1).max(160),title:z.string().trim().min(2).max(120),lines:z.array(z.string().trim().min(1).max(140)).min(1).max(8),duration:z.number().int().min(6).max(60),theme:z.enum(['reflection','gold','brandex']),caption:z.string().max(2200).default(''),hashtags:z.string().max(500).default('')}).refine(v=>v.duration/(v.lines.length+1)>=1.5,{message:'Allow at least 1.5 seconds for each card.'});
type Spec=z.infer<typeof specSchema>;
type Item={id:string;profile_id:string;spec:string;stage:string;image:string|null;audio:string|null;post_id:string|null;planned_at:string|null;error:string|null;started_at:string|null;updated_at:string;created_at:string};
type Settings={profile_id:string;target:number;low:number;render_auto:number;publish_auto:number;render_refilling:number;publish_refilling:number;times:string};
const settingsSchema=z.object({target:z.number().int().min(1).max(28),low:z.number().int().min(5).max(50),render_auto:z.boolean(),publish_auto:z.boolean(),times:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(,([01]\d|2[0-3]):[0-5]\d){0,3}$/)}).refine(s=>new Set(s.times.split(',')).size===s.times.split(',').length,{message:'Posting times must be distinct.'});
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:2}}).fields([{name:'image',maxCount:1},{name:'audio',maxCount:1}]);
const now=()=>new Date().toISOString();
export function registerProductionRoutes(app:Express, sameOrigin:RequestHandler){
 const db=getDb();
 db.exec(`CREATE TABLE IF NOT EXISTS studio_intake(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, spec TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'intake', image TEXT, audio TEXT, post_id TEXT, planned_at TEXT, error TEXT, started_at TEXT, updated_at TEXT NOT NULL, created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS studio_pipeline_settings(profile_id TEXT PRIMARY KEY,target INTEGER NOT NULL DEFAULT 14,low INTEGER NOT NULL DEFAULT 25,render_auto INTEGER NOT NULL DEFAULT 0,publish_auto INTEGER NOT NULL DEFAULT 0,render_refilling INTEGER NOT NULL DEFAULT 0,publish_refilling INTEGER NOT NULL DEFAULT 0,times TEXT NOT NULL DEFAULT '09:00,20:00');`);
 db.prepare("UPDATE studio_intake SET stage='queued',error='Resuming after restart' WHERE stage='rendering' AND post_id IS NULL").run();
 const getItem=(id:string)=>db.prepare('SELECT * FROM studio_intake WHERE id=?').get(id) as Item|undefined;
 const getProfile=(id:string)=>db.prepare('SELECT * FROM profiles WHERE id=?').get(id) as ProfileRow|undefined;
 const getSettings=(id:string)=>{db.prepare('INSERT OR IGNORE INTO studio_pipeline_settings(profile_id) VALUES(?)').run(id);return db.prepare('SELECT * FROM studio_pipeline_settings WHERE profile_id=?').get(id) as Settings;};
 const list=(pid:string)=>db.prepare('SELECT i.*,p.media_url,p.status AS post_status FROM studio_intake i LEFT JOIN posts p ON p.id=i.post_id WHERE i.profile_id=? ORDER BY i.created_at').all(pid) as (Item&{media_url:string|null;post_status:string|null})[];
 const root=path.resolve('..','..','Manim Creator Toolkit');
 const python=process.env.STUDIO_PYTHON||path.join(root,'.venv','Scripts','python.exe');
 const bin=path.join(root,'bin');const script=path.resolve('production','render_reel.py');
 const ready=()=>fs.existsSync(python)&&fs.existsSync(script);
 let running:string|null=null;
 const countReady=(pid:string)=>list(pid).filter(x=>['review','approved'].includes(x.stage)).length;
 function render(item:Item){
   if(running||!ready()||item.stage!=='queued')return false;
   const s=getSettings(item.profile_id);
   if(countReady(item.profile_id)>=s.target)return false;
   const data=specSchema.parse(JSON.parse(item.spec));const profile=getProfile(item.profile_id);if(!profile)return false;
   const changed=db.prepare("UPDATE studio_intake SET stage='rendering',started_at=?,error=NULL,updated_at=? WHERE id=? AND stage='queued'").run(now(),now(),item.id).changes;
   if(!changed)return false;running=item.id;
   const attempt=crypto.randomUUID();const dir=path.join(DATA_DIR,'renders',item.id,attempt);fs.mkdirSync(dir,{recursive:true});
   const input=path.join(dir,'input.json'),output=path.join(dir,'reel.mp4');
   fs.writeFileSync(input,JSON.stringify({...data,brand:profile.name.slice(0,80),image:item.image?path.join(UPLOADS_DIR,item.image):null,audio:item.audio?path.join(UPLOADS_DIR,item.audio):null}),'utf8');
   const child=spawn(python,[script,input,output],{cwd:path.resolve('.'),windowsHide:true,shell:false,env:{...process.env,PATH:bin+path.delimiter+(process.env.PATH||''),PYTHONUTF8:'1'}});
   let logs='',done=false;const collect=(b:Buffer)=>{logs=(logs+b.toString()).slice(-16000);};child.stdout.on('data',collect);child.stderr.on('data',collect);
   const timeout=setTimeout(()=>child.kill(),300000);
   function fail(message:string){if(done)return;done=true;clearTimeout(timeout);running=null;db.prepare("UPDATE studio_intake SET stage='failed',error=?,updated_at=? WHERE id=?").run(message,now(),item.id);}
   child.on('error',()=>fail('Could not start local renderer.'));
   child.on('close',exit=>{
     if(done)return;try{fs.writeFileSync(path.join(dir,'render.log'),logs);}catch{}
     if(exit!==0||!fs.existsSync(output)||fs.statSync(output).size<1024){fail('Render failed. See render log.');return;}
     try{
       fs.mkdirSync(UPLOADS_DIR,{recursive:true});const filename='local-reel-'+attempt+'.mp4';fs.copyFileSync(output,path.join(UPLOADS_DIR,filename));
       const size=fs.statSync(output).size,stamp=now(),postId='post_'+crypto.randomBytes(6).toString('hex'),mediaUrl='/api/media/'+filename;
       const hash=computeContentHash({profileId:profile.id,mediaType:'reel',title:data.title,caption:data.caption,hashtags:data.hashtags,mediaOriginalName:filename,mediaSizeBytes:size});
       db.transaction(()=>{
          db.prepare(`INSERT INTO posts(id,profile_id,title,caption,hashtags,media_type,media_filename,media_original_name,media_mime,media_size_bytes,media_url,stage,status,publish_mode,idempotency_key,content_hash,max_retries,is_sample,created_at,updated_at) VALUES(?,?,?,?,?,'reel',?,?,?,?,?,'production','in_review','dry_run',?,?,3,0,?,?)`).run(postId,profile.id,data.title,data.caption,data.hashtags,filename,filename,'video/mp4',size,mediaUrl,'idem_'+postId,hash,stamp,stamp);
          db.prepare("UPDATE studio_intake SET stage='review',post_id=?,updated_at=? WHERE id=?").run(postId,stamp,item.id);
        })();
        logActivity(db,{level:'info',category:'production',profileId:profile.id,postId,message:'Rendered locally; waiting for final review.'});done=true;clearTimeout(timeout);running=null;
     }catch(e){console.error(e);fail('Saving draft failed. No publishing performed.');}
   });return true;
 }
 function plan(pid:string,force=false){
   const s=getSettings(pid),items=list(pid),stamp=now(),future=items.filter(x=>x.stage==='planned'&&x.planned_at!>stamp);
   const occupied=new Set(future.map(x=>x.planned_at));
   const existing=db.prepare("SELECT scheduled_for FROM posts WHERE profile_id=? AND status IN ('scheduled','publishing') AND scheduled_for>?").all(pid,stamp) as {scheduled_for:string}[];existing.forEach(x=>occupied.add(x.scheduled_for));
   const count=occupied.size,threshold=Math.floor(s.target*s.low/100); const active=count>=s.target?0:((force||s.publish_refilling||count<=threshold)?1:0); db.prepare('UPDATE studio_pipeline_settings SET publish_refilling=? WHERE profile_id=?').run(active,pid);
   if(!force&&(!s.publish_auto||!active))return 0;
   let available=Math.max(0,s.target-count),n=0;
   const approvals=items.filter(x=>x.stage==='approved'&&x.post_status==='approved');
   // Plan proposed slots only: never call a publishing API.
   const today=new Date(Date.now()+5*3600000).toISOString().slice(0,10);
   for(let day=0;day<=7&&available>0&&approvals.length;day++){
     const date=new Date(Date.parse(today+'T00:00:00Z')+day*86400000).toISOString().slice(0,10);
     for(const t of s.times.split(',').sort()){
       if(!available||!approvals.length)break;
       const slot=new Date(date+'T'+t+':00+05:00').toISOString();
       if(slot<=stamp||slot>new Date(Date.now()+7*86400000).toISOString()||occupied.has(slot))continue;
       const a=approvals.shift()!;
       db.prepare("UPDATE studio_intake SET stage='planned',planned_at=?,updated_at=? WHERE id=? AND stage='approved'").run(slot,stamp,a.id);occupied.add(slot);available--;n++;
     }
   }if(available===0)db.prepare('UPDATE studio_pipeline_settings SET publish_refilling=0 WHERE profile_id=?').run(pid);return n;
 }
 function tick(){
   try{
     const rows=db.prepare('SELECT * FROM studio_pipeline_settings').all() as Settings[];
     for(const s of rows){if(s.publish_auto)plan(s.profile_id);if(!s.render_auto)continue;
       const n=countReady(s.profile_id);const threshold=Math.floor(s.target*s.low/100);
       const active=n>=s.target?0:(s.render_refilling||n<=threshold?1:0);db.prepare('UPDATE studio_pipeline_settings SET render_refilling=? WHERE profile_id=?').run(active,s.profile_id);
       if(active&&!running){const next=list(s.profile_id).find(x=>x.stage==='queued');if(next)render(next);}
     }
   }catch(e){console.error('Pipeline timer',e);}
 }
 const timer=setInterval(tick,5000);timer.unref();
 app.get('/api/production/pipeline/:profileId',(req,res)=>{
  const pid=req.params.profileId;if(!getProfile(pid)){res.status(404).json({error:'Profile not found.'});return;}
  const settings=getSettings(pid),items=list(pid).map(i=>({...i,spec:JSON.parse(i.spec),imageUrl:i.image?'/api/media/'+i.image:null,audioUrl:i.audio?'/api/media/'+i.audio:null,progress:i.stage==='rendering'?10:['review','approved','planned'].includes(i.stage)?100:0,elapsed:i.started_at?Math.round((Date.parse(i.stage==='rendering'?now():i.updated_at)-Date.parse(i.started_at))/1000):null}));
  res.json({items,settings,worker:{online:ready(),lastSeen:now(),running:!!running},stats:{content:items.filter(i=>i.stage==='intake').length,queued:items.filter(i=>['queued','rendering','failed'].includes(i.stage)).length,review:items.filter(i=>i.stage==='review').length,approved:items.filter(i=>i.stage==='approved').length,planned:items.filter(i=>i.stage==='planned'&&i.planned_at!>now()).length}});
 });
 app.put('/api/production/settings/:profileId',sameOrigin,(req,res)=>{
   const pid=req.params.profileId,parsed=settingsSchema.safeParse(req.body);if(!getProfile(pid)||!parsed.success){res.status(400).json({error:'Invalid selection or settings. Use distinct HH:MM times.'});return;}getSettings(pid);
   const s=parsed.data;db.prepare('UPDATE studio_pipeline_settings SET target=?,low=?,render_auto=?,publish_auto=?,times=?,render_refilling=0 WHERE profile_id=?').run(s.target,s.low,Number(s.render_auto),Number(s.publish_auto),s.times,pid);res.json({ok:true});
 });
 const insert=(data:Spec,image:string|null=null,audio:string|null=null)=>{if(!getProfile(data.profileId))throw Error('Profile not found.');const id=crypto.randomUUID(),stamp=now();db.prepare("INSERT INTO studio_intake(id,profile_id,spec,stage,image,audio,created_at,updated_at) VALUES(?,?,?,'intake',?,?,?,?)").run(id,data.profileId,JSON.stringify(data),image,audio,stamp,stamp);return id;};
 app.post('/api/production/intake',sameOrigin,upload,(req,res)=>{
   try{
     const parsed=specSchema.safeParse(JSON.parse(req.body.spec||'{}'));if(!parsed.success){res.status(400).json({error:parsed.error.issues[0]?.message});return;}
     const files=req.files as Record<string,Express.Multer.File[]>|undefined;const im=files?.image?.[0],au=files?.audio?.[0];let image:string|null=null,audio:string|null=null;
     if(im){const png=im.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),jpg=im.buffer[0]===255&&im.buffer[1]===216;if(!png&&!jpg){res.status(400).json({error:'Use PNG or JPEG for the image.'});return;}image='asset-'+crypto.randomUUID()+(png?'.png':'.jpg');}
     if(au){const ext=path.extname(au.originalname).toLowerCase();if(!['.mp3','.wav','.m4a','.aac','.ogg'].includes(ext)){res.status(400).json({error:'Use MP3, WAV, M4A, AAC or OGG audio.'});return;}audio='asset-'+crypto.randomUUID()+ext;}
     fs.mkdirSync(UPLOADS_DIR,{recursive:true});if(image&&im)fs.writeFileSync(path.join(UPLOADS_DIR,image),im.buffer);if(audio&&au)fs.writeFileSync(path.join(UPLOADS_DIR,audio),au.buffer);
     res.status(201).json({id:insert(parsed.data,image,audio)});
   }catch(e){res.status(400).json({error:e instanceof Error?e.message:'Invalid content.'});}
 });
 app.post('/api/production/import',sameOrigin,(req,res)=>{const p=z.array(specSchema).min(1).max(100).safeParse(req.body.items);if(!p.success){res.status(400).json({error:p.error.issues[0]?.message||'Invalid rows.'});return;}try{const ids=db.transaction(()=>p.data.map(v=>insert(v)))();res.status(201).json({count:ids.length});}catch(e){res.status(400).json({error:'Import failed; no rows saved.'});}});
 app.post('/api/production/item/:id/:action',sameOrigin,(req,res)=>{
   const item=getItem(req.params.id);if(!item){res.status(404).json({error:'Item not found.'});return;}
   const a=req.params.action;const stamp=now();
   if(a==='approve'&&item.stage==='intake'){db.prepare("UPDATE studio_intake SET stage='queued',updated_at=? WHERE id=?").run(stamp,item.id);res.json({ok:true});return;}
   if(a==='render'&&item.stage==='queued'){if(!render(item)){res.status(409).json({error:'Worker busy/offline or production target full.'});return;}res.json({ok:true});return;}
   if(a==='retry'&&item.stage==='failed'){db.prepare("UPDATE studio_intake SET stage='queued',error=NULL,updated_at=? WHERE id=?").run(stamp,item.id);res.json({ok:true});return;}
   if(a==='final'&&item.stage==='review'&&item.post_id){db.transaction(()=>{db.prepare("UPDATE posts SET stage='publishing',status='approved',approved_at=?,approved_by='Studio Owner',updated_at=? WHERE id=? AND media_filename IS NOT NULL").run(stamp,stamp,item.post_id);db.prepare("UPDATE studio_intake SET stage='approved',updated_at=? WHERE id=?").run(stamp,item.id);})();res.json({ok:true});return;}
   if(a==='return'&&item.stage==='review'&&item.post_id){db.transaction(()=>{db.prepare("UPDATE posts SET stage='production',status='draft',last_error='Returned for revision; superseded render',updated_at=? WHERE id=?").run(stamp,item.post_id);db.prepare("UPDATE studio_intake SET stage='intake',post_id=NULL,updated_at=? WHERE id=?").run(stamp,item.id);})();res.json({ok:true});return;}
   res.status(409).json({error:'That action is not allowed at this stage.'});
 });
 app.post('/api/production/plan/:profileId',sameOrigin,(req,res)=>{if(!getProfile(req.params.profileId)){res.status(404).json({error:'Profile not found.'});return;}res.json({count:plan(req.params.profileId,true)});});
}

