import {test, expect} from '@playwright/test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sendCatalogueDM, sendIntroductionDM, PUBLIC_DEMO, introductionDraft} from '../../../scripts/lib/outreach-dm.mjs';

async function fixture(browser, {loseConfirmation = false, race = false} = {}) {
  const root = await mkdtemp(join(tmpdir(),'catalogue-dm-'));
  const previewUrl = PUBLIC_DEMO + 'preview/fixture';
  const result = {prospect:{id:'fixture',profileUrl:'https://www.instagram.com/sample.shop/',profileHandle:'sample.shop',status:'ready'},
    previewUrl,outreachDraft:'Hello from the studio!\n\nHere is your catalogue: '+previewUrl};
  let recipient = 'sample.shop', visits = 0, arrivals = 0, release;
  const gate = race ? new Promise(resolve => { release = resolve; }) : null;
  const submissions = [];
  const launch = async () => {
    visits++;
    const context = await browser.newContext();
    await context.exposeBinding('captureSubmission', async ({page}, value) => {
      submissions.push(value);
      if (loseConfirmation) await page.close();
    });
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (url === result.prospect.profileUrl) return route.fulfill({contentType:'text/html',body:
        '<main><button onclick="location.href=\'/direct/t/123/\'">Message</button></main>'});
      if (url !== 'https://www.instagram.com/direct/t/123/') return route.abort();
      if (gate) {
        if (++arrivals === 2) release();
        await gate;
      }
      return route.fulfill({contentType:'text/html',body:
        '<main><header><a href="/'+recipient+'/">Shop profile</a></header><textarea aria-label="Message"></textarea><button>Send</button><article></article></main>'+
        '<script>document.querySelector("button").onclick=async()=>{const box=document.querySelector("textarea");await captureSubmission(box.value);document.querySelector("article").textContent=box.value;box.value="";}</script>'});
    });
    return context;
  };
  const send = () => sendCatalogueDM({root,result,launch});
  const intro = () => sendIntroductionDM({root, profile:{handle:'sample.shop',url:result.prospect.profileUrl}, launch});
  return {send, intro, submissions, result, visits: () => visits, recipient: value => { recipient = value; },
    cleanup: () => rm(root,{recursive:true,force:true})};
}

test('a ready catalogue DM is addressed to the named shop and submitted only once', async ({browser}) => {
  const f = await fixture(browser);
  try {
    f.recipient('different.shop');
    await expect(f.send()).rejects.toThrow('DM was not submitted');
    expect(f.submissions).toEqual([]);
    f.recipient('sample.shop');
    expect(await f.send()).toBe('submitted');
    expect(await f.send()).toBe('already-submitted');
    expect(f.submissions).toEqual([f.result.outreachDraft]);
    expect(f.visits()).toBe(2);
  } finally { await f.cleanup(); }
});

test('losing the thread after clicking Send preserves the uncertain receipt', async ({browser}) => {
  const f = await fixture(browser,{loseConfirmation:true});
  try {
    await expect(f.send()).rejects.toThrow('A submission may already have occurred');
    await expect(f.send()).rejects.toThrow('A submission may already have occurred');
    expect(f.submissions).toEqual([f.result.outreachDraft]);
    expect(f.visits()).toBe(1);
  } finally { await f.cleanup(); }
});

test('two simultaneous commands for the same shop submit only once', async ({browser}) => {
  const f = await fixture(browser,{race:true});
  try {
    const results = await Promise.allSettled([f.send(), f.send()]);
    const outcomes = results.map(item => item.status === 'fulfilled' ? item.value : item.reason.message);
    expect(outcomes.filter(value => value === 'submitted')).toHaveLength(1);
    expect(outcomes.some(value => value === 'already-submitted' || value.startsWith('A submission may already have occurred'))).toBe(true);
    expect(await f.send()).toBe('already-submitted');
    expect(f.submissions).toEqual([f.result.outreachDraft]);
    expect(f.visits()).toBe(2);
  } finally { await f.cleanup(); }
});

test('the shared demo intro and a subsequent requested preview each send once', async ({browser}) => {
  const f = await fixture(browser);
  try {
    expect(await f.intro()).toBe('submitted');
    expect(await f.intro()).toBe('already-submitted');
    expect(await f.send()).toBe('submitted');
    expect(await f.intro()).toBe('already-submitted');
    expect(await f.send()).toBe('already-submitted');
    expect(f.submissions).toEqual([introductionDraft(),f.result.outreachDraft]);
  } finally { await f.cleanup(); }
});
