// Offline, disposable data. Optional arguments are paths to other Node runtimes.
// No browser, network request, Git operation or actual message is involved.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const home=mkdtempSync(join(tmpdir(),'boss-compat-旧记录-'));
const runtimes=[...new Set([process.execPath,...process.argv.slice(2).map(p=>resolve(p))])];

function run(exe,flags,source) {
  const result=spawnSync(exe,[...flags,'--input-type=module'],{
    cwd,windowsHide:true,encoding:'utf8',input:source,timeout:30000,
    env:{...process.env,BOSS_JOB_HOME:home,NODE_OPTIONS:'',NODE_NO_WARNINGS:'1'},
  });
  if (result.error) throw result.error;
  assert.equal(result.status,0,exe+'\n'+result.stderr);
  return result.stdout.trim();
}

const common=String.raw`
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {reserveContact,reserveGreetingPart,trackedJob,markJobStatus} from './src/core/tracker.mjs';
import {listWorkbench,saveWorkbench,insertImportedJobs} from './src/core/workbench.mjs';
import {storageStatus} from './src/core/database.mjs';
const env=process.env;
const job={id:'compat_pending',title:'测试职位',company:'本地样例'};
const prefs=join(env.BOSS_JOB_HOME,'preferences.json');
const imported={jobId:'compat_import',title:'后端',city:'杭州',company:'本地样例',appliedOn:'2026-12-01'};
const settings='{"directions":["Java"],"legacy":"保留"}';
const channel='内推';
const check=(expected)=>{
  const rows=listWorkbench(env,[]);
  assert.equal(rows.length,2);
  const row=rows.find(r=>r.manual);
  assert.equal(row.channel,channel);
  assert.equal(row.note,'原始备注');
  assert.equal(row.stage,expected);
  assert.deepEqual(row.events.map(e=>e.stage),expected==='offer'?['r1','r2','offer']:['r1','r2']);
  assert.equal(rows.find(r=>r.imported).jobId,imported.jobId);
  assert.equal(readFileSync(prefs,'utf8'),settings);
  assert.equal(trackedJob(env,job.id).status,'pending');
  assert.throws(()=>reserveContact(job,env),/重复/);
  assert.throws(()=>reserveGreetingPart(job,'本地测试内容',env),/重复/);
  return row;
};
`;

function originals(dir=home) {
  const result=[];
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,entry.name);
    if (entry.isDirectory()) result.push(...originals(path));
    else result.push([path,readFileSync(path)]);
  }
  return result;
}

try {
  const versions=runtimes.map(exe=>{
    const info=JSON.parse(run(exe,[],`
      import {browserRuntimeArgs} from './src/core/node-runtime.mjs';
      console.log(JSON.stringify({version:process.version,sqlite:!!process.getBuiltinModule?.('node:sqlite')?.DatabaseSync,
        browser:typeof WebSocket==='function' || browserRuntimeArgs().length>0}));
    `));
    assert.ok(info.browser,info.version+' 缺少浏览器连接能力');
    return {exe,...info};
  });
  const legacy=versions.find(v=>!v.sqlite) || versions[0];
  const flags=legacy.sqlite ? ['--no-experimental-sqlite'] : [];
  const old=script=>run(legacy.exe,flags,common+script);
  old(`
    writeFileSync(prefs,settings);
    reserveContact(job,env,Date.now(),2);
    reserveGreetingPart(job,'本地测试内容',env);
    const manual={key:'manual-7705c1fd-5345-4bfb-b129-73b272ed15f3',revision:'',channel,title:'测试开发',
      company:'示例企业',appliedOn:'2026-12-01',stage:'r1',note:'原始备注'};
    const saved=saveWorkbench(env,manual,()=>[]);
    saveWorkbench(env,{...manual,...saved,stage:'r2'},()=>[]);
    insertImportedJobs(env,[imported],()=>[]);
    check('r2');
    assert.equal(storageStatus(env).mode,'json');
  `);
  console.log(legacy.version+' 旧 JSON、历史面试、导入岗位及防重记录通过');
  const backup=originals();
  let migrated=false;
  for (const {exe,version} of versions.filter(v=>v.sqlite)) {
    run(exe,[],common+`
      const row=check('${migrated?'offer':'r2'}');
      assert.equal(storageStatus(env).mode,'sqlite');
      if (row.stage==='r2') saveWorkbench(env,{...row,stage:'offer'},()=>[]);
      insertImportedJobs(env,[imported],()=>[]);
      check('offer');
    `);
    migrated=true;
    old(`
      assert.equal(storageStatus(env).mode,'error');
      assert.throws(()=>markJobStatus([job.id],'applied',{env}),/SQLite/);
    `);
    run(exe,[],common+"check('offer');");
    for (const [file,bytes] of backup) assert.deepEqual(readFileSync(file),bytes,file);
    console.log(version+' SQLite 迁移或重开、重复导入、阻止旧运行时回写、原文件比对通过');
  }
  if (!migrated) console.log('未提供支持 SQLite 的运行时，跳过迁移测试。可追加 Node 24 可执行文件路径。');
} finally {
  rmSync(home,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
