import { validIdentityBase64 } from '../../protocol/src/identity-profile.js';
import {createHash} from 'node:crypto';
import {readdir,readFile,lstat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {privateDirectory,writeAtomic,removeAtomic} from './files.js';
import {isValidAccountId} from '../../protocol/src/bech32m.js';

export const GROUP_STATE_PROTOCOL='automesh-group-state-v1';
export const GROUP_STATE_PATHS=['/group-state/list','/group-state/put'];
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const encoded=(value,min,max)=>typeof value==='string'&&value.length>=min&&value.length<=max&&/^[A-Za-z0-9_-]+$/.test(value);
const size=value=>Buffer.byteLength(JSON.stringify(value));
export function groupStateKey(body){return createHash('sha256').update(JSON.stringify([body.kind,body.group,body.from,(body.kind==='controls'||body.kind==='roster')?0:body.epoch,body.repair?.to??body.intent?.by??''])).digest('hex');}
export function validateGroupState(value){
  const b=value?.body;
  if(!b||b.protocol!==GROUP_STATE_PROTOCOL||!['checkpoint','controls','changes','repair','leave','roster'].includes(b.kind)||!uuid(b.group)||!isValidAccountId(b.from)||
    !Number.isSafeInteger(b.epoch)||b.epoch<1||!Number.isSafeInteger(b.revision)||b.revision<1||
    !Array.isArray(b.members)||b.members.length<1||b.members.length>10||new Set(b.members).size!==b.members.length||
    !b.members.every(isValidAccountId)||!b.members.includes(b.from)||
    b.kind==='checkpoint'&&(b.members.length!==1||b.epoch!==1||!Number.isSafeInteger(b.stateEpoch)||b.stateEpoch<1)||size(value)>3*1024*1024)throw Error('invalid_group_state');
  if(b.kind==='roster'){
    if(b.members.length<2||b.iv!==undefined||b.cipher!==undefined||b.repair!==undefined||b.intent!==undefined)throw Error('invalid_group_state');
  }else if(b.kind==='repair'){
    const r=b.repair,mls=v=>typeof v==='string'&&v.length>=4&&v.length<=1024*1024&&v.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(v);
    if(!r||!isValidAccountId(r.to)||(r.type==='request'&&(b.members.length!==2||b.members[0]!==b.from||b.members[1]!==r.to))||!b.members.includes(r.to)||b.epoch!==1||b.iv!==undefined||b.cipher!==undefined)throw Error('invalid_group_state');
    if(r.type==='request'){
      if(!uuid(r.id)||!Number.isSafeInteger(r.epoch)||r.epoch<1||!/^[a-f0-9]{64}$/.test(r.context)||!mls(r.packet))throw Error('invalid_group_state');
    }else if(r.type==='welcome'){
      if(!uuid(r.request)||!Number.isSafeInteger(r.since)||r.since<1||!Array.isArray(r.changes)||r.changes.length!==2||r.changes.some(c=>
        c?.plan?.type!=='group-plan'||c?.commit?.type!=='group-commit'||c.plan.group!==b.group||c.commit.group!==b.group||
        c.plan.change!==c.commit.change||c.plan.epoch!==c.commit.epoch||!mls(c.commit.packet)||!Array.isArray(c.previous)||c.previous.length>10))throw Error('invalid_group_state');
    }else throw Error('invalid_group_state');
  }else if(b.kind==='leave'){
    const i=b.intent;if(i?.type!=='group-leave'||i.group!==b.group||!Number.isSafeInteger(i.epoch)||i.epoch<1||!isValidAccountId(i.by)||!b.members.includes(i.by)||
      !validIdentityBase64(i.proof?.publicKey,i.proof?.signature)||b.epoch!==1||b.iv!==undefined||b.cipher!==undefined)throw Error('invalid_group_state');
  }else if(!encoded(b.iv,16,16)||!encoded(b.cipher,22,3*1024*1024)||b.repair!==undefined)throw Error('invalid_group_state');
  return b;
}
// Checkpoints contain one account's encrypted MLS state. Controls contain only
// epoch-encrypted authenticated wire frames, never another member's private
// state. Roster, repair and leave records contain signed public metadata only;
// group titles, application plaintext and private keys are never stored in them.
export class DiskGroupState {
  constructor(directory,{verify,authorize,maxBytes=8*1024*1024,profileMaxBytes=4*1024*1024,available=()=>Infinity}){
    Object.assign(this,{directory,verify,authorize,maxBytes,profileMaxBytes,available});this.records=new Map();this.sizes=new WeakMap();this.chain=Promise.resolve();
  }
  async initialize(){
    await privateDirectory(this.directory);
    for(const name of await readdir(this.directory)){
      if(/^\.pending-[a-f0-9]{32}$/.test(name)){await unlink(join(this.directory,name));continue;}
      if(!/^[a-f0-9]{64}\.json$/.test(name)||this.records.size>=8192)throw Error('corrupt_group_state');
      const path=join(this.directory,name),info=await lstat(path);
      if(!info.isFile()||info.isSymbolicLink()||info.size>3*1024*1024)throw Error('corrupt_group_state');
      const record=JSON.parse(await readFile(path,'utf8')),body=validateGroupState(record.value);
      if(groupStateKey(body)+'.json'!==name||!isValidAccountId(record.custodian))throw Error('corrupt_group_state');
      await this.verify(record.value,'group-state',body.from);this.records.set(name.slice(0,-5),record);
    }
    if(this.stats().bytes>this.maxBytes)throw Error('mailbox_full');return this;
  }
  bytes(record){let n=this.sizes.get(record);if(n===undefined){n=size(record);this.sizes.set(record,n);}return n;}
  stats(owner){const values=[...this.records.values()].filter(r=>!owner||r.custodian===owner);
    return {protocol:GROUP_STATE_PROTOCOL,profileMaxBytes:this.profileMaxBytes,objectLimit:owner?2048:8192,objects:values.length,bytes:values.reduce((n,r)=>n+this.bytes(r),0),maxBytes:this.maxBytes};}
  serialized(work){const result=this.chain.then(work);this.chain=result.catch(()=>{});return result;}
  async removeOwner(owner){return this.serialized(async()=>{for(const [id,r]of this.records)if(r.custodian===owner){
    await removeAtomic(this.directory,id+'.json');this.records.delete(id);}});}
  checkpointEpochs(){
    const epochs=new Map();
    for(const r of this.records.values()){const b=r.value.body;if(b.kind==='checkpoint'&&this.authorize(r.custodian))
      epochs.set(b.group+':'+b.from,Math.max(epochs.get(b.group+':'+b.from)??0,b.stateEpoch));}
    return epochs;
  }
  obsolete(body,epochs=this.checkpointEpochs()){
    return body.kind==='changes'&&body.members.every(peer=>(epochs.get(body.group+':'+peer)??0)>body.epoch);
  }
  async prune(){
    const epochs=this.checkpointEpochs();
    for(const [id,r]of this.records)if(this.obsolete(r.value.body,epochs)){
      try{await removeAtomic(this.directory,id+'.json');}catch(error){this.failed=true;throw error;}this.records.delete(id);
    }
  }
  put(actor,value){return this.serialized(()=>this.putInside(actor,value));}
  async putInside(actor,value){
    if(this.failed)throw Error('node_unavailable');
    value=structuredClone(value);const body=validateGroupState(value);await this.verify(value,'group-state',body.from);
    let custodian=actor;
    if(!this.authorize(actor)){
      // A guest may submit only its own bounded recovery/exit intent, against
      // a roster already durably signed and stored by a configured custodian.
      // This never grants general storage, checkpoint or profile access.
      const roster=[...this.records.values()].filter(r=>r.value.body.kind==='roster'&&r.value.body.group===body.group&&this.authorize(r.custodian))
        .sort((a,b)=>b.value.body.epoch-a.value.body.epoch||b.value.body.revision-a.value.body.revision)[0];
      if(size(value)>40000||body.from!==actor||!roster?.value.body.members.includes(actor)||!body.members.includes(roster.value.body.from)||
        !(body.kind==='repair'&&body.repair?.type==='request'&&body.repair.to===roster.value.body.from||body.kind==='leave'&&body.intent?.by===actor))throw Error('group_state_denied');
      custodian=roster.custodian;
    }
    // Any authorized participant can relay an unchanged signed object. Guest
    // recipients cannot use their inbox proof as permission to store data.
    if(!body.members.includes(actor)&&actor!==body.from)throw Error('group_state_denied');
    const id=groupStateKey(body),previous=this.records.get(id);
    if(this.obsolete(body))return {protocol:GROUP_STATE_PROTOCOL,id,revision:body.revision,epoch:body.epoch,obsolete:true};
    const version=b=>b.kind==='checkpoint'?b.stateEpoch:b.epoch;
    if(previous&&(version(previous.value.body)>version(body)||version(previous.value.body)===version(body)&&previous.value.body.revision>=body.revision)){
      if(version(previous.value.body)===version(body)&&previous.value.body.revision===body.revision&&JSON.stringify(previous.value.body)!==JSON.stringify(body))throw Error('group_state_conflict');
      return {protocol:GROUP_STATE_PROTOCOL,id,revision:previous.value.body.revision,epoch:previous.value.body.epoch,stateEpoch:previous.value.body.stateEpoch};
    }
    const record={custodian:previous?.custodian??custodian,value},delta=this.bytes(record)-(previous?this.bytes(previous):0);
    const own=[...this.records.values()].filter(r=>r.custodian===record.custodian);
    if(!previous&&(this.records.size>=8192||own.length>=2048)||this.stats().bytes+delta>this.maxBytes||this.stats(record.custodian).bytes+delta>this.profileMaxBytes||delta>this.available())throw Error('mailbox_full');
    try{await writeAtomic(this.directory,id+'.json',record);}catch(error){this.failed=true;throw error;}this.records.set(id,record);
    if(body.kind==='checkpoint')await this.prune();
    return {protocol:GROUP_STATE_PROTOCOL,id,revision:body.revision,epoch:body.epoch,stateEpoch:body.stateEpoch};
  }
  list(actor,cursor=''){
    if(this.failed)throw Error('node_unavailable');
    if(cursor!==''&&!/^[a-f0-9]{64}$/.test(cursor))throw Error('invalid_group_state');
    // Read access is addressed to the authenticated recipient; profile/node
    // ownership alone never grants access to other accounts' ciphertext.
    const rows=[...this.records].filter(([id,r])=>id>cursor&&this.authorize(r.custodian)&&r.value.body.members.includes(actor))
      .sort(([a],[b])=>a.localeCompare(b));
    const records=[];let bytes=0,last='';
    for(const [id,r]of rows){if(records.length>=4||records.length>0&&bytes+size(r.value)>3*1024*1024)break;
      records.push(r.value);bytes+=size(r.value);last=id;}
    return {protocol:GROUP_STATE_PROTOCOL,records:structuredClone(records),cursor:rows.length>records.length?last:''};
  }
}
