import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { getPgPool } from './postgresStore.ts';
import { applyDestinationSchema } from './destinationSchema.ts';

export const hostedNeonReview = Boolean(process.env.VERCEL) && process.env.HOSTED_NEON_REVIEW === 'true';
let ready: Promise<void> | null = null;
const mediaKeys = new Map<string, string>();

// The existing UI uses SQLite synchronously. Only project the explicit review rows
// into the disposable hosted database; there are no durable cloud mutations.
export function prepareHostedNeonReview(db: Database.Database): Promise<void> {
  if (!hostedNeonReview) return Promise.resolve();
  if (ready) return ready;
  ready = (async () => {
    const pool = getPgPool();
    if (!pool) throw new Error('Hosted review database is not configured.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const profiles = (await client.query(`SELECT id,name,platform,handle,page_id,page_name,page_category,page_link,avatar_url,followers_count,fan_count,is_default,created_at,updated_at FROM profiles`)).rows;
      const posts = (await client.query(`SELECT p.id,p.profile_id,p.title,p.caption,p.hashtags,p.media_type,p.media_filename,p.media_original_name,p.media_mime,p.media_size_bytes,p.idempotency_key,p.content_hash,p.created_at,p.updated_at,m.object_key FROM posts p JOIN media_assets m ON m.post_id=p.id WHERE p.stage='production' AND p.status='draft' AND p.approved_at IS NULL AND p.scheduled_for IS NULL AND NOT p.is_sample AND m.bucket_name='studio-media'`)).rows;
      await client.query('COMMIT');
      const iso = (v: unknown) => v instanceof Date ? v.toISOString() : String(v);
      const profileInsert = db.prepare(`INSERT INTO profiles (id,name,platform,handle,page_id,page_name,page_category,page_link,avatar_url,followers_count,fan_count,is_default,created_at,updated_at,connection_status) VALUES (@id,@name,@platform,@handle,@page_id,@page_name,@page_category,@page_link,@avatar_url,@followers_count,@fan_count,@is_default,@created_at,@updated_at,'disconnected') ON CONFLICT(id) DO NOTHING`);
      const postInsert = db.prepare(`INSERT INTO posts (id,profile_id,title,caption,hashtags,media_type,media_filename,media_original_name,media_mime,media_size_bytes,media_url,idempotency_key,content_hash,created_at,updated_at,stage,status,publish_mode) VALUES (@id,@profile_id,@title,@caption,@hashtags,@media_type,@media_filename,@media_original_name,@media_mime,@media_size_bytes,@media_url,@idempotency_key,@content_hash,@created_at,@updated_at,'production','draft','dry_run') ON CONFLICT(id) DO NOTHING`);
      for (const p of posts) {
        if (typeof p.media_filename !== 'string' || !/^[A-Za-z0-9_.-]+\.(mp4|png|jpg|jpeg|webp)$/i.test(p.media_filename) || p.object_key !== 'drafts/'+p.media_filename) throw new Error('Invalid media mapping.');
      }
      db.transaction(() => {
        for (const p of profiles) profileInsert.run({...p,is_default:p.is_default?1:0,created_at:iso(p.created_at),updated_at:iso(p.updated_at)});
        for (const p of posts) {
          postInsert.run({...p,media_size_bytes:Number(p.media_size_bytes),media_url:'/api/media/'+p.media_filename,created_at:iso(p.created_at),updated_at:iso(p.updated_at)});
        }
      })();
      applyDestinationSchema(db);
      for (const p of posts) mediaKeys.set(p.media_filename,p.object_key);
    } catch (e) {
      await client.query('ROLLBACK').catch(()=>{});
      throw e;
    } finally { client.release(); }
  })().catch(e=>{ ready=null; throw e; });
  return ready;
}

const enc=(s:string)=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const hmac=(key:Buffer|string,s:string)=>crypto.createHmac('sha256',key).update(s).digest();
const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');

// AWS Signature Version 4 presigned GET. The credentials are server-only and
// storage:read scoped. Short expiry; bytes served directly by private storage.
export function hostedMediaUrl(filename:string): string | null {
  if (!hostedNeonReview) return null;
  const key=mediaKeys.get(filename);
  if (!key) return null;
  const {NEON_STORAGE_ENDPOINT:endpoint,NEON_STORAGE_REGION:region,NEON_STORAGE_KEY_ID:access,NEON_STORAGE_SECRET:secret}=process.env;
  if(!endpoint||!region||!access||!secret)throw new Error('Private media storage is not configured.');
  const base=new URL(endpoint);
  if(base.protocol!=='https:'||!base.hostname.endsWith('.aws.neon.tech')||base.pathname!=='/')throw new Error('Invalid private storage endpoint.');
  const stamp=new Date().toISOString().replace(/[:-]|\.\d{3}/g,'');
  const date=stamp.slice(0,8);
  const scope=date+'/'+region+'/s3/aws4_request';
  const path='/studio-media/'+key.split('/').map(enc).join('/');
  const pairs:Record<string,string>={'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':access+'/'+scope,'X-Amz-Date':stamp,'X-Amz-Expires':'300','X-Amz-SignedHeaders':'host'};
  const query=Object.keys(pairs).sort().map(k=>enc(k)+'='+enc(pairs[k])).join('&');
  const req=['GET',path,query,'host:'+base.host+'\n','host','UNSIGNED-PAYLOAD'].join('\n');
  const str=['AWS4-HMAC-SHA256',stamp,scope,hash(req)].join('\n');
  const signing=hmac(hmac(hmac(hmac('AWS4'+secret,date),region),'s3'),'aws4_request');
  const sig=crypto.createHmac('sha256',signing).update(str).digest('hex');
  return base.origin+path+'?'+query+'&X-Amz-Signature='+sig;
}

