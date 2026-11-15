import { Buffer } from 'node:buffer';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PHOTO_LIMIT = 8 * 1024 * 1024;
const RESULT_LIMIT = 12 * 1024 * 1024;
const TTL = 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } });
const hash = async value => Buffer.from(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? encoder.encode(value) : value)).toString('hex');
const first = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
const sameOrigin = request => {
  if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') throw fail('Cross-site requests are not allowed.', 403);
};
async function body(request, max = 12 * 1024 * 1024) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) throw fail('Send JSON content.', 415);
  if (Number(request.headers.get('content-length')) > max) throw fail('The request is too large.', 413);
  const chunks = []; let size = 0; const reader = request.body?.getReader();
  if (!reader) throw fail('Missing request body.');
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    size += value.length; if (size > max) { await reader.cancel(); throw fail('The request is too large.', 413); }
    chunks.push(value);
  }
  try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') throw Error(); return value; }
  catch { throw fail('Invalid JSON.'); }
}
export function decodeQueueImage(dataUrl, limit = PHOTO_LIMIT) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(limit / 3) * 4 + 100) throw fail('Use a photo within the allowed file size.', 413);
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[2].length % 4) throw fail('Use a JPEG, PNG or WebP photo.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 24 || bytes.length > limit || bytes.toString('base64') !== match[2]) throw fail('Invalid photo encoding.');
  let type, width, height;
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.length >= 45 && bytes.toString('ascii',12,16) === 'IHDR' && bytes.toString('ascii',bytes.length-8,bytes.length-4) === 'IEND') {
    type = 'image/png'; width = bytes.readUInt32BE(16); height = bytes.readUInt32BE(20);
  } else if (bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217) {
    type = 'image/jpeg'; let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos++] !== 255) throw fail('Invalid JPEG.'); while (bytes[pos] === 255) pos++;
      const marker = bytes[pos++]; if ([0xda,0xd9].includes(marker)) break;
      if (marker === 1 || marker >= 0xd0 && marker <= 0xd7) continue;
      const len = bytes.readUInt16BE(pos); if (len < 2 || pos + len > bytes.length) throw fail('Truncated JPEG.');
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) { if (len < 8) throw fail('Invalid JPEG.'); height = bytes.readUInt16BE(pos+3); width = bytes.readUInt16BE(pos+5); break; }
      pos += len;
    }
  } else if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' && bytes.readUInt32LE(4)+8 === bytes.length) {
    type = 'image/webp'; const codec = bytes.toString('ascii',12,16);
    if (codec === 'VP8X' && bytes.length >= 30 && !(bytes[20]&2)) { width = bytes.readUIntLE(24,3)+1; height = bytes.readUIntLE(27,3)+1; }
    else if (codec === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) { width = bytes.readUInt16LE(26)&0x3fff; height = bytes.readUInt16LE(28)&0x3fff; }
    else if (codec === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) { const bits = bytes.readUInt32LE(21); width = (bits&0x3fff)+1; height = ((bits>>>14)&0x3fff)+1; }
  }
  if (type !== match[1] || !width || !height || width < 15 || height < 15 || width > 16384 || height > 16384 || width*height > 40_000_000 || width/height > 16 || height/width > 16) throw fail('Invalid, truncated or unsupported photo.');
  return { bytes, type };
}
const allowed = (env, slug) => String(env.TRYON_ALLOWED_SHOPS || '').split(',').map(s=>s.trim()).filter(Boolean).includes(slug);
function secret(env) {
  if (typeof env.TRYON_BRIDGE_SECRET !== 'string' || env.TRYON_BRIDGE_SECRET.length < 48) throw fail('The private Mac worker has not been configured.', 503);
  return env.TRYON_BRIDGE_SECRET;
}
async function tokenFor(env, userId, requestId) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret(env)), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  return Buffer.from(await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([userId, requestId])))).toString('hex');
}
async function bridgeAuth(request, env) {
  const provided = request.headers.get('authorization') || '';
  const expected = `Bearer ${secret(env)}`;
  const a = Buffer.from(await hash(provided)), b = Buffer.from(await hash(expected));
  let diff = 0; for (let i=0;i<a.length;i++) diff |= a[i]^b[i];
  if (diff) throw fail('Worker authentication required.', 401);
}
async function deleteJobImages(env, job) {
  const {results}=await env.DB.prepare('SELECT object_key FROM tryon_objects WHERE job_id=?').bind(job.id).all();
  const keys=new Set([`private-tryon/${job.id}/input`,job.input_key,job.result_key,...results.map(row=>row.object_key)].filter(Boolean));
  for (const key of keys) await env.BUCKET.delete(key);
  // Keep durable attempt receipts: a PUT already in flight can finish after
  // this delete. A later expiry sweep must still know its object key.
}
async function expireJobs(env, now) {
  const {results} = await env.DB.prepare('SELECT * FROM tryon_jobs WHERE expires_at <= ? AND (input_key IS NOT NULL OR result_key IS NOT NULL OR EXISTS (SELECT 1 FROM tryon_objects WHERE job_id=tryon_jobs.id)) ORDER BY updated_at ASC LIMIT 20').bind(now).all();
  for (const job of results) {
    const fenced = await first(env, "UPDATE tryon_jobs SET status='cancelled', error='This preview expired.', updated_at=? WHERE id=? AND expires_at<=? RETURNING *", now, job.id, now);
    if (!fenced) continue;
    await deleteJobImages(env, fenced);
    await run(env,"UPDATE tryon_jobs SET input_key=NULL,result_key=NULL WHERE id=? AND status='cancelled'",job.id);
    if (fenced.expires_at < now-7*TTL) await run(env,'DELETE FROM tryon_objects WHERE job_id=?',job.id);
  }
  // An uncertain generation never returns to queued; a fresh explicit request is required.
  await run(env, "UPDATE tryon_jobs SET status = 'failed', error = 'The Mac worker was interrupted. This request will not regenerate automatically.', updated_at = ? WHERE status = 'running' AND updated_at < ?", now, now-20*60*1000);
}
export async function getTryonCapability(env, slug, now=Date.now()) {
  if (!allowed(env, slug)) return {available:false,reason:'Try-on is not enabled for this shop yet. Contact the studio.',requiresSignIn:true,maxPhotoBytes:PHOTO_LIMIT};
  if (!env.TRYON_BRIDGE_SECRET) return {available:false,reason:'The Mac worker is not configured.',requiresSignIn:true,maxPhotoBytes:PHOTO_LIMIT};
  const bridge = await first(env, "SELECT * FROM bridge_state WHERE id = 'mac'");
  return {available:!!(bridge?.available && bridge.heartbeat > now-45_000),reason:bridge?.available && bridge.heartbeat > now-45_000 ? 'One preview uses the studio’s ChatGPT allowance. Your photo and result expire after 24 hours.' : 'The studio Mac is offline or its ChatGPT image tool is unavailable. Please try later.',requiresSignIn:true,maxPhotoBytes:PHOTO_LIMIT};
}
const publicJob = job => ({id:job.id,status:job.status==='uploading'?'queued':job.status,expiresAt:new Date(job.expires_at).toISOString(),...(job.status==='succeeded'?{resultUrl:`/api/platform/tryon/${job.id}/result`}:{}),...(job.error?{error:job.error}:{}),message:['queued','uploading'].includes(job.status)?'Waiting for the studio Mac.':job.status==='running'?'Creating your preview on the studio Mac.':undefined});

export async function handleTryonRequest(request, env, {now = Date.now} = {}) {
  try {
    if (!env.DB || !env.BUCKET) throw fail('The platform storage is not ready.',503);
    const url = new URL(request.url), segments = url.pathname.split('/').filter(Boolean).slice(3);
    const time = now();
    if (request.method === 'GET' && segments[0] === 'config') return json(await getTryonCapability(env,url.searchParams.get('shop'),time));
    if (segments[0] === 'bridge') {
      await bridgeAuth(request,env);
      if (request.method !== 'POST') throw fail('Method not allowed.',405);
      const data = await body(request, 18*1024*1024);
      if (segments[1] === 'heartbeat' && segments.length === 2) {
        await expireJobs(env,time);
        await run(env, "INSERT INTO bridge_state(id,heartbeat,available,reason) VALUES('mac',?,?,?) ON CONFLICT(id) DO UPDATE SET heartbeat=excluded.heartbeat,available=excluded.available,reason=excluded.reason",time,data.available===true?1:0,String(data.reason||'').slice(0,200));
        return json({ok:true});
      }
      if (segments[1] === 'claim' && segments.length === 2) {
        await expireJobs(env,time);
        const candidate = await first(env, "SELECT j.*,s.slug AS shop_slug,p.status AS product_status,p.photo_media_id AS current_photo,m.object_key AS garment_key,m.mime_type AS garment_mime FROM tryon_jobs j JOIN shops s ON s.id=j.shop_id JOIN products p ON p.id=json_extract(j.product_snapshot,'$.id') JOIN media m ON m.id=j.source_media_id WHERE j.status='queued' AND j.expires_at>? ORDER BY j.created_at LIMIT 1",time);
        if (!candidate) return json({job:null});
        if (!allowed(env,candidate.shop_slug) || candidate.product_status !== 'published' || candidate.current_photo !== candidate.source_media_id) {
          const rejected=await first(env,"UPDATE tryon_jobs SET status='failed',error='This garment is no longer available for try-on.',updated_at=? WHERE id=? AND status='queued' RETURNING *",time,candidate.id);
          if(rejected){await deleteJobImages(env,rejected);await run(env,'UPDATE tryon_jobs SET input_key=NULL WHERE id=?',candidate.id);}
          return json({job:null});
        }
        const claimToken = crypto.randomUUID();
        const claimed = await first(env,"UPDATE tryon_jobs SET status='running',claim_token=?,updated_at=? WHERE id=? AND status='queued' RETURNING id",claimToken,time,candidate.id);
        if (!claimed) return json({job:null});
        const [photo,garment] = await Promise.all([env.BUCKET.get(candidate.input_key),env.BUCKET.get(candidate.garment_key)]);
        if (!photo || !garment || photo.size>PHOTO_LIMIT || garment.size>PHOTO_LIMIT) {
          await run(env,"UPDATE tryon_jobs SET status='failed',error='A reference photo is unavailable.',updated_at=? WHERE id=?",time,candidate.id);
          return json({job:null});
        }
        return json({job:{id:candidate.id,claimToken,requestId:candidate.request_id,shopSlug:candidate.shop_slug,product:JSON.parse(candidate.product_snapshot),photo:{dataUrl:`data:${photo.httpMetadata?.contentType||'image/jpeg'};base64,${Buffer.from(await photo.arrayBuffer()).toString('base64')}`,fileName:'shopper-photo'},garment:{dataUrl:`data:${candidate.garment_mime};base64,${Buffer.from(await garment.arrayBuffer()).toString('base64')}`,fileName:'garment-reference'}}});
      }
      if (segments[1] === 'jobs' && UUID.test(segments[2]||'') && segments.length === 4) {
        const job = await first(env,'SELECT * FROM tryon_jobs WHERE id=?',segments[2]);
        if (!job || !UUID.test(data.claimToken||'') || job.claim_token !== data.claimToken) throw fail('Worker claim not found.',404);
        if (segments[3] === 'progress') {
          if (job.status === 'running' && job.expires_at>time) await run(env,'UPDATE tryon_jobs SET updated_at=? WHERE id=? AND status=\'running\'',time,job.id);
          return json({cancelled:job.status!=='running'||job.expires_at<=time});
        }
        if (segments[3] === 'complete' && job.status === 'succeeded' && job.expires_at>time) {
          if(job.input_key){await env.BUCKET.delete(job.input_key);await run(env,'UPDATE tryon_jobs SET input_key=NULL WHERE id=?',job.id);}
          return json({ok:true,alreadyCompleted:true});
        }
        if (job.status !== 'running' || job.expires_at<=time) return json({cancelled:true},409);
        if (segments[3] === 'fail') {
          const failed=await first(env,"UPDATE tryon_jobs SET status='failed',error=?,updated_at=? WHERE id=? AND status='running' RETURNING *",'The Mac could not complete a verified preview. No automatic retry was made.',time,job.id);
          if(failed){await deleteJobImages(env,failed);await run(env,'UPDATE tryon_jobs SET input_key=NULL WHERE id=?',job.id);}
          return json({ok:true});
        }
        if (segments[3] === 'complete') {
          const result = decodeQueueImage(data.result?.dataUrl,RESULT_LIMIT);
          if (data.proof?.tool !== 'image_generation' || data.proof?.sha256 !== await hash(result.bytes)) throw fail('Verified native result proof required.');
          // Every completion attempt owns its own object. A losing retry must never
          // delete the winning attempt's result after a client-side timeout.
          const key = `private-tryon/${job.id}/result-${crypto.randomUUID()}`;
          // Persist the object key before storage: an ambiguous PUT failure must
          // not strand an untracked personal image outside later cleanup.
          await run(env,'INSERT INTO tryon_objects(object_key,job_id,created_at) VALUES(?,?,?)',key,job.id,time);
          await env.BUCKET.put(key,result.bytes,{httpMetadata:{contentType:result.type}});
          const updated = await first(env,"UPDATE tryon_jobs SET status='succeeded',result_key=?,result_mime=?,updated_at=? WHERE id=? AND status='running' RETURNING id",key,result.type,time,job.id);
          if (!updated) {
            await env.BUCKET.delete(key);
            await run(env,'DELETE FROM tryon_objects WHERE object_key=?',key);
            const latest=await first(env,'SELECT status FROM tryon_jobs WHERE id=?',job.id);
            return latest?.status==='succeeded'?json({ok:true,alreadyCompleted:true}):json({cancelled:true},409);
          }
          if (job.input_key) { await env.BUCKET.delete(job.input_key); await run(env,'UPDATE tryon_jobs SET input_key=NULL WHERE id=?',job.id); }
          return json({ok:true});
        }
      }
      throw fail('Worker route not found.',404);
    }
    if (request.method === 'POST' && segments.length === 0) {
      sameOrigin(request);
      const userId=request.headers.get('oai-authenticated-user-id'),email=request.headers.get('oai-authenticated-user-email');
      if (!userId || !email) throw fail('Sign in with ChatGPT to request a preview.',401);
      const data=await body(request);
      if (Object.keys(data).some(k=>!['shopSlug','productId','photo','consent','requestId'].includes(k)) || data.consent!==true || !UUID.test(data.requestId||'') || !UUID.test(data.productId||'')) throw fail('Select a garment and explicitly consent to one preview.');
      const shop=await first(env,'SELECT * FROM shops WHERE slug=?',data.shopSlug);
      if (!shop) throw fail('Shop not found.',404);
      const product=await first(env,"SELECT * FROM products WHERE id=? AND shop_id=? AND status='published'",data.productId,shop.id);
      if (!product?.photo_media_id) throw fail('This product needs a clear garment cover photo before try-on.');
      const source=await first(env,"SELECT * FROM media WHERE id=? AND shop_id=? AND kind='photo'",product.photo_media_id,shop.id);
      if (!source || source.byte_size>PHOTO_LIMIT) throw fail('The garment photo is unavailable.');
      const image=decodeQueueImage(data.photo?.dataUrl);
      const inputHash=await hash(Buffer.concat([image.bytes,encoder.encode(JSON.stringify([shop.id,product.id,source.id,product.version]))]));
      const token=await tokenFor(env,userId,data.requestId);
      const existing=await first(env,'SELECT * FROM tryon_jobs WHERE user_id=? AND request_id=?',userId,data.requestId);
      if (existing) {
        if (existing.input_hash!==inputHash) throw fail('This request ID has different inputs.',409);
        return json({...publicJob(existing),token},202);
      }
      const capability=await getTryonCapability(env,shop.slug,time);
      if (!capability.available) throw fail(capability.reason,503);
      const id=crypto.randomUUID(), inputKey=`private-tryon/${id}/input`;
      const snapshot=JSON.stringify({id:product.id,title:product.title,description:product.description,colour:product.colour,category:product.category,work:product.work,fabric:product.fabric});
      // Single conditional SQL write is the quota boundary across concurrent requests.
      const inserted=await first(env,"INSERT INTO tryon_jobs(id,request_id,shop_id,user_id,token_hash,input_hash,source_media_id,product_snapshot,input_key,status,created_at,updated_at,expires_at) SELECT ?,?,?,?,?,?,?,?,?, 'uploading',?,?,? WHERE (SELECT COUNT(*) FROM tryon_jobs WHERE created_at>?) < 5 AND (SELECT COUNT(*) FROM tryon_jobs WHERE user_id=? AND created_at>?) < 2 AND NOT EXISTS(SELECT 1 FROM tryon_jobs WHERE user_id=? AND status IN ('uploading','queued','running') AND expires_at>?) ON CONFLICT(user_id,request_id) DO NOTHING RETURNING *",id,data.requestId,shop.id,userId,await hash(token),inputHash,source.id,snapshot,inputKey,time,time,time+TTL,time-TTL,userId,time-TTL,userId,time);
      if (!inserted) {
        const concurrent=await first(env,'SELECT * FROM tryon_jobs WHERE user_id=? AND request_id=?',userId,data.requestId);
        if (concurrent && concurrent.input_hash===inputHash) return json({...publicJob(concurrent),token},202);
        throw fail('Preview limit reached or a preview is already active. This pilot allows 2 per person and 5 total per day.',429);
      }
      try {
        await run(env,'INSERT INTO tryon_objects(object_key,job_id,created_at) VALUES(?,?,?)',inputKey,id,time);
        await env.BUCKET.put(inputKey,image.bytes,{httpMetadata:{contentType:image.type}});
      }
      catch { await run(env,"UPDATE tryon_jobs SET status='failed',error='Photo upload failed.',updated_at=? WHERE id=?",time,id); throw fail('Photo upload failed. No generation was started.',503); }
      const queued=await first(env,"UPDATE tryon_jobs SET status='queued' WHERE id=? AND status='uploading' RETURNING *",id);
      if (!queued) { await env.BUCKET.delete(inputKey); throw fail('This preview was cancelled.',409); }
      return json({...publicJob(queued),token},202);
    }
    if (UUID.test(segments[0]||'') && segments.length<=2) {
      const job=await first(env,'SELECT * FROM tryon_jobs WHERE id=?',segments[0]);
      const token=request.headers.get('x-tryon-token');
      if (!job || !token || token.length>128 || await hash(token)!==job.token_hash) throw fail('Preview not found.',404);
      if (job.expires_at<=time) { await expireJobs(env,time); throw fail('This preview has expired.',410); }
      if (request.method==='DELETE' && segments.length===1) {
        sameOrigin(request);
        // Fence completion first and atomically capture the latest object keys.
        // Keys remain durable until deletion succeeds, making removal retryable.
        const cancelled=await first(env,"UPDATE tryon_jobs SET status='cancelled',updated_at=? WHERE id=? RETURNING *",time,job.id);
        await deleteJobImages(env,cancelled);
        await run(env,"UPDATE tryon_jobs SET input_key=NULL,result_key=NULL WHERE id=? AND status='cancelled'",job.id);
        return json({id:job.id,status:'cancelled'});
      }
      if (request.method==='GET' && segments.length===1) return json(publicJob(job));
      if (request.method==='GET' && segments[1]==='result' && job.status==='succeeded') {
        const object=await env.BUCKET.get(job.result_key); if (!object) throw fail('Preview unavailable.',404);
        return new Response(object.body,{headers:{'content-type':job.result_mime,'cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
      }
    }
    throw fail('Not found.',404);
  } catch(error) {
    return json({error:error.status?error.message:'The request could not be completed.'},error.status||500);
  }
}
