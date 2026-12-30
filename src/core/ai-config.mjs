import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';
import { record } from './diagnostics.mjs';

export class AiConfigError extends Error {}
export const AI_DEFAULTS = Object.freeze({ baseUrl:'https://api.deepseek.com', model:'deepseek-flash', timeoutSeconds:30 });
const pathFor = env => join(dataDir(env), 'ai-config.json');
const fail = message => { throw new AiConfigError(message); };
const local = url => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

function normalizeUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 1024 || /[\s\\?#]/.test(raw.trim())) fail('请填写有效的 API 地址，不要包含参数或片段');
  let url;
  try { url = new URL(raw.trim()); } catch { fail('请填写完整的 API 地址，包含 https:// 或本机 http://'); }
  if (url.username || url.password || !/^https?:\/\//i.test(raw.trim()) ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && local(url)))) {
    fail('远程 API 请使用 HTTPS，本机服务可使用 HTTP。请勿在地址中填写账号或密钥');
  }
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/+$/, '');
}

function validate(input) {
  const baseUrl = normalizeUrl(input.baseUrl);
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!model || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) fail('请填写服务商提供的模型名称');
  const timeoutSeconds = input.timeoutSeconds ?? AI_DEFAULTS.timeoutSeconds;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 180) fail('请求超时应为 5～180 秒的整数');
  if (typeof input.apiKey !== 'string' || !/^[\x21-\x7e]{0,4096}$/.test(input.apiKey.trim())) fail('API 密钥格式无效，请检查空格和换行');
  return { baseUrl, model, timeoutSeconds, apiKey:input.apiKey.trim() };
}

function fromEnv(env) {
  const baseUrl = normalizeUrl(env.BOSS_JOB_AI_BASE_URL || AI_DEFAULTS.baseUrl);
  // Never forward an existing DeepSeek credential to a newly configured proxy.
  const official = baseUrl === AI_DEFAULTS.baseUrl;
  return validate({ baseUrl, model:env.BOSS_JOB_AI_MODEL || (official && env.BOSS_JOB_DEEPSEEK_MODEL) || AI_DEFAULTS.model,
    apiKey:env.BOSS_JOB_AI_API_KEY || (official && env.DEEPSEEK_API_KEY) || '' });
}

function readConfig(env) {
  let file;
  try { file = JSON.parse(readFileSync(pathFor(env), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') fail('无法读取本机 ai-config.json，请检查文件或恢复默认配置');
    const config = fromEnv(env);
    return { ...config, source:'environment', keySource:config.apiKey ? 'environment' : 'none', revision:'' };
  }
  if (!file || typeof file.revision !== 'string' || !['environment','file','none'].includes(file.keySource)) {
    fail('本机 ai-config.json 无效，请检查文件或恢复默认配置');
  }
  const config = validate(file);
  if (file.keySource === 'environment') {
    const current = fromEnv(env);
    config.apiKey = current.baseUrl === config.baseUrl ? current.apiKey : '';
  } else if (file.keySource === 'none') config.apiKey = '';
  return { ...config, source:'file', keySource:file.keySource, revision:file.revision };
}

function describe(config) {
  const { baseUrl, model, timeoutSeconds, source, keySource, revision } = config;
  const hasKey = !!config.apiKey;
  const available = hasKey || local(baseUrl);
  const version = createHash('sha256').update(JSON.stringify({baseUrl,model,timeoutSeconds,source,keySource,revision,hasKey})).digest('hex');
  return { baseUrl, model, timeoutSeconds, source, keySource, hasKey, available, version,
    label:model + ' · ' + new URL(baseUrl).host };
}

export function aiStatus(env = process.env) {
  try { return describe(readConfig(env)); }
  catch {
    // Keep non-AI workflows and the recovery button usable with a damaged file.
    return { ...AI_DEFAULTS, source:'invalid', available:false, hasKey:false, version:'invalid', label:'',
      error:'AI 配置无法读取。请检查 ai-config.json 和环境变量，或恢复默认配置。' };
  }
}

function currentConfig(input, env) {
  const current = readConfig(env);
  if (input.version !== describe(current).version) fail('AI 配置已在其他窗口更新，请重新载入');
  const config = validate({ ...input, apiKey:input.apiKey ?? '' });
  if (input.clearKey === true && config.apiKey) fail('请勿同时清除和填写密钥');
  let keySource = config.apiKey ? 'file' : 'none';
  if (!config.apiKey && !input.clearKey && config.baseUrl === current.baseUrl) {
    config.apiKey = current.apiKey;
    keySource = current.keySource;
  }
  if (!config.apiKey && !local(config.baseUrl)) fail('请填写此 API 地址对应的密钥，切换地址后需重新填写');
  return { ...config, keySource };
}

export function saveAiConfig(input, env = process.env) {
  const config = currentConfig(input, env);
  // A reference to an environment credential must never become a plaintext copy.
  if (config.keySource !== 'file') config.apiKey = '';
  const path = pathFor(env), tmp = path + '.' + randomUUID() + '.tmp';
  mkdirSync(dataDir(env), { recursive:true, mode:0o700 });
  try {
    writeFileSync(tmp, JSON.stringify({ ...config, revision:randomUUID() }, null, 2) + '\n', { flag:'wx', mode:0o600 });
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force:true }); }
  return aiStatus(env);
}

export function resetAiConfig(input, env = process.env) {
  if (input.confirm !== true || input.version !== aiStatus(env).version) fail('请重新核对并确认清除本机 AI 配置');
  rmSync(pathFor(env), { force:true });
  return aiStatus(env);
}

function httpError(code) {
  const reason = { 400:'请检查模型名称和接口兼容性', 401:'密钥无效或已过期', 402:'请检查账户余额',
    403:'密钥无权使用此模型', 404:'请检查 API 地址、版本路径和模型名称', 429:'请求过于频繁或额度不足' };
  return 'AI 请求失败（HTTP ' + code + '），' + (reason[code] || '请检查模型服务状态');
}

async function completion(config, fetchImpl, step, messages, maxTokens) {
  const { baseUrl, model, apiKey, timeoutSeconds } = config;
  if (!apiKey && !local(baseUrl)) fail('未配置 AI 服务，请先在「AI 配置」中设置模型和密钥');
  const headers = { 'Content-Type':'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const body = { model, messages, max_tokens:maxTokens };
  if (new URL(baseUrl).origin === AI_DEFAULTS.baseUrl) body.thinking = { type:'disabled' };
  const started = Date.now();
  const signal = AbortSignal.timeout(timeoutSeconds * 1000);
  record('ai.request','start',{step});
  let response, choice;
  try {
    response = await fetchImpl(baseUrl + '/chat/completions', {
      method:'POST', redirect:'error', signal, headers, body:JSON.stringify(body),
    });
    if (response.ok) choice = (await response.json())?.choices?.[0];
    else await response.body?.cancel();
  } catch {
    // Untrusted server error pages, request headers and raw response bodies stay out of diagnostics.
    if (signal.aborted) fail('AI 请求超时，请检查服务或延长超时时间');
    fail(response ? 'AI 服务没有返回有效的 JSON，请检查接口地址' : '无法连接 AI 服务，请检查地址、网络和证书，接口不能重定向');
  }
  record('ai.response',response.ok ? 'ok' : 'warn',{step,statusCode:response.status,elapsedMs:Date.now()-started});
  if (!response.ok) fail(response.status ? httpError(response.status) : 'AI 服务不可用 (model unavailable)');
  if (choice?.finish_reason && choice.finish_reason !== 'stop') return '';
  const text = choice?.message?.content;
  if (typeof text !== 'string' || !text.trim()) fail('AI 服务未返回文本，请确认支持 Chat Completions');
  if (apiKey && apiKey.length >= 8 && text.includes(apiKey)) fail('AI 返回内容包含密钥，已拒绝使用');
  return text.trim();
}

export async function requestCompletion(env, fetchImpl, prompt, fields, maxTokens = 240) {
  const step = fields.keywords ? (fields.jobTypes ? 'expand' : 'keywords') :
    fields.directions ? 'judge' : fields.resume ? 'greeting' : fields.jd ? 'jobType' : 'followup';
  return completion(readConfig(env), fetchImpl, step, [
    { role:'system', content:prompt }, { role:'user', content:JSON.stringify(fields) },
  ], maxTokens);
}

export async function testAiConfig(input, env = process.env, fetchImpl = fetch) {
  const config = currentConfig(input, env);
  const started = Date.now();
  const reply = await completion(config, fetchImpl, 'test', [{ role:'user', content:'请只回复 OK' }], 64);
  if (!reply) fail('AI 测试未获得完整回复，请检查模型和推理设置');
  return { ok:true, elapsedMs:Date.now()-started };
}
