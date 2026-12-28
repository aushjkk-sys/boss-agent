import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFollowups, followupHistory } from '../src/core/followups.mjs';
import { recoverRounds } from '../src/core/followup-rounds.mjs';
import { recruiterKey } from '../src/core/tracker.mjs';

const time = Date.parse('2026-12-26T12:00:00Z');
const legacy = count => ({time,pending:false,hashes:Array(count).fill('a'.repeat(64))});
const receipt = (runId,step,total,extra={}) => ({schema:1,source:'worker',operation:'followups/next',stage:'followup.confirmed',
  status:'ok',bossId:'boss1',index:1,runId,step,total,confirmed:step,hasImage:false,mid:runId+step,previousMid:runId+(step-1),
  at:new Date(time+1000).toISOString(),...extra});

test('迁移按任务完整回执计轮，组合加图不按条累计，末轮部分成功单独保存',()=>{
  const parts = [receipt('a',1,3),receipt('a',2,3),receipt('a',3,3,{hasImage:true})];
  assert.equal(recoverRounds({...legacy(2),picture:true},parts).rounds,1);
  const row = recoverRounds(legacy(3),[...parts,receipt('b',1,1)]);
  assert.equal(row.rounds,2);
  assert.equal(row.picture,true);
  assert.deepEqual(recoverRounds(legacy(3),[...parts,receipt('b',1,2)]).attempt,{runId:'b',confirmed:1,total:2});
  assert.equal(recoverRounds({...legacy(0),picture:true},[receipt('a',1,1,{hasImage:true})]).rounds,1);
});

test('旧记录缺页、回执冲突、疑似重复、时间不符或仍在待核实时不猜轮次',()=>{
  const a = receipt('a',1,2), b = receipt('a',2,2);
  for (const rows of [[],[a],[b],[b,a],[a,a],[a,{...b,index:4}],[a,{...b,previousMid:'wrong'}],
    [a,{...b,total:3}],[a,{...b,mid:a.mid}],[a,{...b,hasImage:true}],[a,{...b,confirmed:1}],
    [a,{...b,at:new Date(time+120001).toISOString()}],[a,receipt('b',1,1)]]) {
    assert.equal(recoverRounds(legacy(2),rows),null);
  }
  assert.equal(recoverRounds({...legacy(2),pending:true},[a,b]),null);
});

test('首次同步只升级有证据的 HR，跨文件核对，原日志过期和服务重启后轮次仍可用',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'boss-rounds-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const logs = join(dir,'logs'), history = join(dir,'chats','followups');
  mkdirSync(logs); mkdirSync(history,{recursive:true});
  const items = [1,2,3,4,5].map(n=>({bossId:'boss'+n,jobId:'j'+n,mid:'m'+n,time,lastMsg:'您好',direction:'outgoing',reason:''}));
  const file = i => join(history,recruiterKey(items[i])+'.json');
  for (const [i,log] of [legacy(2),legacy(1),{...legacy(1),pending:true},legacy(1)].entries()) writeFileSync(file(i),JSON.stringify(log));
  const save = (day,rows)=>writeFileSync(join(logs,'boss-2026-12-'+day+'.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
  save(25,[receipt('a',1,2),receipt('b',1,1,{status:'pending',bossId:'boss2'})]);
  save(26,[receipt('a',2,2),receipt('c',1,1,{bossId:'boss3'}),receipt('d',1,2,{bossId:'boss4'})]);
  const options = {env:{BOSS_JOB_HOME:dir},inbox:async()=>({identity:'test',items}),now:()=>time+90000000};
  for (let i=0;i<2;i++) {
    const service = createFollowups(options);
    const {items:rows} = await service.sync();
    assert.deepEqual(rows.map(r=>r.nextRound),[2,null,null,null,1]);
    assert.deepEqual(rows.map(r=>r.roundState),['ready','unknown','pending','partial','ready']);
    assert.equal(followupHistory(options.env,items[0]).rounds,1);
    if (process.getBuiltinModule?.('node:sqlite')) assert.deepEqual(JSON.parse(readFileSync(file(0))),legacy(2));
    assert.deepEqual(JSON.parse(readFileSync(file(1))),legacy(1));
    const p = await service.preview({keys:rows.map(e=>e.key),settings:service.config().settings});
    assert.equal(p.count,2);
    assert.ok(p.entries.slice(1,4).every(r=>r.reason));
    if (!i) rmSync(logs,{recursive:true});
  }
});
