import {useEffect,useState} from 'react';
import {apiRequest} from '../lib/api';

export type YoutubeMetadataDraft={
 title:string;privacyStatus:''|'private'|'unlisted'|'public';categoryId:string;madeForKids:boolean|null;containsSyntheticMedia:boolean|null;
};
export type YoutubeMetadata=YoutubeMetadataDraft & {privacyStatus:'private'|'unlisted'|'public';madeForKids:boolean;containsSyntheticMedia:boolean};
export type YoutubeResult={video_id:string;channel_id:string;privacy_status:string;upload_status:string;permalink_url:string;};
type Connection={configured:boolean;connected:boolean;channelId:string|null;title:string|null;verifiedAt:string|null;scopes:string[];redirectUri:string|null;reason:string|null;};
type Pending={status:'waiting'|'processing'|'ready'|'failed';channel:{id:string;title:string}|null;error:string|null;};
const field='w-full rounded-lg border border-slate-300 bg-white p-2 text-sm';
const secondary='rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-50';
const primary='rounded-lg bg-teal-700 hover:bg-teal-800 text-white px-3 py-2 text-sm font-semibold disabled:opacity-50';
const post=(body:unknown)=>({method:'POST',body:JSON.stringify(body)});
const safeError=(e:unknown)=>e instanceof Error?e.message:'YouTube request failed.';

export const newYoutubeMetadata=(title:string):YoutubeMetadataDraft=>({title:title.slice(0,100),privacyStatus:'',categoryId:'27',madeForKids:null,containsSyntheticMedia:null});
export function youtubeMetadataReady(m:YoutubeMetadataDraft|undefined|null):m is YoutubeMetadata {
 return !!m&&!!m.title.trim()&&m.title.length<=100&&!/[<>]/.test(m.title)&&!!m.privacyStatus&&!!m.categoryId&&typeof m.madeForKids==='boolean'&&typeof m.containsSyntheticMedia==='boolean';
}
const categories=[['1','Film & Animation'],['2','Autos & Vehicles'],['10','Music'],['15','Pets & Animals'],['17','Sports'],['19','Travel & Events'],['20','Gaming'],['22','People & Blogs'],['23','Comedy'],['24','Entertainment'],['25','News & Politics'],['26','Howto & Style'],['27','Education'],['28','Science & Technology'],['29','Nonprofits & Activism']];
export function YoutubeMetadataEditor({value,onChange,disabled=false}:{value:YoutubeMetadataDraft;onChange:(v:YoutubeMetadataDraft)=>void;disabled?:boolean}){
 const bool=(v:boolean|null)=>v===null?'':String(v);
 const from=(v:string)=>v===''?null:v==='true';
 return <fieldset disabled={disabled} className="rounded-lg border border-slate-200 p-3 space-y-2">
 <legend className="px-2 text-xs font-bold">YouTube video details (required for account approval)</legend>
 <label className="block text-sm">Video title<input className={field} required maxLength={100} value={value.title} onChange={e=>onChange({...value,title:e.target.value})}/></label>
 <label className="block text-sm">Visibility<select className={field} value={value.privacyStatus} onChange={e=>onChange({...value,privacyStatus:e.target.value as YoutubeMetadataDraft['privacyStatus']})}><option value="">Choose visibility</option><option value="private">Private — only authorized viewers</option><option value="unlisted">Unlisted — anyone with the link</option><option value="public">Public — visible to everyone</option></select></label>
 <label className="block text-sm">Video category<select className={field} value={value.categoryId} onChange={e=>onChange({...value,categoryId:e.target.value})}>{categories.map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label>
 <label className="block text-sm">Is this video made for kids?<select className={field} value={bool(value.madeForKids)} onChange={e=>onChange({...value,madeForKids:from(e.target.value)})}><option value="">Choose audience</option><option value="true">Yes, made for kids</option><option value="false">No, not made for kids</option></select></label>
 <label className="block text-sm">Does this video contain realistic altered or synthetic media requiring YouTube disclosure?<select className={field} value={bool(value.containsSyntheticMedia)} onChange={e=>onChange({...value,containsSyntheticMedia:from(e.target.value)})}><option value="">Choose disclosure</option><option value="true">Yes</option><option value="false">No</option></select></label>
 <p className="text-xs text-slate-600">Review these settings before approving this account. YouTube decides whether an upload qualifies as a Short. No separate render is created.</p>
 <a className="text-xs underline" target="_blank" rel="noreferrer" href="https://support.google.com/youtube/answer/14328491">YouTube altered/synthetic media disclosure guidance</a>
 </fieldset>
}
export function YoutubeConnectCard({destinationId,externalId,onChanged}:{destinationId:string;externalId:string|null;onChanged:()=>void}){
 const route='/api/destinations/'+encodeURIComponent(destinationId)+'/youtube';
 const [status,setStatus]=useState<Connection|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [attempt,setAttempt]=useState<string|null>(null),[authUrl,setAuthUrl]=useState<string|null>(null),[pending,setPending]=useState<Pending|null>(null);
 const refresh=()=>apiRequest<Connection>(route+'/status');
 useEffect(()=>{let cancelled=false;setAttempt(null);setAuthUrl(null);setPending(null);setError('');setStatus(null);void refresh().then(s=>{if(!cancelled)setStatus(s)}).catch(e=>{if(!cancelled)setError(safeError(e))});return()=>{cancelled=true};},[destinationId,externalId]);
 async function start(){
  setBusy(true);setError('');setPending(null);setAuthUrl(null);setAttempt(null);
  try{
   const x=await apiRequest<{url:string;attemptId:string}>(route+'/oauth/start',post({}));
   setAttempt(x.attemptId);setAuthUrl(x.url);
   // Use an explicit link below; no unexpected popup or third-party navigation.
  }catch(e){setError(safeError(e))}finally{setBusy(false)}
 }
 async function check(){
  if(!attempt)return;setBusy(true);setError('');
  try{const p=await apiRequest<Pending>(route+'/oauth/pending/'+encodeURIComponent(attempt));setPending(p);if(p.error)setError(p.error)}
  catch(e){setError(safeError(e))}finally{setBusy(false)}
 }
 async function connect(){
  if(!attempt||pending?.status!=='ready'||!pending.channel||pending.channel.id!==externalId)return;
  setBusy(true);setError('');
  try{setStatus(await apiRequest<Connection>(route+'/oauth/connect',post({attemptId:attempt,channelId:pending.channel.id,confirm:true})));setAttempt(null);setAuthUrl(null);setPending(null);onChanged();}
  catch(e){setError(safeError(e))}finally{setBusy(false)}
 }
 async function disconnect(){
  if(!window.confirm('Disconnect this exact YouTube channel from Studio and withdraw all unpublished account approvals?'))return;
  setBusy(true);setError('');
  try{await apiRequest(route+'/disconnect',post({confirm:true}));setAttempt(null);setAuthUrl(null);setPending(null);setStatus(await refresh());onChanged();}
  catch(e){setError(safeError(e))}finally{setBusy(false)}
 }
 return <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2" aria-label="YouTube secure connection">
 <p className="text-sm font-semibold">YouTube API connection</p>
 {!status&&!error&&<p className="text-xs text-slate-600">Checking connection…</p>}
 {status&&<><p className="text-xs">{status.connected?'Verified connection: '+status.title+' ('+status.channelId+')':'Not connected. '+(status.reason||'')}</p>
 {status.verifiedAt&&<p className="text-xs">Last identity verification: {new Date(status.verifiedAt).toLocaleString()}</p>}
 {status.redirectUri&&<p className="text-xs break-all">OAuth redirect URI: {status.redirectUri}</p>}
 <p className="text-xs text-slate-600">Upload and channel read permissions only. Login occurs on Google; credentials remain on the server.</p>
 <div className="flex flex-wrap gap-2">
 <button type="button" className={secondary} disabled={busy||!status.configured||!externalId} onClick={()=>void start()}>{status.connected?'Reconnect exact channel':'Begin Google connection'}</button>
 <button type="button" className={secondary} disabled={busy} onClick={()=>void refresh().then(setStatus).catch(e=>setError(safeError(e)))}>Refresh status</button>
 {status.connected&&<button type="button" className={secondary} disabled={busy} onClick={()=>void disconnect()}>Disconnect Studio credential</button>}
 </div></>}
 {authUrl&&<div className="space-y-2"><p className="text-xs">Open Google, choose the exact YouTube channel and approve only the requested access, then return here.</p><a className={primary+' inline-block'} href={authUrl} target="_blank" rel="noopener noreferrer">Authorize on Google</a><button type="button" className={secondary+' ml-2'} disabled={busy} onClick={()=>void check()}>Check authorization</button></div>}
 {pending?.status==='ready'&&pending.channel&&<div className="space-y-2"><p className="text-xs break-all">Google identified: <strong>{pending.channel.title}</strong> ({pending.channel.id})</p><button type="button" className={primary} disabled={busy||pending.channel.id!==externalId} onClick={()=>void connect()}>Confirm exact channel connection</button></div>}
 {(pending?.status==='waiting'||pending?.status==='processing')&&<p className="text-xs">Complete Google authorization then check again.</p>}
 {error&&<p className="text-xs text-red-700" role="alert">{error}</p>}
 <p className="text-xs text-slate-500"><a className="underline" href="https://developers.google.com/youtube/terms/api-services-terms-of-service" target="_blank" rel="noreferrer">YouTube API Terms</a> · <a className="underline" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a> · <a className="underline" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage Google authorization</a></p>
 <p className="text-xs text-slate-500">YouTube may apply channel-level restrictions. Check current status after uploading; a saved upload is not necessarily publicly visible yet.</p>
 </div>;
}
