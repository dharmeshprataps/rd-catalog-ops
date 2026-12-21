import { test, expect } from '@playwright/test';
import { readFeed, dismissPost } from '../../../.agents/skills/instagram-boutique-recommendations/scripts/recommendations.mjs';

test('recommendation discovery excludes ads and dismissal matches the post and account', async ({page}) => {
  const card = (name, label='') => '<article>'+label+'<a href="/'+name+'/">'+name+'</a><a href="/p/'+name+'/">1w</a><button>Follow</button><button>More Options</button></article>';
  await page.route('https://www.instagram.com/',route=>route.fulfill({contentType:'text/html',body:
    '<a href="/rd.ai.studio/">rd.ai.studio\'s profile picture</a>'+card('boutique')+card('sponsor','<div>Ad</div>')+
    '<section hidden><a href="/p/boutique/">Go to post</a><button>Not interested</button></section><button hidden>Don\'t suggest posts from boutique</button><p hidden>We won\'t suggest posts from boutique.</p>'+
    '<script>document.onclick=e=>{if(e.target.textContent==="More Options")document.querySelector("section").hidden=false;if(e.target.textContent==="Not interested")document.querySelector("button[hidden]").hidden=false;if(e.target.textContent.startsWith("Don"))document.querySelector("p").hidden=false}</script>'}));
  await page.goto('https://www.instagram.com/');
  const candidates=await readFeed(page);
  expect(candidates).toEqual([{handle:'boutique',post:'/p/boutique/'}]);
  await expect(dismissPost(page,{handle:'another',post:'/p/boutique/'})).rejects.toThrow('no longer matches');
  expect(await dismissPost(page,candidates[0])).toBe('account dismissal confirmed');
});
