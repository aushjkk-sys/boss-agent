import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { dataDir } from './paths.mjs';
import { withDatabase } from './database.mjs';
import { recruiterKey } from './tracker.mjs';

export const IMAGE_LIMIT = 5 * 1024 * 1024;
export class ResumeImageError extends Error {}
const pathFor = env => join(dataDir(env),'resume-image.bin');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new ResumeImageError(message); };
const invalid = () => fail('请使用完整的 PNG 或 JPEG 图片简历，最大 5 MB、最多 2400 万像素');

function metadata(bytes) {
  if (!bytes.length || bytes.length > IMAGE_LIMIT) invalid();
  let type, width, height;
  if (bytes.length >= 45 && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii',12,16) === 'IHDR') {
    type = 'image/png';
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
    let end = false;
    const chunks = [];
    for (let pos = 8; pos + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(pos), tag = bytes.toString('ascii',pos+4,pos+8);
      if (pos + length + 12 > bytes.length || tag === 'acTL') invalid();
      if (tag === 'IDAT') chunks.push(bytes.subarray(pos+8,pos+8+length));
      pos += length + 12;
      if (tag === 'IEND') { end = !length && pos === bytes.length; break; }
    }
    if (!end || !chunks.length || !width || !height || width * height > 24000000) invalid();
    try {
      // Dashboard uploads are re-encoded as single-frame canvas images.
      const channels = ({0:1,2:3,3:1,4:2,6:4})[bytes[25]];
      if (!channels || bytes[24] !== 8 || bytes[28] !== 0) invalid();
      const expected = (width * channels + 1) * height;
      if (inflateSync(Buffer.concat(chunks),{maxOutputLength:expected}).length !== expected) invalid();
    } catch { invalid(); }
  } else if (bytes.length > 16 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length-2) === 0xffd9) {
    type = 'image/jpeg';
    let scan = false;
    for (let pos = 2; pos + 4 <= bytes.length;) {
      if (bytes[pos++] !== 0xff) invalid();
      const marker = bytes[pos++], length = bytes.readUInt16BE(pos);
      if (length < 2 || pos + length > bytes.length - 2) invalid();
      if (marker === 0xda) { scan = pos + length < bytes.length - 2; break; }
      if ([0xc0,0xc1,0xc2].includes(marker) && length >= 8) {
        height = bytes.readUInt16BE(pos+3);
        width = bytes.readUInt16BE(pos+5);
      }
      pos += length;
    }
    if (!scan) invalid();
  }
  if (!width || !height || width * height > 24000000 || width > 16000 || height > 16000) invalid();
  return { id:digest(bytes), type, width, height, size:bytes.length };
}

export function imageId(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('图片简历选择无效，请重新预览');
  return value;
}

function readBytes(env) {
  try { return readFileSync(pathFor(env)); }
  catch (err) {
    if (err.code === 'ENOENT') return null;
    fail('无法读取本机图片简历');
  }
}

export function resumeImage(env, includeData = false) {
  const bytes = readBytes(env);
  return bytes ? { ...metadata(bytes), ...(includeData ? {base64:bytes.toString('base64')} : {}) } : null;
}

function approvedBytes(env, id) {
  if (!imageId(id)) return null;
  const bytes = readBytes(env);
  if (!bytes || digest(bytes) !== id) fail('图片简历已更换或删除，请重新预览');
  return bytes;
}

export function requireImage(env, id, includeData = false) {
  const bytes = approvedBytes(env,id);
  if (!bytes) return null;
  return includeData ? { ...metadata(bytes), base64:bytes.toString('base64') } : { id };
}

export function deliveryImage(env, id) {
  const bytes = approvedBytes(env,id);
  return bytes && metadata(bytes);
}

function replaceFile(file, bytes) {
  mkdirSync(dirname(file),{recursive:true});
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
    renameSync(temp,file);
  } finally { rmSync(temp,{force:true}); }
}

export function saveResumeImage(env, { base64, previous }) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(IMAGE_LIMIT / 3) * 4) invalid();
  const bytes = Buffer.from(base64,'base64');
  if (bytes.toString('base64') !== base64) invalid();
  const info = metadata(bytes);
  const before = readBytes(env);
  if (imageId(previous) !== (before ? digest(before) : '')) fail('图片简历已变化，请刷新后再保存');
  replaceFile(pathFor(env),bytes);
  return info;
}

export function removeResumeImage(env, id) {
  if (!requireImage(env,id)) fail('请选择要删除的图片简历');
  rmSync(pathFor(env));
}

// Chrome derives the File MIME type from its extension. Pin the exact approved
// version under a neutral name for the duration of this upload. The dashboard
// replaces resume-image.bin atomically, so a replacement cannot swap the file.
export function stageResumeFile(env, id) {
  const bytes = approvedBytes(env,id);
  if (!bytes) fail('请选择图片简历');
  const info = metadata(bytes);
  const dir = mkdtempSync(join(resolve(dataDir(env)), 'image-upload-'));
  let file;
  const close = () => {
    if (file) rmSync(file,{force:true});
    rmdirSync(dir);
  };
  try {
    file = join(dir, info.type === 'image/png' ? 'resume.png' : 'resume.jpg');
    try { linkSync(pathFor(env),file); }
    catch (err) {
      if (!['EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS','EXDEV'].includes(err.code)) throw err;
      writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    }
    if (digest(readFileSync(file)) !== id) fail('图片简历已变化，请重新预览');
    return {file,close};
  } catch (err) { close(); throw err; }
}

// A single recruiter/image marker is shared by first contacts and follow-ups.
// An interrupted transfer remains reserved even when the receipt never arrived.
function markerKey(item, id) {
  const key = recruiterKey(item);
  if (!key || !imageId(id)) fail('无法确认图片简历的收件人');
  return digest(key + ':' + id);
}
const markerFile = (env,key) => join(dataDir(env),'image-attempts',key + '.json');
export function imageAttempted(env, item, id) {
  const key = markerKey(item,id);
  return withDatabase(env,db=>db ? !!db.prepare('SELECT 1 FROM image_attempts WHERE id=?').get(key) : existsSync(markerFile(env,key)));
}
export function reserveImage(env, item, id) {
  requireImage(env,id);
  const key = markerKey(item,id);
  const duplicate = '已向该招聘者尝试发送这张图片，不会重复发送';
  const payload = state => JSON.stringify({state,at:Date.now()});
  return withDatabase(env,db=>{
    if (db) {
      const inserted = db.prepare('INSERT INTO image_attempts VALUES (?,?) ON CONFLICT(id) DO NOTHING').run(key,payload('pending'));
      if (!inserted.changes) fail(duplicate);
      return () => withDatabase(env,connection=>{
        if (!connection?.prepare('UPDATE image_attempts SET body=? WHERE id=?').run(payload('confirmed'),key).changes) {
          fail('无法核实图片简历发送状态');
        }
      },{write:true});
    }
    const file = markerFile(env,key);
    mkdirSync(dirname(file),{recursive:true});
    try { writeFileSync(file,payload('pending'),{flag:'wx',mode:0o600}); }
    catch (err) {
      if (err.code === 'EEXIST') fail(duplicate);
      fail('无法记录图片简历发送状态');
    }
    return () => replaceFile(file,payload('confirmed'));
  },{write:true});
}
