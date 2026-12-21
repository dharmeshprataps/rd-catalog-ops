import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openSession} from './lib/outreach-dm.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const tracker=(...args)=>execFileSync('python3',['scripts/outreach-replies.py',...args],{cwd:root,encoding:'utf8'});
tracker();
const handles=JSON.parse(execFileSync('python3',['-c',
  "import json,sqlite3; print(json.dumps([r[0] for r in sqlite3.connect('workspace/outreach/responses.sqlite3').execute('SELECT handle FROM contacts ORDER BY checked,handle')]))"
],{cwd:root,encoding:'utf8'}));
const context=await openSession();
const page=await context.newPage();
page.setDefaultTimeout(8000);
try {
  await page.goto('https://www.instagram.com/');
  await page.locator('a[href="/rd.ai.studio/"]').first().waitFor();
  for (const handle of handles) {
    try {
      await page.goto('https://www.instagram.com/'+handle+'/');
      await page.getByRole('heading',{name:handle,exact:true}).waitFor();
      await page.getByRole('main').getByRole('button',{name:'Message',exact:true}).click();
      const recipient=page.getByRole('link',{name:'Open the profile page of '+handle,exact:true});
      const href=await recipient.getAttribute('href');
      if(new URL(href,page.url()).pathname.replaceAll('/','')!==handle) throw Error('recipient mismatch');
      const thread=page.locator('div').filter({has:recipient}).filter({has:page.getByRole('textbox')}).last();
      // Instagram can expose both the button and a nested image with the same label.
      const messages=thread.locator('[aria-label^="Reply to message from "]');
      const blocked=thread.getByText(/This account can.t receive your message because/);
      await Promise.race([messages.last().waitFor({state:'attached'}),blocked.first().waitFor()]);
      let status, summary;
      if(await blocked.count()){
        status='Delivery blocked'; summary='Instagram says this account cannot receive this message request.';
      } else {
        const sender=(await messages.last().getAttribute('aria-label')).slice('Reply to message from '.length).toLowerCase();
        if(sender==='rd.ai.studio'){
          status='Waiting for seller'; summary='The latest visible message is from the studio.';
        } else if(sender===handle){
          const body=await messages.last().evaluate(el => {
            const group=el.closest('[aria-label="Message actions"]');
            const bubble=group?.previousElementSibling;
            return bubble?.matches('article,[role="article"]') ? bubble.innerText : '';
          });
          if (/we are not looking for any other services|please (?:do not|stop) (?:contacting|messaging)|not interested/i.test(body)){
            status='Declined'; summary='Seller declined or asked to stop. Close this pitch.';
          } else if (/welcome to odhni/i.test(body) && /looking for a saree/i.test(body)){
            status='Retail welcome'; summary='Shopper-facing welcome. No catalogue request.';
          } else {
            status='Reply needed'; summary='The seller sent the latest message. Open the thread before replying.';
          }
        } else throw Error('unverified sender');
      }
      tracker('--handle',handle,'--status',status,'--summary',summary);
      console.log(handle,status);
    } catch(error) {
      if(!page.url().startsWith('https://www.instagram.com/') || /\/(accounts\/login|challenge|auth_platform)\//.test(page.url()) ||
        await page.getByText(/we restrict certain activity|try again later/i).count()) throw Error('Instagram session or access restricted');
      console.log(handle,'could not verify; previous observation retained');
    }
  }
} finally { await context.close(); }
console.log(tracker());
