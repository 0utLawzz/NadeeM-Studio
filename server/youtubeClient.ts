import crypto from 'node:crypto';
import { z } from 'zod';

export const YOUTUBE_UPLOAD_SCOPE='https://www.googleapis.com/auth/youtube.upload';
export const YOUTUBE_READ_SCOPE='https://www.googleapis.com/auth/youtube.readonly';
export const YOUTUBE_SCOPES=[YOUTUBE_UPLOAD_SCOPE,YOUTUBE_READ_SCOPE] as const;
export const YOUTUBE_CHANNEL_ID=/^UC[A-Za-z0-9_-]{22}$/;
const VIDEO_ID=/^[A-Za-z0-9_-]{11}$/;
const GOOGLE_TOKEN_URL='https://oauth2.googleapis.com/token';
const API='https://www.googleapis.com/youtube/v3';
const UPLOAD='https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus&notifySubscribers=false';
const CATEGORIES=['1','2','10','15','17','19','20','22','23','24','25','26','27','28','29'] as const;

export const youtubeMetadataSchema=z.object({
 title:z.string().trim().min(1).max(100).refine(s=>!/[<>]/.test(s),'Title cannot contain angle brackets.'),
 privacyStatus:z.enum(['private','unlisted','public']),
 categoryId:z.enum(CATEGORIES),
 madeForKids:z.boolean(),
 containsSyntheticMedia:z.boolean()
}).strict();
export type YoutubeMetadata=z.infer<typeof youtubeMetadataSchema>;
export type YoutubeConfig={clientId:string;clientSecret:string;redirectUri:string;secureCookie:boolean};
export type YoutubeChannel={id:string;title:string};
export type YoutubeGrant={accessToken:string;refreshToken?:string;scopes:string[];refreshExpiresAt?:string};
export type YoutubeUploadResult={videoId:string;channelId:string;privacyStatus:string;uploadStatus:string;permalinkUrl:string};
type Fetcher=typeof fetch;

export function youtubeConfig():YoutubeConfig{
 const clientId=(process.env.YOUTUBE_CLIENT_ID||'').trim(),clientSecret=(process.env.YOUTUBE_CLIENT_SECRET||'').trim();
 if(!clientId||!clientSecret)throw Error('Set server-side YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET.');
 const raw=(process.env.APP_URL||'').trim();
 if(!raw)throw Error('Set APP_URL to the exact authorized Studio origin.');
 let u:URL;try{u=new URL(raw);}catch{throw Error('APP_URL is invalid.');}
 if(u.username||u.password||u.search||u.hash||!['','/'].includes(u.pathname))throw Error('APP_URL must be an origin with no path, credentials, query, or fragment.');
 if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('YouTube OAuth requires HTTPS except on a loopback development origin.');
 return {clientId,clientSecret,redirectUri:u.origin+'/auth/youtube/callback',secureCookie:u.protocol==='https:'};
}

export function makeYoutubePKCE(){
 const verifier=crypto.randomBytes(48).toString('base64url');
 const challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
 return {verifier,challenge};
}
export function youtubeAuthorizationUrl(config:YoutubeConfig,state:string,challenge:string){
 const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 for(const [k,v] of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',scope:YOUTUBE_SCOPES.join(' '),access_type:'offline',prompt:'consent select_account',state,code_challenge:challenge,code_challenge_method:'S256'}))u.searchParams.set(k,v);
 return u.toString();
}
function scopesOf(value:unknown):string[]{
 return typeof value==='string'?value.split(/\s+/).filter(Boolean):[];
}
export function hasYoutubeScopes(scopes:readonly string[]){return YOUTUBE_SCOPES.every(s=>scopes.includes(s));}
async function request(fetcher:Fetcher,url:string,init:RequestInit,timeoutMs=30000,allowProtocol308=false):Promise<Response>{
 // Do not propagate raw Google/network responses, URLs, session IDs or tokens to logs or clients.
 try{return await fetcher(url,{...init,redirect:allowProtocol308?'manual':'error',signal:AbortSignal.timeout(timeoutMs)});}
 catch{throw Error('YouTube request did not complete. Check connectivity and the destination before retrying.');}
}
async function safeJson(res:Response):Promise<Record<string,unknown>>{
 try{const x=await res.json();return x&&typeof x==='object'?x as Record<string,unknown>:{};}catch{return {};}
}
async function tokenRequest(config:YoutubeConfig,body:Record<string,string>,fetcher:Fetcher):Promise<YoutubeGrant>{
 const res=await request(fetcher,GOOGLE_TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...body,client_id:config.clientId,client_secret:config.clientSecret})});
 const json=await safeJson(res);
 if(!res.ok)throw Error(res.status===400?'Google authorization is invalid or expired. Reconnect the selected YouTube channel.':'Google authorization failed. Reconnect or check project configuration.');
 if(typeof json.access_token!=='string'||!json.access_token)throw Error('Google did not return an access token.');
 const refreshToken=typeof json.refresh_token==='string'&&json.refresh_token?json.refresh_token:undefined;
 const ttl=typeof json.refresh_token_expires_in==='number'?json.refresh_token_expires_in:0;
 return {accessToken:json.access_token,refreshToken,scopes:scopesOf(json.scope),refreshExpiresAt:ttl>0?new Date(Date.now()+ttl*1000).toISOString():undefined};
}
export async function exchangeYoutubeCode(config:YoutubeConfig,code:string,verifier:string,fetcher:Fetcher=fetch){
 const grant=await tokenRequest(config,{code,code_verifier:verifier,grant_type:'authorization_code',redirect_uri:config.redirectUri},fetcher);
 if(!grant.refreshToken||!hasYoutubeScopes(grant.scopes))throw Error('Google did not grant offline YouTube upload and read access. Reconnect and authorize both scopes.');
 return grant;
}
export async function refreshYoutubeAccess(config:YoutubeConfig,refreshToken:string,scopes:readonly string[],fetcher:Fetcher=fetch){
 const grant=await tokenRequest(config,{refresh_token:refreshToken,grant_type:'refresh_token'},fetcher);
 // OAuth refresh may omit scope, meaning the original granted set remains in force.
 if(!grant.scopes.length)grant.scopes=[...scopes];
 if(!hasYoutubeScopes(grant.scopes))throw Error('YouTube upload/read permission was not granted. Reconnect the selected channel.');
 return grant;
}
export async function discoverYoutubeChannel(accessToken:string,fetcher:Fetcher=fetch):Promise<YoutubeChannel>{
 const res=await request(fetcher,API+'/channels?part=id%2Csnippet&mine=true&maxResults=50',{method:'GET',headers:{Authorization:'Bearer '+accessToken}});
 if(!res.ok)throw Error('Could not verify the authenticated YouTube channel.');
 const json=await safeJson(res),items=Array.isArray(json.items)?json.items:[];
 // videos.insert uses the token's channel. It does NOT accept an arbitrary channelId for normal accounts.
 // If Google ever returns more than one channel for this token, do not guess.
 if(items.length!==1||json.nextPageToken)throw Error('Google did not identify one unique YouTube channel. Choose the intended channel/Brand Account during authorization.');
 const item=items[0] as {id?:unknown;snippet?:{title?:unknown}};
 if(typeof item.id!=='string'||!YOUTUBE_CHANNEL_ID.test(item.id)||typeof item.snippet?.title!=='string'||!item.snippet.title)throw Error('Google did not return a valid channel identity.');
 return {id:item.id,title:item.snippet.title};
}
export function youtubeDescription(caption:string,hashtags:string){
 const description=[caption,hashtags].filter(Boolean).join('\n\n');
 if(Buffer.byteLength(description,'utf8')>5000||/[<>]/.test(description))throw Error('YouTube description and hashtags must be at most 5000 UTF-8 bytes and cannot contain angle brackets.');
 return description;
}
function uploadSessionUrl(raw:string|null):string{
 if(!raw)throw Error('YouTube did not provide a resumable upload session.');
 let u:URL;try{u=new URL(raw);}catch{throw Error('Invalid YouTube upload session.');}
 if(u.protocol!=='https:'||!['www.googleapis.com','youtube.googleapis.com'].includes(u.hostname)||u.username||u.password||u.port||u.hash||u.pathname!=='/upload/youtube/v3/videos')throw Error('Unexpected YouTube upload session host or path.');
 // Any upload_id is sensitive; this URL remains in memory, never returned or logged.
 if(!u.searchParams.get('upload_id'))throw Error('YouTube upload session is missing its identifier.');
 return u.toString();
}
function resultOf(json:Record<string,unknown>,expectedChannel:string):YoutubeUploadResult{
 const id=json.id, snippet=json.snippet as Record<string,unknown>|undefined,status=json.status as Record<string,unknown>|undefined;
 if(typeof id!=='string'||!VIDEO_ID.test(id))throw Error('YouTube did not acknowledge a valid video ID.');
 // A valid upload response must attest that the intended channel actually received it.
 if(snippet?.channelId!==expectedChannel)throw Error('YouTube acknowledged an upload on an unexpected or unverifiable channel. Check YouTube Studio before retrying.');
 return {videoId:id,channelId:expectedChannel,privacyStatus:typeof status?.privacyStatus==='string'?status.privacyStatus:'unknown',uploadStatus:typeof status?.uploadStatus==='string'?status.uploadStatus:'unknown',permalinkUrl:'https://www.youtube.com/watch?v='+id};
}
/** Official resumable protocol; progress 308s are continued ONLY when the acknowledged byte boundary
 * exactly equals the bytes just sent. Network/5xx or mismatched ranges stop, never retry or open a new session. */
export async function uploadYoutubeVideo(input:{accessToken:string;channelId:string;buffer:Buffer;metadata:YoutubeMetadata;description:string},fetcher:Fetcher=fetch):Promise<YoutubeUploadResult>{
 const m=youtubeMetadataSchema.parse(input.metadata);
 if(!YOUTUBE_CHANNEL_ID.test(input.channelId))throw Error('Exact verified YouTube channel ID required.');
 if(!input.buffer.length)throw Error('Missing MP4.');
 const auth='Bearer '+input.accessToken;
 const init=await request(fetcher,UPLOAD,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Length':String(input.buffer.length),'X-Upload-Content-Type':'video/mp4'},body:JSON.stringify({snippet:{title:m.title,description:input.description,categoryId:m.categoryId},status:{privacyStatus:m.privacyStatus,selfDeclaredMadeForKids:m.madeForKids,containsSyntheticMedia:m.containsSyntheticMedia}})});
 if(!init.ok)throw Error('YouTube rejected the resumable session. Check the destination before retrying.');
 const session=uploadSessionUrl(init.headers.get('Location'));
 const chunkSize=8*1024*1024;let offset=0;
 while(offset<input.buffer.length){
  const end=Math.min(offset+chunkSize,input.buffer.length)-1;
  const chunk=input.buffer.subarray(offset,end+1);
  const response=await request(fetcher,session,{method:'PUT',headers:{Authorization:auth,'Content-Length':String(chunk.length),'Content-Type':'video/mp4','Content-Range':'bytes '+offset+'-'+end+'/'+input.buffer.length},body:chunk as unknown as BodyInit},180000,true);
  if(response.status===308){
   const range=response.headers.get('Range'),match=range?.match(/^bytes=0-(\d+)$/);
   if(response.headers.has('Location')||!match||Number(match[1])!==end||end+1>=input.buffer.length)throw Error('YouTube upload progress is uncertain. Check YouTube Studio before any retry.');
   offset=end+1;continue;
  }
  if((response.status===200||response.status===201)&&end+1===input.buffer.length)return resultOf(await safeJson(response),input.channelId);
  throw Error('YouTube upload was not conclusively acknowledged. Check YouTube Studio before any retry.');
 }
 throw Error('YouTube upload outcome uncertain.');
}
export async function fetchYoutubeVideoStatus(accessToken:string,videoId:string,expectedChannel:string,fetcher:Fetcher=fetch){
 if(!VIDEO_ID.test(videoId)||!YOUTUBE_CHANNEL_ID.test(expectedChannel))throw Error('Invalid video or channel identity.');
 const u=new URL(API+'/videos');u.searchParams.set('part','snippet,status,statistics');u.searchParams.set('id',videoId);
 const res=await request(fetcher,u.toString(),{headers:{Authorization:'Bearer '+accessToken}});
 if(!res.ok)throw Error('Unable to refresh YouTube video status.');
 const json=await safeJson(res),items=Array.isArray(json.items)?json.items:[];
 if(items.length!==1)throw Error('YouTube video not returned; verify in YouTube Studio.');
 const item=items[0] as Record<string,unknown>;const result=resultOf(item,expectedChannel);
 if(result.videoId!==videoId)throw Error('YouTube returned an unexpected video ID.');
 const stats=item.statistics as Record<string,unknown>|undefined;
 const number=(x:unknown)=>typeof x==='string'&&/^\d+$/.test(x)?x:null;
 return {...result,statistics:{views:number(stats?.viewCount),likes:number(stats?.likeCount),comments:number(stats?.commentCount)}};
}
