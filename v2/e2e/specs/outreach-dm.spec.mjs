import {test, expect} from '@playwright/test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sendCatalogueDM} from '../../../scripts/lib/outreach-dm.mjs';

test('a ready catalogue DM is addressed to the named shop and submitted only once', async ({browser}) => {
  const root = await mkdtemp(join(tmpdir(),'catalogue-dm-'));
  const previewUrl = 'https://catalogue.example/preview/fixture';
  const result = {prospect:{id:'fixture',profileUrl:'https://www.instagram.com/sample.shop/',profileHandle:'sample.shop',status:'ready'},
    previewUrl,outreachDraft:'Hello from the studio!\n\nHere is your catalogue: '+previewUrl};
  let recipient = 'different.shop', visits = 0;
  const submissions = [];
  const launch = async () => {
    visits++;
    const context = await browser.newContext();
    await context.exposeFunction('captureSubmission', value => submissions.push(value));
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (url === result.prospect.profileUrl) return route.fulfill({contentType:'text/html',body:
        '<main><button onclick="location.href=\'/direct/t/123/\'">Message</button></main>'});
      if (url !== 'https://www.instagram.com/direct/t/123/') return route.abort();
      return route.fulfill({contentType:'text/html',body:
        '<main><header><a href="/'+recipient+'/">Shop profile</a></header><textarea aria-label="Message"></textarea><button>Send</button><article></article></main>'+
        '<script>document.querySelector("button").onclick=()=>{const box=document.querySelector("textarea");captureSubmission(box.value);document.querySelector("article").textContent=box.value;box.value="";}</script>'});
    });
    return context;
  };
  const send = () => sendCatalogueDM({root,result,launch});
  try {
    await expect(send()).rejects.toThrow('DM was not submitted');
    expect(submissions).toEqual([]);
    recipient = 'sample.shop';
    expect(await send()).toBe('submitted');
    expect(await send()).toBe('already-submitted');
    expect(submissions).toEqual([result.outreachDraft]);
    expect(visits).toBe(2);
  } finally { await rm(root,{recursive:true,force:true}); }
});
