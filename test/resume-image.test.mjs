import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageAttempted, reserveImage, resumeImage, saveResumeImage, requireImage, removeResumeImage, stageResumeFile } from '../src/core/resume-image.mjs';
import { startWeb } from '../src/web/server.mjs';
import { withDatabase } from '../src/core/database.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function home(t) {
  const env = {BOSS_JOB_HOME:mkdtempSync(join(tmpdir(),'boss-pic-'))};
  t.after(()=>rmSync(env.BOSS_JOB_HOME,{recursive:true,force:true}));
  return env;
}
test('图片简历只存本机固定文件，按内容核对版本，拒绝伪造格式、截断和过大文件', t => {
  const env = home(t);
  for (const base64 of ['',null,'abc',Buffer.from('<svg/>').toString('base64'),png.slice(0,-4),'A'.repeat(7*1024*1024)]) {
    assert.throws(()=>saveResumeImage(env,{base64}),/PNG/);
  }
  const info = saveResumeImage(env,{base64:png});
  assert.deepEqual([info.width,info.height,info.type],[1,1,'image/png']);
  assert.deepEqual(Object.keys(info).sort(),['height','id','size','type','width']);
  assert.deepEqual(resumeImage(env),info);
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME),['resume-image.bin']);
  assert.equal(requireImage(env,info.id,true).base64,png);
  assert.throws(()=>saveResumeImage(env,{base64:png}),/变化/);
  assert.throws(()=>requireImage(env,'../resume.md'),/无效/);
  assert.throws(()=>removeResumeImage(env,'a'.repeat(64)),/更换/);
  removeResumeImage(env,info.id);
  assert.equal(resumeImage(env),null);
  assert.throws(()=>requireImage(env,info.id),/删除/);
});

test('浏览器只拿到核准图片的固定扩展名文件，本机版本变化不会替换选中的内容，结束时清理', t=>{
  const env=home(t), {id}=saveResumeImage(env,{base64:png});
  assert.throws(()=>stageResumeFile(env,'a'.repeat(64)),/更换/);
  const staged=stageResumeFile(env,id);
  try {
    assert.equal(staged.file.endsWith('resume.png'),true);
    removeResumeImage(env,id);
    assert.equal(readFileSync(staged.file).toString('base64'),png);
    assert.throws(()=>requireImage(env,id),/删除/);
  } finally {staged.close();}
  assert.deepEqual(readdirSync(env.BOSS_JOB_HOME),[]);
});

test('同一招聘者跨入口按图片内容去重，未确认和已确认记录均禁止再次发送', t => {
  const env = home(t), {id} = saveResumeImage(env,{base64:png});
  const item = {bossId:'private-boss', jobId:'private-job'};
  assert.equal(imageAttempted(env,item,id),false);
  const confirm = reserveImage(env,item,id);
  assert.equal(imageAttempted(env,{...item,jobId:'b'},id),true);
  assert.throws(()=>reserveImage(env,item,id),/不会重复/);
  confirm();
  assert.throws(()=>reserveImage(env,item,id),/不会重复/);
  assert.equal(imageAttempted(env,{bossId:'other'},id),false);
  const dir = join(env.BOSS_JOB_HOME,'image-attempts');
  const content = withDatabase(env,db=>db ? db.prepare('SELECT body FROM image_attempts').get().body :
    readFileSync(join(dir,readdirSync(dir)[0]),'utf8'));
  assert.doesNotMatch(content,/private-|base64|iVBOR/);
  assert.equal(JSON.parse(content).state,'confirmed');
});

test('本地图片接口只允许同源请求，预览须明确请求原图且无静态访问地址',async t => {
  const env = home(t), server = await startWeb({env,port:0,handlers:{}});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port;
  const post = (route,data,origin=base)=>fetch(base+'/api/resume/image'+route,{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json','X-Boss-Local':'1'},body:JSON.stringify(data)});
  assert.equal((await post('/save',{base64:png},'https://example.com')).status,403);
  assert.equal((await post('/save',{path:'foo'})).status,400);
  const info = (await (await post('/save',{base64:png})).json()).image;
  assert.ok(info.id);
  assert.deepEqual((await (await post('',{})).json()).image,info);
  assert.equal((await (await post('',{includeData:true})).json()).image.base64,png);
  assert.equal((await fetch(base+'/resume-image.bin')).status,404);
  assert.equal((await post('/remove',{id:info.id})).status,200);
});
