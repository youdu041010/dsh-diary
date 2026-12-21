// No filesystem writes, directory traversal, spill reads, or cross-workspace fallback.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseFrontMatter} from './store.js';
import {bootstrapDir} from './config.js';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ID = /^\d{8}-\d{6}-[a-z0-9]{1,8}$/u;
const REL = /^(\d{4}-\d{2}-\d{2})\/(\d{6}-[\p{L}\p{N}_-]+\.md)$/u;
const INDEX_MAX = 8*1024*1024, FILE_MAX = 256*1024;
const win = process.platform === 'win32';
function localAbsolute(p) {
  return typeof p === 'string' && p.length > 0 && !p.includes('\0') && path.isAbsolute(p) && (!win || /^[a-z]:[\\/]/i.test(p));
}
export function canonicalDir(p) {
  if (!localAbsolute(p)) return null;
  try {
    const dir=path.resolve(p);
    // Do not canonicalize away the very junction that could redirect a configured vault.
    for(let ancestor=dir;;ancestor=path.dirname(ancestor)){
      const st=fs.lstatSync(ancestor);if(st.isSymbolicLink()||!st.isDirectory())return null;
      if(path.dirname(ancestor)===ancestor)break;
    }
    return fs.realpathSync.native(dir);
  }catch{return null;}
}
function readChecked(root, rel, max) {
  const target = path.join(root,rel);
  // Callers supply either a literal filename or a validated date/filename pair.
  const parent = path.dirname(target);
  if (parent!==root && (fs.lstatSync(parent).isSymbolicLink() || fs.realpathSync.native(parent)!==parent)) throw Error('unsafe parent');
  const initial=fs.lstatSync(target,{bigint:true});
  if (!initial.isFile() || initial.nlink!==1n || initial.size>BigInt(max) || fs.realpathSync.native(target)!==target) throw Error('unsafe file');
  const fd=fs.openSync(target,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW??0));
  try {
    const st=fs.fstatSync(fd,{bigint:true});
    if(st.dev!==initial.dev || st.ino!==initial.ino || st.size!==initial.size || st.nlink!==1n) throw Error('changed file');
    const b=Buffer.alloc(Number(st.size));let at=0;
    while(at<b.length){const n=fs.readSync(fd,b,at,b.length-at,null);if(!n)throw Error('short read');at+=n;}
    const end=fs.fstatSync(fd,{bigint:true}),current=fs.lstatSync(target,{bigint:true});
    if(end.mtimeNs!==st.mtimeNs || end.size!==st.size || current.dev!==st.dev || current.ino!==st.ino || current.nlink!==1n || fs.realpathSync.native(target)!==target)throw Error('changed file');
    return b;
  } finally {fs.closeSync(fd);}
}
// New search must not inherit the legacy readSettings() fallback on corrupt settings:
// a previous bootstrap copy could still contain now-hidden records. ENOENT alone is
// the defined initial/default configuration. All other errors propagate as unavailable.
export function strictDiaryRoot(bootstrap=bootstrapDir()) {
  const base=canonicalDir(bootstrap);if(!base)throw Error('invalid settings directory');
  try{fs.lstatSync(path.join(base,'settings.json'));}catch(e){if(e?.code==='ENOENT')return base;throw e;}
  const cfg=JSON.parse(readChecked(base,'settings.json',64*1024).toString('utf8'));
  if(!cfg||typeof cfg!=='object'||Array.isArray(cfg))throw Error('invalid settings');
  if(!Object.hasOwn(cfg,'root'))throw Error('missing root selection');
  if(cfg.root==='')return base;
  const root=canonicalDir(cfg.root);if(!root)throw Error('invalid configured root');return root;
}
export function loadVisibleSources(root,workspace,beforeDay) {
  // A torn visibility/index record may be a tombstone. Fail closed rather than skipping malformed lines.
  const index=readChecked(root,'index.jsonl',INDEX_MAX); const map=new Map();
  for(const line of index.toString('utf8').split(/\r?\n/u)) {
    if(!line.trim())continue;const r=JSON.parse(line);
    if(!r || typeof r.id!=='string' || ['hidden','deleted'].some(k=>k in r && typeof r[k]!=='boolean'))throw Error('invalid index');
    map.set(r.id,{...map.get(r.id),...r});
  }
  const rows=[];
  for(const r of map.values()) {
    if(r.hidden || r.deleted || !ID.test(r.id) || !localAbsolute(r.workspace) || path.resolve(r.workspace)!==workspace || typeof r.path!=='string')continue;
    const m=REL.exec(r.path);
    if(!m || m[1]!==r.date || r.id.slice(0,8)!==m[1].replaceAll('-','') || (beforeDay && r.date>=beforeDay))continue;
    rows.push({id:r.id,path:r.path,date:r.date});
  }
  if(rows.length>1500)throw Error('too many entries');return rows;
}
export function loadSource(root,workspace,row) {
  try {
    const buf=readChecked(root,row.path,FILE_MAX);
    const text=buf.toString('utf8'),{data,body}=parseFrontMatter(text);
    if(data.id!==row.id || data.date!==row.date || !localAbsolute(data.workspace) || path.resolve(data.workspace)!==workspace)return null;
    return {...row,body,heading:typeof data.title==='string'?data.title.slice(0,256):'',bodyLine:text.slice(0,text.length-body.length).split('\n').length,digest:sha(buf),bytes:buf.length};
  } catch {return null;} // no raw filesystem error/path is model-visible
}
