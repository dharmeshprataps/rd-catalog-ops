import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMediaSelection,mediaSelectionIssue,selectableMedia} from '../web/media-selection.mjs';

const asset=(kind='photo',validationStatus='ready')=>({id:randomUUID(),kind,validationStatus});
test('selection retains tap order across independently filtered views and reselecting appends to the end',()=>{
 const one=asset(),two=asset('video','pending'),three=asset(),all=[one,two,three],selection=createMediaSelection();
 assert.equal(selection.toggle(three,all),'');
 assert.equal(selection.toggle(two,all),'');
 assert.equal(selection.toggle(one,all),'');
 assert.deepEqual(selection.resolve([...all].reverse()).media.map(item=>item.id),[three.id,two.id,one.id]);
 assert.equal(selection.toggle(two,all),'');
 assert.equal(selection.toggle(two,all),'');
 assert.deepEqual(selection.ids,[three.id,one.id,two.id]);
 const copy=selection.ids;copy.length=0;
 assert.equal(selection.ids.length,3);
 selection.clear();assert.deepEqual(selection.ids,[]);
});
test('eligibility mirrors saved gallery statuses and enforces 24-photo, 12-video and 36-total limits',()=>{
 for(const kind of ['photo','video'])for(const status of ['ready','pending'])assert.equal(selectableMedia(asset(kind,status)),true);
 for(const value of [undefined,asset('photo','rejected'),asset('video','uploading'),asset('document'),{...asset(),id:'not-an-id'}])assert.equal(selectableMedia(value),false);
 const photos=Array.from({length:25},()=>asset()),videos=Array.from({length:13},()=>asset('video')),all=[...photos,...videos],selection=createMediaSelection();
 for(const photo of photos.slice(0,24))assert.equal(selection.toggle(photo,all),'');
 assert.match(selection.toggle(photos[24],all),/24 photos and 12 videos/);
 for(const video of videos.slice(0,12))assert.equal(selection.toggle(video,all),'');
 assert.equal(selection.ids.length,36);
 assert.match(selection.toggle(videos[12],all),/24 photos and 12 videos/);
 assert.equal(selection.ids.length,36);
 assert.match(mediaSelectionIssue([photos[0],photos[0]]),/only once/);
});
test('fresh resolution rejects missing or withdrawn selections and pruning retains only safe IDs in the original order',()=>{
 const one=asset(),two=asset('video','pending'),three=asset(),selection=createMediaSelection(),all=[one,two,three];
 for(const value of [three,one,two])selection.toggle(value,all);
 const refreshed=[{...two,validationStatus:'ready'},{...one,validationStatus:'rejected'}],result=selection.resolve(refreshed);
 assert.deepEqual(result.missing,[three.id,one.id]);
 assert.deepEqual(result.media.map(value=>value.id),[two.id]);
 assert.match(result.issue,/no longer available/);
 assert.equal(selection.reconcile(refreshed),2);
 assert.deepEqual(selection.ids,[two.id]);
 assert.equal(selection.resolve(refreshed).issue,'');
});
