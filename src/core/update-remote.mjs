import { latestRelease, UpdateError } from './releases.mjs';

// This is the public Git v0 advertisement, including annotated tag objects
// and their peeled commits. A release list or package.json cannot supply both.
const endpoint = 'https://gitee.com/cccrobin/boss-agent.git/info/refs?service=git-upload-pack';
const media = 'application/x-git-upload-pack-advertisement';
const maxBytes = 2 * 1024 * 1024;
const invalid = () => new UpdateError('Gitee 返回的正式标签数据不完整或格式异常');

// Only the local receiver measures downloaded objects. Remote counting and
// compression can reach 100% before a single object has been received.
export function receiveProgress(report) {
  let tail='', last=-1;
  return chunk=>{
    const lines=(tail+chunk).split(/[\r\n]/);
    tail=lines.pop().slice(0,128);
    for (const line of lines) {
      const match=/^Receiving objects:\s*(\d{1,3})%/.exec(line);
      if (!match) continue;
      const percent=Number(match[1]);
      if (percent>last && percent<=100) report(last=percent);
    }
  };
}

function advertisement(bytes) {
  const header = '001e# service=git-upload-pack\n0000';
  if (bytes.toString('utf8',0,header.length)!==header) throw invalid();
  const refs = new Map();
  let pos = header.length;
  while (pos < bytes.length) {
    const size = bytes.toString('utf8',pos,pos+4);
    if (!/^[0-9a-fA-F]{4}$/.test(size)) throw invalid();
    const length = parseInt(size,16);
    if (!length && pos+4===bytes.length) {
      const latest = latestRelease([...refs].map(([name,id])=>id+'\t'+name).join('\n'));
      if (!latest) throw invalid();
      return latest;
    }
    if (length<5 || pos+length>bytes.length) throw invalid();
    // Packet lengths count bytes. Capabilities follow a NUL on the first ref.
    let line = bytes.toString('utf8',pos+4,pos+length);
    if (pos===header.length) line=line.split('\0',1)[0];
    const match = /^([0-9a-f]{40}|[0-9a-f]{64}) ([^\s\0]+)\n?$/.exec(line);
    if (!match || refs.has(match[2])) throw invalid();
    refs.set(match[2],match[1]);
    pos += length;
  }
  throw invalid(); // Never use a partial list, even if it contained a tag.
}

export async function publicRelease(request=fetch) {
  const res = await request(endpoint,{redirect:'error',credentials:'omit',cache:'no-store',
    headers:{accept:media},signal:AbortSignal.timeout(8000)});
  if (res.status!==200 || res.headers.get('content-type')?.split(';')[0].trim()!==media ||
      Number(res.headers.get('content-length'))>maxBytes || !res.body) {
    await res.body?.cancel();
    if (res.status!==200) throw new UpdateError('Gitee 返回 HTTP '+res.status);
    throw invalid();
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total>maxBytes) throw invalid();
    chunks.push(chunk);
  }
  return advertisement(Buffer.concat(chunks,total));
}

// Classify locally. Never send raw stderr, URLs, proxy settings or credentials
// to the page or the diagnostics file.
export function retryTransports(err, platform=process.platform) {
  const detail=[err?.code,err?.cause?.code,err?.stderr,err?.message].join(' ');
  // Never retry authorization failures, a blocked proxy, rate limits, or
  // explicit certificate pin/revocation failures with another trust store.
  if (err?.killed || /proxy|代理|authentication|permission denied|认证失败|too many requests|\b(?:401|403|407|429)\b|pinned|revoked|revocation|吊销/i.test(detail)) return [];
  if (/certificate|schannel|SSL CA|SSL backend|_CERT_|证书/i.test(detail)) {
    return platform==='win32' ? ['windows','bundled'] : ['bundled'];
  }
  if (/HTTP\/2|HTTP2|curl (?:16|18|55|56|92)\b|ECONNRESET|connection (?:reset|was reset)|early EOF|unexpected disconnect|SSL_ERROR_SYSCALL/i.test(detail)) return ['http1'];
  return [];
}

export function remoteReason(err) {
  if (err instanceof UpdateError) return err.message;
  const detail = [err?.name,err?.code,err?.cause?.code,err?.stderr,err?.message].join(' ');
  if (/proxy|HTTP 407|代理/i.test(detail)) return '代理连接失败，请检查代理设置';
  if (err?.killed || /timeout|timed out|ETIMEDOUT|超时/i.test(detail)) return '连接超时，请稍后重试';
  if (/resolve host|ENOTFOUND|EAI_AGAIN|域名解析/i.test(detail)) return '无法解析 Gitee 域名，请检查网络或 DNS';
  if (/certificate|ssl|schannel|TLS|_CERT_|证书/i.test(detail)) return '安全连接验证失败，请检查系统时间和证书';
  if (/authentication|permission denied|terminal prompts disabled|could not read username|(?:HTTP|error:)\s*(401|403)\b|认证失败/i.test(detail))
    return '访问被拒绝，请核对仓库访问权限';
  if (/error:\s*429\b|too many requests/i.test(detail)) return '请求过于频繁，请稍后重试';
  return '暂时无法连接 Gitee，请检查网络后重试';
}
