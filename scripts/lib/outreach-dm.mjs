// Send a single ready catalogue through the signed-in Instagram web UI.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_INSTAGRAM_RUNTIME, profileHandle } from './instagram.mjs';

const threadUrl = /^https:\/\/www\.instagram\.com\/direct\/t\/[A-Za-z0-9_-]+\/?(?:\?.*)?$/;
const uncertain = () => new Error('A submission may already have occurred. Check the Instagram conversation before taking any further action.');

async function deliveryState(file) {
  try {
    const state = JSON.parse(await readFile(file, 'utf8'));
    if (state.status === 'submitted') return 'already-submitted';
    throw uncertain();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw uncertain();
  }
}

async function writeExclusive(file, data) {
  const fd = await open(file, 'wx', 0o600);
  try {
    await fd.writeFile(JSON.stringify(data));
    await fd.sync();
  } finally { await fd.close(); }
}

export async function openSession() {
  const runtime = DEFAULT_INSTAGRAM_RUNTIME;
  try {
    const {chromium} = await import(pathToFileURL(path.join(runtime, 'node_modules/playwright/index.mjs')).href);
    return await chromium.launchPersistentContext(path.join(runtime, 'instagram-browser-profile'), {
      executablePath: process.env.INSTAGRAM_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true, viewport: {width: 1280, height: 1000}, timeout: 30000
    });
  } catch {
    throw new Error('Cannot open the InstagramMediaQueue browser session. Check its installation and close other tools using that profile.');
  }
}

export const PUBLIC_DEMO = 'https://rdai-prateek-chander-preview.magic-flame-0058.chatgpt.site/';

export function introductionDraft() {
  return `Hi! Apni boutique ka catalogue ek link mein share kijiye. Pehla mahina ₹99, phir ₹149/month. Customer dress ki photos aur Reel dekhkar usi dress ke baare mein WhatsApp kar sakta hai.\n\nPhone pe sample dekhiye: ${PUBLIC_DEMO}\n\nAapke Instagram ki dresses ka preview bana ke bhejun?`;
}

export function sendIntroductionDM({root, profile, launch = openSession, requireEmptyThread = false}) {
  return sendMessage({root, profileUrl:profile.url, handle:profile.handle, outreachDraft:introductionDraft(),
    previewUrl:PUBLIC_DEMO, introduction:true, requireEmptyThread, launch});
}

export async function sendCatalogueDM({root, result, launch = openSession}) {
  const {prospect, outreachDraft, previewUrl} = result;
  const handle = profileHandle(prospect.profileUrl);
  if (prospect.status !== 'ready' || handle !== prospect.profileHandle || !outreachDraft?.includes(previewUrl)) {
    throw new Error('A matching, ready catalogue and its outreach draft are required.');
  }
  return sendMessage({root, profileUrl:prospect.profileUrl, handle, outreachDraft, previewUrl, prospectId:prospect.id, launch});
}

async function sendMessage({root, profileUrl, handle, outreachDraft, previewUrl, prospectId, introduction = false, requireEmptyThread = false, launch}) {
  if (profileHandle(profileUrl) !== handle) throw new Error('Recipient mismatch.');
  const directory = path.join(root, 'workspace', 'outreach', 'dm');
  const key = createHash('sha256').update(new URL(previewUrl).origin + ':' + handle).digest('hex');
  await mkdir(directory, {recursive:true, mode:0o700});
  const personalReceipt = path.join(directory, key + '.json');
  if (introduction && await deliveryState(personalReceipt)) return 'already-submitted';
  const file = introduction ? path.join(directory, key + '.intro.json') : personalReceipt;
  const previous = await deliveryState(file);
  if (previous) return previous;
  const browser = await launch();
  let reserved = false;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(profileUrl, {waitUntil:'domcontentloaded', timeout:30000});
    if (profileHandle(page.url()) !== handle) throw new Error('Unexpected profile.');
    await page.getByRole('main').getByRole('button', {name:'Message', exact:true}).click();
    if (requireEmptyThread) {
      const own=page.getByRole('link',{name:"rd.ai.studio's profile picture",exact:true}).first();
      if (profileHandle(new URL(await own.getAttribute('href'),page.url()).href)!=='rd.ai.studio') throw new Error('Unverified sender.');
      await page.getByRole('link',{name:'Open the profile page of '+handle,exact:true}).waitFor();
    } else await page.waitForURL(threadUrl, {timeout:12000});
    const destination = page.url();
    const main = page.getByRole('main');
    const header = main.locator('header, [role="banner"]');
    const recipient = requireEmptyThread ? page.getByRole('link',{name:'Open the profile page of '+handle,exact:true}) : header.locator('a:visible');
    const verifyRecipient = async () => {
      const links = await recipient.evaluateAll(nodes => nodes.map(a => a.href));
      const handles = new Set(links.flatMap(href => {
        try { return [profileHandle(href)]; } catch { return []; }
      }));
      if (page.url() !== destination || handles.size !== 1 || !handles.has(handle)) throw new Error('Unverified recipient.');
    };
    await recipient.first().waitFor();
    await verifyRecipient();
    const conversation=requireEmptyThread ? page.locator('div').filter({has:recipient}).filter({has:page.getByRole('textbox')}).last() : main;
    const composer = requireEmptyThread ? conversation.getByRole('textbox') : main.getByRole('textbox', {name:/message/i});
    await composer.waitFor();
    if ((await composer.evaluate(el => el.value ?? el.textContent)).trim()) throw new Error('Existing draft.');
    if (requireEmptyThread) {
      const viewProfile = conversation.getByRole('link', {name:'View profile', exact:true});
      await viewProfile.waitFor();
      if (profileHandle(new URL(await viewProfile.getAttribute('href'), page.url()).href) !== handle ||
          await conversation.locator('article, [role="article"], [role="row"], [aria-label="Message actions"]').count()) {
        throw new Error('Conversation has history or cannot be verified empty.');
      }
    }
    const echoed = conversation.getByText(outreachDraft, {exact:true});
    if (await echoed.count()) throw uncertain();
    await composer.fill(outreachDraft);
    const send = conversation.getByRole('button', {name:'Send', exact:true});
    await send.waitFor();
    await verifyRecipient();
    const record = {prospectId, attemptedAt:new Date().toISOString()};
    try { await writeExclusive(file, {...record, status:'uncertain'}); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return await deliveryState(file);
    }
    reserved = true;
    await verifyRecipient();
    await send.click();
    // A cleared composer alone is insufficient. Require the message inside the conversation.
    await page.waitForFunction(el => !(el.value ?? el.textContent).trim(), await composer.elementHandle(), {timeout:12000});
    await echoed.first().waitFor();
    if ((await composer.evaluate(el => el.value ?? el.textContent)).trim() || page.url() !== destination) throw uncertain();
    const temporary = file + '.' + randomUUID();
    await writeExclusive(temporary, {...record, status:'submitted'});
    await rename(temporary, file);
    return 'submitted';
  } catch (error) {
    if (reserved || error.message === uncertain().message) throw uncertain();
    throw new Error('DM was not submitted. Check the signed-in Instagram account, the Message control, the recipient in the thread header, and any existing draft or Instagram restriction.');
  } finally { await browser.close(); }
}
