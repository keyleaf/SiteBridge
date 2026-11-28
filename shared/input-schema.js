import { compileSchema } from 'json-schema-library';
import { remotes } from 'json-schema-library/remotes';
import { BridgeError } from './errors.js';

export const defaultDialect='https://json-schema.org/draft/2020-12/schema';
const dialects=new Set(['http://json-schema.org/draft-04/schema','http://json-schema.org/draft-06/schema','http://json-schema.org/draft-07/schema','https://json-schema.org/draft/2019-09/schema',defaultDialect]);
const metaRemotes=remotes.map(schema=>({...schema,$id:schema.$id||schema.id}));
const metas=new Map(),cache=new Map();
const maxCachedSchemas=512,maxCachedSchemaChars=2*1024*1024;let cachedSchemaChars=0;
const knownVocabularies=new Set(metaRemotes.map(schema=>schema.$id.replace('/meta/','/vocab/')));
const issueMessages={'enum-error':'值不在 enum 允许列表中','const-error':'值不符合 const 约束','type-error':'参数类型不匹配','additional-properties-error':'包含不允许的额外参数','required-property-error':'缺少必填参数'};
const issuesOf=(errors,schema=false)=>errors.slice(0,10).map(error=>({path:error.data?.pointer||'#',keyword:error.code,message:schema?error.message:(issueMessages[error.code]||'参数不满足此 JSON Schema 约束')}));
function invalid(message,issues=[]) {
  return new BridgeError('INVALID_INPUT_SCHEMA',message,{phase:'validation',outcome:'not_executed',issues,nextAction:'修正指定位置的 JSON Schema，保留原有约束；不要删除限制后盲目重试'});
}
export function compileInputSchema(schema) {
  if(!schema||typeof schema!=='object'||Array.isArray(schema)||schema.type!=='object') throw invalid('MCP inputSchema 根节点必须声明 type: object',[{path:'#/type',keyword:'type',message:'MCP 工具参数必须是对象'}]);
  if(schema.$schema!==undefined&&typeof schema.$schema!=="string") throw invalid('$schema 必须是标准草案 URI',[{path:'#/$schema',keyword:'type',message:'$schema 必须是字符串'}]);
  const dialect=(schema.$schema??defaultDialect).replace(/#$/,'');
  if(!dialects.has(dialect)) throw invalid('不支持的 JSON Schema 草案：'+dialect,[{path:'#/$schema',keyword:'$schema',message:'请使用受支持的标准草案，默认 2020-12'}]);
  const key=JSON.stringify(schema);
  if(cache.has(key)){const node=cache.get(key);cache.delete(key);cache.set(key,node);return node;}
  try {
    let meta=metas.get(dialect);
    if(!meta) {meta=compileSchema({$ref:dialect},{remotes:metaRemotes,formatAssertion:false,throwOnInvalidRef:true});metas.set(dialect,meta);}
    const shape=meta.validate(schema);
    if(!shape.valid) throw invalid('inputSchema 不符合 '+dialect,issuesOf(shape.errors,true));
    const node=compileSchema(structuredClone(schema),{formatAssertion:false,throwOnInvalidRef:true});
    if(node.schemaErrors?.length) throw invalid('inputSchema 定义无效',issuesOf(node.schemaErrors,true));
    for(const child of node.toSchemaNodes()) {
      const local=child.schema;
      if(!local||typeof local!=='object') continue;
      if(local.$schema&&!dialects.has(local.$schema.replace(/#$/,''))) throw invalid('子 Schema 指定了不支持的草案',[{path:child.schemaLocation+'/$schema',keyword:'$schema',message:'不支持的草案'}]);
      for(const [uri,required] of Object.entries(local.$vocabulary||{})) if(required&&!knownVocabularies.has(uri)) throw invalid('不支持的必需词汇表：'+uri,[{path:child.schemaLocation+'/$vocabulary',keyword:'$vocabulary',message:'无法执行此必需词汇表'}]);
      for(const keyword of ['$ref','$dynamicRef','$recursiveRef']) if(local[keyword]) {
        const resolved=child.getNodeRef(local[keyword]);
        if(resolved?.type==='error') throw invalid('Schema 引用无法解析：'+local[keyword],[{path:child.schemaLocation+'/'+keyword,keyword,message:'请将引用的 Schema 包含在定义中；插件不联网下载引用'}]);
      }
    }
    if(key.length<=maxCachedSchemaChars){
      while(cache.size&&(cache.size>=maxCachedSchemas||cachedSchemaChars+key.length>maxCachedSchemaChars)){const oldest=cache.keys().next().value;cachedSchemaChars-=oldest.length;cache.delete(oldest);}
      cache.set(key,node);cachedSchemaChars+=key.length;
    }
    return node;
  } catch(error) {
    if(error instanceof BridgeError) throw error;
    throw invalid('JSON Schema 编译失败：'+error.message);
  }
}
export function parseToolArguments(schema,args) {
  if(!args||typeof args!=='object'||Array.isArray(args)||typeof args.siteId!=='string'||!args.siteId) throw new BridgeError('INVALID_ARGUMENTS','缺少有效的站点 ID',{phase:'validation',outcome:'not_executed',issues:[{path:'#/siteId',keyword:'type',message:'siteId 必须是非空字符串'}]});
  const {siteId,...business}=args;
  const result=compileInputSchema(schema).validate(business);
  if(!result.valid) throw new BridgeError('INVALID_ARGUMENTS','工具参数不符合 JSON Schema',{phase:'validation',outcome:'not_executed',issues:issuesOf(result.errors),nextAction:'根据 issues 中的参数位置及约束修正调用，不要放宽或删除工具约束'});
  return {siteId,...business};
}
