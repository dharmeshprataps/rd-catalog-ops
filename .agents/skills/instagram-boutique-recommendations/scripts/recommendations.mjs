// Operates on an already authenticated Playwright Page. Discovery has no side effects.
export async function readFeed(page) {
  if (new URL(page.url()).origin !== 'https://www.instagram.com' || new URL(page.url()).pathname !== '/') throw Error('Open Instagram home first');
  await page.getByRole('link', {name:"rd.ai.studio's profile picture", exact:true}).first().waitFor();
  const own = page.getByRole('link', {name:"rd.ai.studio's profile picture",exact:true}).first();
  if (new URL(await own.getAttribute('href'),page.url()).pathname !== '/rd.ai.studio/') throw Error('Wrong sending account');
  return page.getByRole('article').evaluateAll(posts => posts.flatMap(post => {
    if (!post.getBoundingClientRect().height || /^(Ad|Sponsored)$/mi.test(post.innerText)) return [];
    const buttons = [...post.querySelectorAll('button,[role=button]')];
    if (!buttons.some(b => b.innerText.trim() === 'Follow')) return [];
    const links = [...post.querySelectorAll('a[href]')];
    const permalink = links.find(a => /^\/(p|reel)\/[\w-]+\/$/.test(a.pathname));
    if (!permalink) return [];
    const handles = new Set(links.slice(0,links.indexOf(permalink)).filter(a => a.origin === location.origin && /^\/[\w.]+\/$/.test(a.pathname)).map(a => a.pathname.split('/')[1]));
    return handles.size === 1 ? [{handle:[...handles][0],post:permalink.pathname}] : [];
  }));
}

export async function dismissPost(page, candidate) {
  const current = await readFeed(page);
  if (!current.some(c => c.handle === candidate.handle && c.post === candidate.post)) throw Error('Recommendation no longer matches');
  const card = page.getByRole('article').filter({has:page.locator('a[href="'+candidate.post+'"]')});
  await card.getByRole('button',{name:'More Options',exact:true}).click();
  const link = page.getByRole('link',{name:'Go to post',exact:true});
  if (new URL(await link.getAttribute('href'),page.url()).pathname !== candidate.post) throw Error('Post menu mismatch');
  await page.getByRole('button',{name:'Not interested',exact:true}).click();
  const target = page.getByRole('button',{name:"Don't suggest posts from "+candidate.handle,exact:true});
  if (!await target.isVisible()) return 'post feedback only; account unconfirmed';
  await target.click();
  await page.getByText("We won't suggest posts from "+candidate.handle+".",{exact:true}).waitFor({timeout:6000});
  return 'account dismissal confirmed';
}

// Return profile evidence to the reviewer. Absence of a bio URL is never a qualification.
export async function inspectProfile(page, handle) {
  if (!/^[a-z0-9._]{1,30}$/.test(handle)) throw Error('Invalid profile handle');
  await page.goto('https://www.instagram.com/'+handle+'/');
  const main=page.getByRole('main');
  await main.getByRole('heading',{name:handle,exact:true}).waitFor({timeout:8000});
  const more=main.locator('header').getByRole('button',{name:'more',exact:true});
  if(await more.count()===1 && await more.isVisible()) await more.click();
  const bio=await main.locator('header').innerText({timeout:5000});
  const links=await main.locator('header a[href]').evaluateAll(nodes=>nodes.flatMap(a=>{
    const url=new URL(a.href);
    const target=url.hostname==='l.instagram.com' ? url.searchParams.get('u') : a.href;
    if (!target) return [];
    try {
      const parsed=new URL(target);
      return /^https?:$/.test(parsed.protocol) && parsed.hostname!=='www.instagram.com' ? [parsed.origin+parsed.pathname] : [];
    } catch { return []; }
  }));
  const postDescriptions = await main.locator('a[href] img[alt]').evaluateAll((images, owner) =>
    images.filter(image => image.closest('a').pathname.startsWith('/' + owner + '/'))
      .slice(0, 9).map(image => image.alt).join(' '), handle);
  return {handle,bio,postDescriptions,links:[...new Set(links)],noDM:/\bno\s+d[mM][’']?s?\b/i.test(bio),multipleLinks:/and \d+ more/i.test(bio)};
}
