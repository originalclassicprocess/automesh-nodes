import {webcrypto} from 'node:crypto';
import {accountIdFromPublicKey} from '../../protocol/src/account-id.js';
export const GROUP_DIRECT_RECEIPTS='automesh-group-direct-receipts-v1';
// Matches the client's independent identity proof, not an unsigned card ACK.
export async function verifyDirectReceipt(record,receipt){
  if(!receipt||typeof receipt!=='object'||Object.keys(receipt).some(k=>!['hash','by','state','publicKey','signature'].includes(k))||
    receipt.by===record.seal.body.author||!record.seal.body.members.includes(receipt.by)||receipt.hash!==record.seal.body.hash||
    !(record.seal.body.attachment?receipt.state==='saved':['received','read'].includes(receipt.state))||
    typeof receipt.publicKey!=='string'||receipt.publicKey.length!==88||typeof receipt.signature!=='string'||receipt.signature.length!==88)throw Error('invalid_group_direct_receipt');
  const pub=Buffer.from(receipt.publicKey,'base64'),signature=Buffer.from(receipt.signature,'base64');
  if(pub.length!==65||signature.length!==64||pub.toString('base64')!==receipt.publicKey||signature.toString('base64')!==receipt.signature||
    await accountIdFromPublicKey(pub,webcrypto.subtle)!==receipt.by)throw Error('invalid_group_direct_receipt');
  const key=await webcrypto.subtle.importKey('raw',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  const message=Buffer.from(JSON.stringify(['Automesh group receipt v1',record.seal.body.group,receipt.hash,receipt.by,receipt.state]));
  if(!await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,signature,message))throw Error('invalid_group_direct_receipt');
  return receipt;
}
export const groupHasReceipt=(record,peer)=>!!record.receipts[peer]||!!record.directReceipts?.[peer];
