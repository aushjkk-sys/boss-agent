import { withDatabase } from '../core/database.mjs';
import { bossKey, listWorkbench, WorkbenchError } from '../core/workbench.mjs';
import { isClosed, isDeliveryOnly, isInterview, isOffer } from '../core/workbench-model.mjs';
import { filterRows, insights, reachedInterview, reachedOffer, scopes, scoped, searchable, workbenchCsv } from './workbench-list.js';

const pageSize = 15;
const batchSize = 300;
const scopeWhere = {all:'1',next:'scheduled',interviews:'interview',offers:'offered',failed:"stage='failed'",archived:'1'};
const orders = {updated:'',next:"(next=''),next,",applied:'applied DESC,',oldest:"coalesce(nullif(applied,''),'9999'),"};
const valid = (ok,message='工作台查询条件无效，请刷新重试')=>{if(!ok) throw new WorkbenchError(message);};
const unique = values=>[...new Set(values.filter(Boolean))];
const cleanCard = ({events,...card})=>card;
const origin = row=>row.manual ? 'manual' : row.imported ? 'imported' : 'boss';
const checkedRow = row=>{valid(row,'找不到这条记录，请刷新工作台');return {row};};

function input({action='page',filters={},page=1,selected=[],key}) {
  valid(['page','detail','export','analyze'].includes(action));
  valid(filters && typeof filters==='object' && !Array.isArray(filters));
  const f={};
  for (const name of ['query','channel','jobType','stage','sort','scope','origin','from','until']) {
    const value=filters[name] ?? '';
    valid(typeof value==='string' && value.length<=5000);
    f[name]=value;
  }
  f.scope ||= 'all';
  f.sort ||= 'updated';
  valid(Object.hasOwn(scopeWhere,f.scope) && Object.hasOwn(orders,f.sort));
  valid(Number.isSafeInteger(page) && page>0);
  valid(Array.isArray(selected) && selected.every(id=>typeof id==='string' && id.length<=80));
  valid(key===undefined || (typeof key==='string' && key.length<=80));
  valid(action!=='detail' || key);
  return {action,f,page,selected,key};
}

// Apply the very same tracker/saved-record merge and validation as the original
// list. Dirty markers are cleared atomically with the derived rows, never with
// a timer. Even a crash during the first rebuild leaves earlier batches usable.
function refreshIndex(env,db,history) {
  const dirty=db.prepare('SELECT source,id FROM workbench_dirty ORDER BY source,id LIMIT ?').all(batchSize);
  const keys=new Map();
  const known=db.prepare('SELECT job FROM workbench_index WHERE id=?');
  for(const {source,id} of dirty) {
    if (source==='jobs') keys.set(bossKey(id),id);
    else if (!keys.has(id)) keys.set(id,known.get(id)?.job);
  }
  const ids=unique([...keys.values()]);
  const invalid=new Map();
  const rows=listWorkbench(env,ids.length ? history(ids) : [],(message,key)=>invalid.set(key,message),[...keys.keys()]);
  const positions=new Map();
  for (const r of db.prepare("SELECT id,updated,rowid FROM jobs WHERE status <> 'seen' AND id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids))) {
    positions.set(bossKey(r.id),{rank:r.rowid,time:'1'+r.updated});
  }
  for (const r of db.prepare('SELECT id,rowid FROM workbench WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...keys.keys()]))) {
    if (!positions.has(r.id)) positions.set(r.id,{rank:r.rowid,time:'0'});
  }
  const remove=db.prepare('DELETE FROM workbench_index WHERE id=?');
  const error=db.prepare('INSERT INTO workbench_index(id,error,job) VALUES (?,?,?)');
  for(const [id,job] of keys) {
    remove.run(id);
    if (invalid.has(id)) error.run(id,invalid.get(id),job || null);
  }
  const put=db.prepare(`INSERT INTO workbench_index(id,updated,applied,next,stage,archived,origin,channel,kind,
    scheduled,interview,offered,closed,delivery,searched,card,job,reached_interview,reached_offer,source_order,source_time)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const row of rows) {
    const position=positions.get(row.key);
    put.run(row.key,row.updatedAt || '',row.appliedOn || '',row.nextAt || '',row.stage,+row.archived,
      origin(row),row.channel,row.jobType || '',Number(!!(row.nextAt || row.nextAction)),+isInterview(row.stage),
      +isOffer(row.stage),+isClosed(row.stage),+isDeliveryOnly(row.stage),searchable(row),JSON.stringify(cleanCard(row)),
      row.jobId || null,+reachedInterview(row),+reachedOffer(row),position?.rank ?? 0,position?.time ?? '');
  }
  const done=db.prepare('DELETE FROM workbench_dirty WHERE source=? AND id=?');
  for(const {source,id} of dirty) done.run(source,id);
}

function where(f) {
  const tests=['error IS NULL','archived=?',scopeWhere[f.scope]],args=[Number(f.scope==='archived')];
  for (const [field,value] of [['channel',f.channel],['kind',f.jobType],['origin',f.origin]]) {
    if (value) { tests.push(field+'=?'); args.push(value); }
  }
  if (f.stage==='active') tests.push('NOT closed AND NOT delivery');
  else if (f.stage==='done') tests.push('closed');
  else if (f.stage) { tests.push('stage=?'); args.push(f.stage); }
  if (f.from) { tests.push('applied>=?'); args.push(f.from); }
  if (f.until) { tests.push("applied<>'' AND applied<=?"); args.push(f.until); }
  const words=unique(f.query.trim().toLowerCase().split(/\s+/));
  if (words.length) {
    tests.push('NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(searched,value)=0)');
    args.push(JSON.stringify(words));
  }
  return {sql:' FROM workbench_index WHERE '+tests.join(' AND '),args,
    order:' ORDER BY '+orders[f.sort]+'updated DESC,source_time DESC,source_order,id'};
}

function query(env,db,history,{action,f,page,selected,key}) {
  if (action==='detail') {
    const match=db.prepare('SELECT job FROM workbench_index WHERE id=? AND error IS NULL').get(key);
    if (!match) return checkedRow(null);
    return checkedRow(listWorkbench(env,match.job ? history([match.job]) : [],undefined,[key]).find(r=>r.key===key));
  }
  const {sql,args,order}=where(f);
  if (action==='analyze') {
    const rows=db.prepare(`SELECT stage,channel,json_extract(card,'$.failedAt') AS failedAt,
      json_extract(card,'$.reason') AS reason,reached_interview AS reachedInterview,reached_offer AS reachedOffer`+sql+order).all(...args);
    return {info:insights(rows)};
  }
  if (action==='export') {
    const part=selected.length ? ' AND id IN (SELECT value FROM json_each(?))' : '';
    if (part) args.push(JSON.stringify(selected));
    return exported(db.prepare('SELECT card'+sql+part+order).all(...args).map(r=>JSON.parse(r.card)));
  }
  const {total}=db.prepare('SELECT count(*) AS total'+sql).get(...args);
  page=Math.min(page,Math.max(1,Math.ceil(total/pageSize)));
  const rows=db.prepare('SELECT card'+sql+order+' LIMIT ? OFFSET ?').all(...args,pageSize,(page-1)*pageSize)
    .map(r=>JSON.parse(r.card));
  const tracked=key ? [...selected,key] : selected;
  const matches=tracked.length ? db.prepare('SELECT id'+sql+' AND id IN (SELECT value FROM json_each(?))')
    .all(...args,JSON.stringify(tracked)).map(r=>r.id) : [];
  const overview=db.prepare(`SELECT count(*) FILTER (WHERE NOT archived) AS "all",
    count(*) FILTER (WHERE archived) AS archived, count(*) FILTER (WHERE NOT archived AND scheduled) AS next,
    count(*) FILTER (WHERE NOT archived AND interview) AS interviews,
    count(*) FILTER (WHERE NOT archived AND offered) AS offers,
    count(*) FILTER (WHERE NOT archived AND stage='failed') AS failed,
    count(*) FILTER (WHERE NOT archived AND origin='imported') AS imported
    FROM workbench_index WHERE error IS NULL`).get();
  const choices=db.prepare('SELECT DISTINCT channel,kind,stage,origin FROM workbench_index WHERE error IS NULL').all();
  const errors=db.prepare('SELECT count(*) AS n,min(error) AS first FROM workbench_index WHERE error IS NOT NULL').get();
  return pageResult({rows,page,total,overview,matches,key,choices,errors});
}

function pageResult({rows,page,total,overview,matches,key,choices,errors}) {
  return {rows,page,total,pageSize,overview,matches,includesKey:!!key && matches.includes(key),
    channels:unique(choices.map(r=>r.channel)), manualChannels:unique(choices.filter(r=>r.origin==='manual').map(r=>r.channel)),
    types:unique(choices.map(r=>r.kind)), stages:unique(choices.map(r=>r.stage)),
    ...(errors.n && {warning:errors.n+' 条记录未显示。'+errors.first})};
}
function exported(rows) {
  valid(rows.length,'没有符合条件的记录，请刷新后再导出');
  return {count:rows.length,csv:workbenchCsv(rows)};
}

// JSON-only installations get the same API without creating a new data store.
function legacy(env,history,{action,f,page,selected,key}) {
  const errors=[];
  const rows=listWorkbench(env,history(),message=>errors.push(message));
  if (action==='detail') return checkedRow(rows.find(r=>r.key===key));
  const matches=filterRows(rows,f);
  const ids=new Set(selected);
  if (action==='export') return exported(matches.filter(r=>!ids.size || ids.has(r.key)));
  if (action==='analyze') return {info:insights(matches)};
  const overview=Object.fromEntries(Object.keys(scopes).map(s=>[s,scoped(rows,s).length]));
  overview.imported=rows.filter(r=>!r.archived && r.imported).length;
  page=Math.min(page,Math.max(1,Math.ceil(matches.length/pageSize)));
  if (key) ids.add(key);
  return pageResult({rows:matches.slice((page-1)*pageSize,page*pageSize).map(cleanCard),page,total:matches.length,
    overview,key,matches:matches.filter(r=>ids.has(r.key)).map(r=>r.key),
    choices:rows.map(r=>({channel:r.channel,kind:r.jobType,stage:r.stage,origin:origin(r)})),
    errors:{n:errors.length,first:errors[0]}});
}

export async function workbenchQuery(env,history,request) {
  const params=input(request);
  for (;;) {
    const result=withDatabase(env,db=>{
      if (!db) return legacy(env,history,params);
      db.exec('BEGIN');
      try {
        if (!db.prepare('SELECT 1 FROM workbench_dirty LIMIT 1').get()) return query(env,db,history,params);
      } finally { db.exec('ROLLBACK'); }
      return null;
    });
    if (result) return result;
    withDatabase(env,db=>refreshIndex(env,db,history),{write:true});
    await new Promise(resolve=>setImmediate(resolve));
  }
}
