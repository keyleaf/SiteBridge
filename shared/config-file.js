import {z} from 'zod';

export const CONFIG_FILES={backup:'sitebridge.back.json',share:'sitebridge.share.json',export:'sitebridge.export.json'};
export const configFileMetaSchema=z.object({
 format:z.literal('site-bridge'),schemaVersion:z.literal(1),kind:z.enum(['backup','share','export']),
 name:z.string().trim().min(1).max(100),updatedAt:z.number().int().nonnegative(),appVersion:z.string().min(1).max(40),encrypted:z.literal(false),
 deviceId:z.string().min(1).max(80).optional(),deviceName:z.string().min(1).max(120).optional(),
}).strict();
const fileSchema=z.object({meta:configFileMetaSchema,payload:z.record(z.string(),z.unknown())}).strict();
export function readConfigFile(input,kinds=['backup','share','export']){
 if(input?.meta?.encrypted===true)throw new Error('暂不支持读取加密配置文件');
 const file=fileSchema.parse(input);
 if(!kinds.includes(file.meta.kind))throw new Error(file.meta.kind==='backup'?'个人备份请使用云备份恢复，不支持配置合并导入':'配置文件用途不匹配');
 return file;
}
export function serializeConfigFile(kind,name,payload,metadata={}){
 return readConfigFile({meta:{format:'site-bridge',schemaVersion:1,kind,name,updatedAt:Date.now(),appVersion:'development',...metadata,encrypted:false},payload},[kind]);
}
