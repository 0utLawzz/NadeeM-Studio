import type Database from 'better-sqlite3';
import { z } from 'zod';
import crypto from 'node:crypto';
import { YOUTUBE_CHANNEL_ID } from './youtubeClient.ts';
import { rollingInventoryCount, lowWaterThreshold, slotsToFill } from './destinationRules.ts';

export const PLATFORMS = ['facebook_page','youtube_channel'] as const;
export const PUBLISHERS = ['direct_meta','buffer','youtube_api','manual'] as const;
export type Destination = {
 id:string; profile_id:string; platform:typeof PLATFORMS[number]; publisher:typeof PUBLISHERS[number]; label:string; external_id:string|null;
 weekly_target:number; low_water_pct:10|25; slot_times:string; timezone:"Asia/Karachi"; is_active:number;
 connection_status:string; legacy_default:number; created_at:string; updated_at:string;
};
export const destinationSchema=z.object({
 profile_id:z.string().min(1), platform:z.enum(PLATFORMS), publisher:z.enum(PUBLISHERS),
 label:z.string().trim().min(1).max(120), external_id:z.string().trim().regex(/^[0-9A-Za-z_.-]{3,64}$/).nullable().default(null),
 weekly_target:z.number().int().min(1).max(56).default(14),
 low_water_pct:z.union([z.literal(10),z.literal(25)]).default(25),
 slot_times:z.string().transform(v=>v.split(',').map(t=>t.trim().padStart(5,'0')).join(',')).pipe(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(,([01]\d|2[0-3]):[0-5]\d){0,11}$/)).default('09:00,20:00'),
 timezone:z.literal('Asia/Karachi').default('Asia/Karachi'),
 is_active:z.boolean().default(true)
}).refine(x=>new Set(x.slot_times.split(',')).size===x.slot_times.split(',').length,{message:'Posting times must be unique.'})
.refine(x=>x.publisher!=='direct_meta'||x.platform==='facebook_page',{message:'Direct Meta only supports Facebook Pages.'});
type Input=z.input<typeof destinationSchema>;
export function destination(db:Database.Database,id:string){return db.prepare('SELECT * FROM destinations WHERE id=?').get(id) as Destination|undefined;}
export function ensureDefault(db:Database.Database,profileId:string){
 const id='dest_legacy_'+profileId;const stamp=new Date().toISOString();
 db.prepare(`INSERT OR IGNORE INTO destinations(id,profile_id,platform,publisher,label,external_id,weekly_target,low_water_pct,slot_times,timezone,is_active,connection_status,legacy_default,created_at,updated_at)
 SELECT ?,p.id,'facebook_page','direct_meta',COALESCE(NULLIF(p.page_name,''),p.name),p.page_id,COALESCE(s.publish_target,14),COALESCE(s.low_water_pct,25),COALESCE(s.times,'09:00,20:00'),'Asia/Karachi',1,p.connection_status,1,?,? FROM profiles p LEFT JOIN studio_pipeline_settings s ON p.id=s.profile_id WHERE p.id=?`).run(id,stamp,stamp,profileId);
 if(!destination(db,id))db.prepare(`INSERT OR IGNORE INTO destinations(id,profile_id,platform,publisher,label,external_id,weekly_target,low_water_pct,slot_times,timezone,is_active,connection_status,legacy_default,created_at,updated_at)
 SELECT ?,p.id,'facebook_page','direct_meta',COALESCE(NULLIF(p.page_name,''),p.name),NULL,COALESCE(s.publish_target,14),COALESCE(s.low_water_pct,25),COALESCE(s.times,'09:00,20:00'),'Asia/Karachi',0,'conflict',1,?,? FROM profiles p LEFT JOIN studio_pipeline_settings s ON p.id=s.profile_id WHERE p.id=?`).run(id,stamp,stamp,profileId);
 return destination(db,id);
}
// Existing profile is the credential source for the default Meta account; refresh only when unambiguous.
export function syncDefaultConnection(db:Database.Database,profileId:string){
 const d=ensureDefault(db,profileId); if(!d)return;
 const p=db.prepare('SELECT page_id,connection_status FROM profiles WHERE id=?').get(profileId) as {page_id:string|null;connection_status:string};
 if(p.page_id&&db.prepare('SELECT 1 FROM destinations WHERE platform=? AND external_id=? AND id<>?').get('facebook_page',p.page_id,d.id)){
   db.prepare("UPDATE destinations SET connection_status='conflict' WHERE id=?").run(d.id);return;
 }
 // A changed external account invalidates approvals and requires explicit re-queueing.
 if(d.external_id!==p.page_id){
   if(db.prepare("SELECT 1 FROM destination_posts WHERE destination_id=? AND (status IN ('publishing','published') OR needs_reconciliation=1)").get(d.id)){db.prepare("UPDATE destinations SET connection_status='conflict' WHERE id=?").run(d.id);return;}
   invalidateDestination(db,d.id,'connected account changed');
 }
 db.prepare('UPDATE destinations SET external_id=?,connection_status=?,updated_at=? WHERE id=?').run(p.page_id,p.connection_status,new Date().toISOString(),d.id);
}
function invalidateDestination(db:Database.Database,id:string,reason:string){
 const stamp=new Date().toISOString();
 db.prepare("UPDATE approvals SET invalidated_at=?,invalidated_reason=? WHERE entity_type='destination_post' AND invalidated_at IS NULL AND entity_id IN (SELECT id FROM destination_posts WHERE destination_id=? AND status NOT IN ('publishing','published'))").run(stamp,reason,id);
 db.prepare("UPDATE destination_posts SET status='in_review',approved_at=NULL,approved_by=NULL,queue_position=NULL,planned_at=NULL,updated_at=? WHERE destination_id=? AND status NOT IN ('publishing','published','cancelled') AND needs_reconciliation=0").run(stamp,id);
}
export function saveDestination(db:Database.Database,input:Input,id?:string){
 const x=destinationSchema.parse(input); const old=id?destination(db,id):undefined;
 if(id&&!old)throw Error('Destination not found.');
 if(!db.prepare('SELECT 1 FROM profiles WHERE id=?').get(x.profile_id))throw Error('Brand profile not found.');
 if(old&&old.profile_id!==x.profile_id)throw Error('A destination cannot be moved to another brand.');
 if(old&&(x.platform!==old.platform||x.publisher!==old.publisher))throw Error('Platform and adapter are immutable. Create another destination instead.');
 if(!old?.legacy_default&&x.publisher!=='manual'&&!x.external_id)throw Error('An external account ID is required for this adapter.');
 if(x.publisher==='youtube_api'&&x.platform!=='youtube_channel')throw Error('YouTube API only supports YouTube channels.');
 if(x.publisher==='youtube_api'&&(!x.external_id||!YOUTUBE_CHANNEL_ID.test(x.external_id)))throw Error('YouTube requires the exact UC channel ID (24 characters).');
 if(old?.legacy_default&&(x.platform!==old.platform||x.publisher!==old.publisher||x.external_id!==old.external_id))throw Error('Change the default Page connection in Profiles & Meta OAuth.');
 if(x.external_id&&db.prepare('SELECT 1 FROM destinations WHERE platform=? AND external_id=? AND id<>?').get(x.platform,x.external_id,id||''))throw Error('This external account is already registered.');
 const identityChanged=old&&(old.external_id!==x.external_id||old.platform!==x.platform||old.publisher!==x.publisher);
 if(identityChanged&&db.prepare("SELECT 1 FROM destination_posts WHERE destination_id=? AND (status IN ('publishing','published') OR needs_reconciliation=1)").get(id))throw Error('Create a new destination for a different external account; existing publishing history must be preserved.');
 if(old&&!x.is_active&&db.prepare("SELECT 1 FROM destination_posts WHERE destination_id=? AND status='publishing'").get(id))throw Error('Wait for the current publishing attempt to finish.');
 const stamp=new Date().toISOString();const key=id||'dest_'+crypto.randomUUID();
 db.transaction(()=>{
  if(identityChanged){
   invalidateDestination(db,key,'destination account changed');
   // An OAuth token is never reused for a different destination account, even if changed back.
   if(old?.publisher==='youtube_api'&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='youtube_credentials'").get())db.prepare('DELETE FROM youtube_credentials WHERE destination_id=?').run(key);
  }
  if(old){
   db.prepare('UPDATE destinations SET platform=?,publisher=?,label=?,external_id=?,weekly_target=?,low_water_pct=?,slot_times=?,is_active=?,connection_status=?,updated_at=? WHERE id=?')
    .run(x.platform,x.publisher,x.label,x.external_id||null,x.weekly_target,x.low_water_pct,x.slot_times,+x.is_active,identityChanged?'disconnected':old.connection_status,stamp,key);
  }else{
   db.prepare('INSERT INTO destinations(id,profile_id,platform,publisher,label,external_id,weekly_target,low_water_pct,slot_times,timezone,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(key,x.profile_id,x.platform,x.publisher,x.label,x.external_id||null,x.weekly_target,x.low_water_pct,x.slot_times,x.timezone,+x.is_active,stamp,stamp);
  }
 })();
 return destination(db,key)!;
}
export function legacyDestinationAllowed(db:Database.Database,profileId:string):boolean{
 const d=ensureDefault(db,profileId);return !!d&&d.is_active===1&&d.connection_status!=='conflict';
}
export function managedByDestination(db:Database.Database,postId:string):boolean{
 return !!db.prepare("SELECT 1 FROM destination_posts dp JOIN reel_assets a ON a.id=dp.asset_id WHERE a.legacy_post_id=? AND dp.legacy_post_id IS NULL").get(postId);
}
export function destinationInventory(db:Database.Database,d:Destination,now=Date.now()){
 const count=rollingInventoryCount(db.prepare('SELECT status,planned_at FROM destination_posts WHERE destination_id=?').all(d.id) as any[],now);
 return {count,target:d.weekly_target,threshold:lowWaterThreshold(d.weekly_target,d.low_water_pct),fillable:d.is_active?slotsToFill(count,d.weekly_target,d.low_water_pct):0};
}
