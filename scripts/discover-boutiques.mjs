import {appendFile, mkdir, readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {openSession, PUBLIC_DEMO, sendIntroductionDM} from './lib/outreach-dm.mjs';
import {readFeed, inspectProfile, dismissPost} from '../.agents/skills/instagram-boutique-recommendations/scripts/recommendations.mjs';

const locations=/\b(Mumbai|Delhi|Jaipur|Surat|Chandigarh|Ahmedabad|Hyderabad|Lucknow|Kolkata|Bengaluru|Bangalore|Pune|Ludhiana|Chennai|Indore|Nakodar)\b/i;
const noDM=/\b(?:no|avoid|do not|don['’]t)\s+(?:direct messages?|dms?|dm['’]s|message)/i;
const socialDomains=['instagram.com','facebook.com','wa.me','whatsapp.com','threads.net','threads.com','youtube.com'];
function isSocial(url) {
  try { const host=new URL(url).hostname;return socialDomains.some(d=>host===d||host.endsWith('.'+d)); }
  catch {return false;}
}
export function isLehengaBoutique(bio) {
  return locations.test(bio) && /leh[ae]ng[ae]|lengha/i.test(bio) && /\b(?:orders?|boutique|store|shop|showroom)\b/i.test(bio);
}

export async function qualify(profile,search,{allBoutiques=false}={}) {
  const {handle,bio,links,multipleLinks}=profile;
  if(profile.noDM||noDM.test(bio))return 'exclude: no DMs';
  const evidence = [bio,profile.postDescriptions].filter(Boolean).join(' ');
  const city = evidence.match(locations)?.[0];
  if (!isLehengaBoutique(evidence)) return 'review: retail category or location unclear';
  if (allBoutiques) return 'eligible: confirmed lehenga boutique';
  const name=handle.replace(/[._]/g,' ');
  const urls=await search(name+' '+city+' '+handle+' lehenga boutique official website');
  const merchantName = handle.replace(/[^a-z0-9]/gi,'').toLowerCase();
  const external = links.filter(url => !isSocial(url));
  if (external.some(url => {
    const host = new URL(url).hostname.replace(/^www\./,'').split('.')[0];
    return host.replace(/-/g,'') === merchantName;
  })) return 'exclude: merchant website linked';
  if(!urls?.length)return 'hold: website search unavailable or empty';
  // A social-only result set needs an exact match to the seller. Any business site or
  // directory result goes to review rather than guessing who owns the domain.
  const match=urls.some(u=>{try{const v=new URL(u);return /^(www\.)?instagram\.com$/.test(v.hostname)&&v.pathname.toLowerCase().replace(/^\/|\/$/g,'')===handle;}catch{return false;}});
  if (multipleLinks || external.length) return 'review: verify linked destinations for merchant website';
  if(!match||urls.some(u=>!isSocial(u)))return 'review: website evidence ambiguous';
  return 'eligible: no standalone site found';
}
async function localSearch(query){
  try {
    const r=await fetch('http://127.0.0.1:3012/v2/search',{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({query,limit:10,sources:['web']}),signal:AbortSignal.timeout(20000)});
    if(!r.ok)return null;
    const j=await r.json();return j.success&&Array.isArray(j.data?.web)?j.data.web.map(x=>x.url):null;
  } catch{return null;}
}
async function main(){
  const {values}=parseArgs({options:{'all-boutiques':{type:'boolean'},handles:{type:'string',multiple:true},limit:{type:'string',default:'50'},send:{type:'boolean'},dismiss:{type:'boolean'},help:{type:'boolean'}}});
  if(values.help){console.log('outreach:discover -- [--limit 50] [--all-boutiques] [--send] [--dismiss]. Limit counts distinct identified lehenga boutiques. Default records decisions only.');return;}
  const limit=Number(values.limit);if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Use a limit from 1 to 100.');
  const root=fileURLToPath(new URL('../',import.meta.url)),dir=path.join(root,'workspace/outreach'),journal=path.join(dir,'recommendations.jsonl');
  await mkdir(dir,{recursive:true,mode:0o700});
  const optional=async(p,fn,empty)=>{try{return await fn(p);}catch(e){if(e.code==='ENOENT')return empty;throw e;}};
  const previous=await optional(journal,p=>readFile(p,'utf8'),'');
  const keepExclusion = row => {
    if (!/^exclude/i.test(row.decision)) return false;
    const websiteOnly = row.decision === 'exclude: merchant website linked' ||
      (row.decision === 'Exclude' && /^(?:Expanded profile links to|Profile links to) /i.test(row.website || ''));
    return !(values['all-boutiques'] && websiteOnly);
  };
  const skipped=new Set(previous.split('\n').filter(Boolean).map(l=>JSON.parse(l)).filter(r=>keepExclusion(r)||r.dm==='submitted').map(r=>r.handle));
  const receipts=new Set(await optional(path.join(dir,'dm'),readdir,[]));
  const trackerRoot=path.resolve(root,'../outputs');
  const trackers=(await optional(trackerRoot,readdir,[])).filter(n=>/^boutique-outreach-.*\.csv$/.test(n));
  for(const file of trackers){
    const code="import csv,json,sys; rows=csv.DictReader(open(sys.argv[1],encoding='utf-8-sig')); print(json.dumps([r['Instagram handle'] for r in rows if (r.get('Future outreach','').startswith('Exclude') and not (sys.argv[2]=='all' and r.get('Website qualification','')=='Exclude — standalone website identified')) or r.get('First DM','').startswith('Sent')]))";
    for(const handle of JSON.parse(execFileSync('python3',['-c',code,path.join(trackerRoot,file),values['all-boutiques']?'all':'filtered'],{encoding:'utf8'})))skipped.add(handle);
  }
  const seen=new Set();let count=0,sent=0,inspected=0;
  const context=await openSession();
  try{
    const home=await context.newPage(),profile=await context.newPage();
    home.setDefaultTimeout(12000);profile.setDefaultTimeout(10000);
    await home.goto('https://www.instagram.com/');
    const notifications = home.getByRole('dialog').filter({hasText: /turn on notifications/i});
    const later = notifications.getByRole('button', {name: 'Not Now', exact: true});
    const account = home.getByRole('link', {name: "rd.ai.studio's profile picture", exact: true}).first();
    await account.or(later).first().waitFor();
    if (await later.isVisible()) await later.click();
    const seeds = (values.handles || []).map(handle => ({handle,post:null}));
    let previousTail, unchanged = 0;
    while (count < limit && unchanged < 5) {
      const candidates=seeds.length ? seeds.splice(0) : await readFeed(home);
      for(const candidate of candidates){
        const {handle,post}=candidate;if(count>=limit||seen.has(handle))continue;
        seen.add(handle);
        const key=createHash('sha256').update(new URL(PUBLIC_DEMO).origin+':'+handle).digest('hex');
        if(skipped.has(handle)||receipts.has(key+'.intro.json')||receipts.has(key+'.json'))continue;
        const info=await inspectProfile(profile,handle);
        inspected++;
        if (!isLehengaBoutique([info.bio,info.postDescriptions].join(' '))) continue;
        count++;
        const decision=await qualify(info,localSearch,{allBoutiques:values['all-boutiques']});
        const record={handle,post,decision,at:new Date().toISOString(),dm:'not sent'};
        const save=()=>appendFile(journal,JSON.stringify(record)+'\n',{mode:0o600});
        await save();
        if(values.send&&decision.startsWith('eligible:')){
          // Reuse the same verified context without closing the shared feed.
          const launch = async () => {
            const tab = await context.newPage();
            return {newPage: async () => tab, close: () => tab.close()};
          };
          record.dm=await sendIntroductionDM({root,profile:{handle,url:profile.url()},requireEmptyThread:true,launch});
          await save();if(record.dm==='submitted')sent++;
        }
        if(post&&values.dismiss&&(decision.startsWith('exclude:')||record.dm==='submitted')){
          record.feedback=await dismissPost(home,candidate);await save();
        }
        console.log(handle,decision,record.dm);
      }
      if (count >= limit) break;
      const cards = home.getByRole('article');
      const last = cards.last();
      if (await last.count()) await last.scrollIntoViewIfNeeded();
      const tail = await last.locator('a[href]').evaluateAll(links =>
        links.map(link => link.pathname).find(href => /\/(?:p|reel)\/[\w-]+\/?$/.test(href)));
      unchanged = tail === previousTail ? unchanged + 1 : 0;
      previousTail = tail;
      await home.mouse.wheel(0, 1000);
      await home.waitForTimeout(2000);
    }
    console.log({inspected, boutiquesScreened:count, submitted:sent, stop:count===limit ? "target reached" : "feed stopped advancing"});
  }finally{await context.close();}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main().catch(e=>{console.error(e.message);process.exitCode=1;});
