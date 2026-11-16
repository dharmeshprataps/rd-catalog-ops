// First-party, bounded anonymous session measurements. No shopper photos,
// account identifiers, raw searches or full referring URLs are collected.
const SESSION_MS = 30 * 60 * 1000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const KINDS = new Set(['visit', 'impression', 'product-open', 'whatsapp-tap', 'reel-play']);
const noop = {record(){},observeCards(){},flush:async()=>{},dispose(){}};
export function sourceChannel(href, referrer = '') {
  try {
    const url = new URL(href), tag = String(url.searchParams.get('utm_source') || '').toLowerCase();
    if (['instagram', 'ig'].includes(tag)) return 'instagram';
    if (['whatsapp', 'wa'].includes(tag)) return 'whatsapp';
    if (tag) return 'other';
    if (!referrer) return 'direct';
    const previous = new URL(referrer);
    if (previous.origin === url.origin) return 'direct';
    if (previous.hostname === 'instagram.com' || previous.hostname.endsWith('.instagram.com')) return 'instagram';
    if (['wa.me', 'whatsapp.com'].includes(previous.hostname) || previous.hostname.endsWith('.whatsapp.com')) return 'whatsapp';
    return 'other';
  } catch { return 'direct'; }
}
export function createMetricsTracker({shopSlug, document:doc=globalThis.document, window:win=globalThis.window, navigator:nav=globalThis.navigator, fetch:fetcher=globalThis.fetch, storage:providedStorage, now=Date.now, setTimer=setTimeout, clearTimer=clearTimeout} = {}) {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/.test(shopSlug || '') || !doc || !win || nav?.webdriver || typeof fetcher !== 'function' || typeof globalThis.crypto?.randomUUID !== 'function') return noop;
  let storage; try { storage = providedStorage === undefined ? win.sessionStorage : providedStorage; } catch {}
  const storageKey = `rdai-insights:${shopSlug}`;
  let session, disposed=false, timer, sending=false, failedAttempts=0, observer;
  const queue=[], seen=new Set(), impressionTimers=new Map(), observed=new Map();
  function getSession() {
    const time=now();
    if (!session) { try { const stored=JSON.parse(storage?.getItem(storageKey) || 'null'); if (UUID.test(stored?.id || '') && Number.isFinite(stored.last) && stored.last<=time && time-stored.last<SESSION_MS) session=stored; } catch {} }
    if (!session || time-session.last>=SESSION_MS || session.last>time) { session={id:crypto.randomUUID(),last:time};seen.clear(); }
    session.last=time; try { storage?.setItem(storageKey,JSON.stringify(session)); } catch {}
    return session.id;
  }
  const channel=sourceChannel(win.location?.href || '',doc.referrer || '');
  function schedule() { if (!disposed && !timer && queue.length) timer=setTimer(()=>{timer=null;void flush();},3000); }
  function record(kind, fields={}) {
    if (disposed || !KINDS.has(kind) || doc.hidden) return;
    if (fields.productId !== undefined && !UUID.test(fields.productId)) return;
    if (['impression','product-open','reel-play'].includes(kind) && !fields.productId) return;
    if (kind==='reel-play' && (!Number.isInteger(fields.mediaIndex) || fields.mediaIndex<0 || fields.mediaIndex>11)) return;
    const sessionId=getSession();
    // A new session always has a visit, including one started on a long-open page.
    if (kind!=='visit' && !seen.has('visit::')) record('visit');
    const key=`${kind}:${fields.productId||''}:${kind==='reel-play'?fields.mediaIndex:''}`;
    if (seen.has(key) || seen.size>=100 || queue.length>=100) return;
    seen.add(key);
    const event={id:crypto.randomUUID(),kind,...fields.productId?{productId:fields.productId}:{},...kind==='reel-play'?{mediaIndex:fields.mediaIndex}:{},...kind==='visit'?{source:channel}:{}};
    queue.push({sessionId,event}); schedule();
  }
  async function flush() {
    if (disposed || sending || !queue.length) return;
    clearTimer(timer);timer=null;sending=true;
    const sessionId=queue[0].sessionId, batch=queue.filter(item=>item.sessionId===sessionId).slice(0,20);
    try {
      const response=await fetcher('/api/platform/metrics/events',{method:'POST',credentials:'same-origin',cache:'no-store',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify({shopSlug,sessionId,events:batch.map(item=>item.event)}),signal:AbortSignal.timeout(10000)});
      if (response.ok || (response.status>=400 && response.status<500)) { const ids=new Set(batch.map(item=>item.event.id));for(let i=queue.length-1;i>=0;i--)if(ids.has(queue[i].event.id))queue.splice(i,1);failedAttempts=0; }
      else failedAttempts++;
      await response.body?.cancel?.();
    } catch { failedAttempts++; }
    finally {sending=false;if(failedAttempts>=3)queue.length=0;schedule();}
  }
  function beacon() {
    if (!queue.length || sending || !nav?.sendBeacon) {void flush();return;}
    clearTimer(timer);timer=null;
    const sessionId=queue[0].sessionId,batch=queue.filter(item=>item.sessionId===sessionId).slice(0,20);
    try {if(nav.sendBeacon('/api/platform/metrics/events',new Blob([JSON.stringify({shopSlug,sessionId,events:batch.map(item=>item.event)})],{type:'application/json'}))){const ids=new Set(batch.map(item=>item.event.id));for(let i=queue.length-1;i>=0;i--)if(ids.has(queue[i].event.id))queue.splice(i,1);}} catch {}
  }
  function stopImpressions() {for(const timer of impressionTimers.values())clearTimer(timer);impressionTimers.clear();}
  function observeCards(cards) {
    stopImpressions();observer?.disconnect();observed.clear();
    if (typeof win.IntersectionObserver!=='function') return;
    observer=new win.IntersectionObserver(entries=>{
      for (const entry of entries) {
        const productId=observed.get(entry.target);if(!productId)continue;
        clearTimer(impressionTimers.get(entry.target));impressionTimers.delete(entry.target);
        if(entry.isIntersecting && entry.intersectionRatio>=0.5 && !doc.hidden) {
          const handle=setTimer(()=>{impressionTimers.delete(entry.target);if(!doc.hidden&&!disposed)record('impression',{productId});},1000);
          impressionTimers.set(entry.target,handle);
        }
      }
    },{threshold:[0,0.5,1]});
    for(const card of cards)if(UUID.test(card.dataset.productId||'')){observed.set(card,card.dataset.productId);observer.observe(card);}
  }
  const visibility=()=>{if(doc.hidden){stopImpressions();beacon();}else {for(const card of observed.keys()){observer?.unobserve(card);observer?.observe(card);}}};
  doc.addEventListener('visibilitychange',visibility);win.addEventListener('pagehide',beacon);
  record('visit');
  return {record,observeCards,flush,dispose(){beacon();disposed=true;clearTimer(timer);stopImpressions();observer?.disconnect();doc.removeEventListener('visibilitychange',visibility);win.removeEventListener('pagehide',beacon);}};
}
