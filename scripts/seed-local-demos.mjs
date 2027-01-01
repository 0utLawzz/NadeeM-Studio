import Database from 'better-sqlite3';
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const source=path.resolve(process.argv[2]);const root=path.resolve('data');const test=new Database(path.join(source,'studio.db'),{readonly:true});const db=new Database(path.join(root,'studio.db'));
const demos=JSON.parse(fs.readFileSync(path.join(source,'demo-review.json'),'utf8').replace(/^\uFEFF/,'' )).items;
const now=new Date().toISOString(),dest=path.join(root,'uploads');
fs.mkdirSync(dest,{recursive:true});let count=0;
for(const item of demos){
 const sourcePost=test.prepare('SELECT * FROM posts WHERE id=?').get(item.post_id);
 if(!sourcePost||!sourcePost.media_filename)throw Error('No rendered test media');
 const old=db.prepare('SELECT id FROM studio_intake WHERE id=?').get(item.id);if(old)continue;
 if(!db.prepare('SELECT id FROM profiles WHERE id=?').get(item.profile_id))throw Error('Profile not present');
 const file=sourcePost.media_filename;
 if(path.basename(file)!==file)throw Error('Unsafe media filename');
 fs.copyFileSync(path.join(source,'uploads',file),path.join(dest,file),fs.constants.COPYFILE_EXCL);
 const id='demo_'+crypto.randomBytes(6).toString('hex'),fields=['id','profile_id','title','caption','hashtags','media_type','media_filename','media_original_name','media_mime','media_size_bytes','media_url','stage','status','publish_mode','idempotency_key','content_hash','max_retries','is_sample','created_at','updated_at'];
 const vals=[id,item.profile_id,'[Demo] '+sourcePost.title,sourcePost.caption,sourcePost.hashtags,'reel',file,file,'video/mp4',sourcePost.media_size_bytes,'/api/media/'+file,'production','in_review','dry_run','idem_'+id,sourcePost.content_hash,3,1,now,now];
 const spec={...item.spec,title:'[Demo] '+item.spec.title};
 db.transaction(()=>{db.prepare('INSERT INTO posts('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+')').run(...vals);db.prepare("INSERT INTO studio_intake(id,profile_id,spec,stage,post_id,created_at,updated_at) VALUES(?,?,?,'review',?,?,?)").run(item.id,item.profile_id,JSON.stringify(spec),id,now,now);})();
 count++;
}
console.log('Demo reviews inserted:',count);

