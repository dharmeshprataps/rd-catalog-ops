import assert from 'node:assert/strict';
import test from 'node:test';
import {createUploadBatch} from '../web/upload-batch.mjs';

function fixture(options = {}) {
    const root = {innerHTML: '', querySelector: () => null, replaceChildren() { this.innerHTML = ''; }};
    const saved = [], transitions = [], attempts = [];
    const batch = createUploadBatch({
        root,
        isCurrent: () => true,
        canUpload: async () => true,
        upload: async file => { attempts.push(file.name); return {id: file.name, kind: 'photo', validationStatus: 'ready'}; },
        onSaved: (asset, index) => saved.push([asset.id, index]),
        onBusy: value => transitions.push(value),
        ...options
    });
    return {batch, root, saved, transitions, attempts};
}
const file = name => ({name});
const invalid = () => Object.assign(new Error('Use a JPEG, PNG, WebP or MP4 file.'), {status: 415});

test('retry sends only recoverable files and preserves the original selection indexes', async () => {
    const attempts = [];
    const {batch, saved, root} = fixture({upload: async f => {
        attempts.push(f.name);
        if (f.name === 'broken' && attempts.filter(n => n === 'broken').length === 1) throw new TypeError();
        if (f.name === '<invalid>') throw invalid();
        return {id: f.name, kind: 'video', validationStatus: 'pending'};
    }});
    await batch.add(['broken','ready','<invalid>'].map(file));
    assert.deepEqual(saved, [['ready',1]]);
    assert.match(root.innerHTML, /video processing/);
    assert.match(root.innerHTML, /&lt;invalid&gt;/);
    assert.match(root.innerHTML, /Retry 1 file/);
    await batch.add([file('later')]);
    await batch.retry();
    await batch.retry();
    assert.deepEqual(saved, [['ready',1],['later',3],['broken',0]]);
    assert.deepEqual(attempts, ['broken','ready','<invalid>','later','broken']);
    assert.match(root.innerHTML, /3 of 4 files saved/);
    assert.doesNotMatch(root.innerHTML, /data-retry-uploads/);
});

test('temporary membership check failure pauses all unsent files for explicit retry', async () => {
    let allowed = false;
    const {batch, attempts, root, transitions} = fixture({canUpload: () => allowed});
    await batch.add([file('one'),file('two')]);
    assert.deepEqual(attempts, []);
    assert.match(root.innerHTML, /Retry 2 files/);
    allowed = true;
    await batch.retry();
    assert.deepEqual(attempts, ['one','two']);
    assert.deepEqual(transitions, [true,false,true,false]);
});

test('disposing a view during an upload suppresses its callbacks and the remaining requests', async () => {
    let finish, signal;
    const started = new Promise(resolve => { signal = resolve; });
    const attempts = [];
    const {batch, saved, root} = fixture({upload: async f => {
        attempts.push(f.name); signal(); return new Promise(resolve => { finish = resolve; });
    }});
    const sending = batch.add([file('first'), file('second')]);
    await started;
    await batch.retry(); await batch.add([file('duplicate')]);
    batch.dispose();
    finish({id: 'first', kind: 'photo'});
    await sending;
    assert.deepEqual(attempts,['first']); assert.deepEqual(saved,[]); assert.equal(root.innerHTML,'');
});

test('a permission denial from the upload endpoint stops the remaining batch', async () => {
    let calls = 0;
    const {batch, root} = fixture({upload: async () => {
        calls++;
        throw Object.assign(new Error('Membership changed'), {status:403});
    }});
    await batch.add([file('one'),file('two')]);
    assert.equal(calls,1);
    assert.match(root.innerHTML,/Retry 2 files/);
});
