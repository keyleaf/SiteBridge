import test from 'node:test';
import assert from 'node:assert/strict';
import {CONFIG_FILES,readConfigFile} from '../shared/config-file.js';
import {serializeTransferFile,parseTransfer,parseTransferFile} from '../shared/transfer.js';
import {serializeBackup,validateBackup,readBackupMetadata} from '../shared/cloud-sync.js';
const contents={format:'site-bridge',version:4,workspaces:[{id:'default',name:'Space'}],siteItems:[]};
const logical={format:'site-bridge-backup',version:1,data:contents,defaultWorkspaceId:'default',preferences:{theme:'dark',language:'zh-CN'},credentials:[]};
const metadata={appVersion:'0.26.0',updatedAt:123,deviceId:'device',deviceName:'My Mac'};
test('backup, share and export use one envelope with distinguishable kind and canonical JSON filenames',()=>{
 assert.deepEqual(CONFIG_FILES,{backup:'sitebridge.back.json',share:'sitebridge.share.json',export:'sitebridge.export.json'});
 const files=[serializeBackup(logical,metadata),serializeTransferFile(contents,{kind:'share',name:'Team',...metadata}),serializeTransferFile(contents,{name:'My export',...metadata})];
 assert.deepEqual(files.map(f=>f.meta.kind),['backup','share','export']);
 for(const file of files){assert.deepEqual(Object.keys(file),['meta','payload']);assert.equal(file.meta.format,'site-bridge');assert.equal(file.meta.schemaVersion,1);assert.equal(file.meta.encrypted,false);assert.equal(file.meta.updatedAt,123);assert.ok(readConfigFile(file));assert.deepEqual(file.payload.workspaces,contents.workspaces);assert.equal(file.payload.format,undefined);}
 assert.equal(files[1].payload.credentials,undefined);assert.equal(files[2].payload.subscriptions,undefined);assert.deepEqual(parseTransferFile(files[1]),parseTransfer(contents));assert.deepEqual(parseTransferFile(files[2]),parseTransfer(contents));
 assert.deepEqual(validateBackup(files[0]),validateBackup(logical));
});
test('purposes and sensitive payload fields cannot be confused, and unsupported encryption/version fail explicitly',()=>{
 const share=serializeTransferFile(contents,{kind:'share',name:'Team'}),backup=serializeBackup(logical,metadata);
 assert.throws(()=>parseTransferFile(backup),/个人备份/);assert.throws(()=>validateBackup(share),/用途不匹配/);assert.throws(()=>readConfigFile(serializeTransferFile(contents),['share']),/用途不匹配/);
 assert.throws(()=>parseTransferFile({...share,payload:{...share.payload,credentials:[{value:'private'}]}}));
 assert.throws(()=>parseTransferFile({...share,meta:{...share.meta,encrypted:true}}),/加密/);assert.throws(()=>parseTransferFile({...share,meta:{...share.meta,schemaVersion:99}}));
});
test('external readers reject flat files and the former backup envelope',()=>{
 assert.throws(()=>parseTransferFile(contents));const file=serializeBackup(logical,metadata),old={meta:{format:'site-bridge-backup',schemaVersion:1,...metadata,encrypted:false},payload:file.payload};assert.throws(()=>validateBackup(old));assert.throws(()=>readBackupMetadata(old));assert.throws(()=>readBackupMetadata(logical));
});
