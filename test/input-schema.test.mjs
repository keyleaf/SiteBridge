import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {build} from 'esbuild';
import {compileInputSchema,parseToolArguments,defaultDialect} from '../shared/input-schema.js';
import {siteToolSchema,parseSiteTool} from '../shared/sites.js';
import {errorInfo} from '../shared/errors.js';
import {createSiteStore} from '../extension/site-store.js';
import {createToolHandler} from '../extension/handlers.js';

const wrap=properties=>({$schema:defaultDialect,type:'object',properties,additionalProperties:false});
const tool=schema=>({name:'query',description:'标准参数',inputSchema:schema,execution:{type:'javascript',code:'function main(input){return input;}'},enabled:true});
const parse=(schema,args)=>parseToolArguments(schema,{siteId:'s',...args});

test('标准 enum、const、nullable、数值/数组约束保存完整且调用严格执行，不填默认或删除额外参数',()=>{
  const schema=wrap({resource:{enum:['pod','service']},mode:{const:'list'},label:{type:['string','null']},count:{type:'integer',minimum:1,multipleOf:2,default:2},tags:{type:'array',items:{type:'string'},minItems:1,uniqueItems:true}});
  const saved=siteToolSchema.parse(tool(schema));assert.deepEqual(saved.inputSchema,schema);
  const input={resource:'pod',mode:'list',label:null,tags:['a']},before=structuredClone(input);
  assert.deepEqual(parseSiteTool(saved,{siteId:'s',...input}),{siteId:'s',...input});assert.deepEqual(input,before);
  for(const change of [{resource:'secret'},{mode:'write'},{count:3},{tags:['a','a']},{unexpected:true},{label:123}])assert.throws(()=>parse(schema,{...input,...change}),e=>e.code==='INVALID_ARGUMENTS');
  assert.equal(parse(schema,input).count,undefined);
});

test('组合、条件、依赖、patternProperties、属性名约束及 unevaluatedProperties 按标准执行',()=>{
  const schema={type:'object',properties:{kind:{enum:['a','b']},name:{type:'string'},extra:{type:'string'}},allOf:[{if:{properties:{kind:{const:'a'}},required:['kind']},then:{required:['name']}}],dependentRequired:{extra:['name']},patternProperties:{'^x-':{type:'integer'}},propertyNames:{minLength:1},unevaluatedProperties:false};
  assert.doesNotThrow(()=>parse(schema,{kind:'a',name:'demo','x-count':2}));
  for(const args of [{kind:'a'},{kind:'b',extra:'x'},{kind:'b','x-count':'bad'},{kind:'b',unknown:1},{'':1}])assert.throws(()=>parse(schema,args));
  const union=wrap({value:{oneOf:[{type:'string',minLength:1},{type:'number',minimum:1}]}});
  assert.doesNotThrow(()=>parse(union,{value:2}));assert.throws(()=>parse(union,{value:false}));
  assert.doesNotThrow(()=>compileInputSchema({type:'object',required:['undeclared']}));
});

test('$defs、内部引用、元组、布尔子 Schema 及递归引用不受 siteId 注入影响',()=>{
  const schema={type:'object',$defs:{name:{type:'string',minLength:2},node:{type:'object',properties:{next:{$ref:'#/$defs/node'}},additionalProperties:false}},properties:{name:{$ref:'#/$defs/name'},tree:{$ref:'#/$defs/node'},tuple:{type:'array',prefixItems:[{type:'string'},{type:'integer'}],items:false},forbidden:false,anything:true},required:['name'],additionalProperties:false};
  assert.doesNotThrow(()=>parse(schema,{name:'demo',tree:{next:{}},tuple:['x',2],anything:{arbitrary:1}}));
  for(const args of [{name:'x'},{name:'ok',tuple:['x','bad']},{name:'ok',tuple:['x',2,3]},{name:'ok',forbidden:1},{name:'ok',tree:{next:{bad:true}}}])assert.throws(()=>parse(schema,args));
});

test('无效 Schema 保存时报告具体 JSON Pointer，未解析引用和未知草案不静默降级',()=>{
  for(const schema of [wrap({x:{type:'bogus'}}),wrap({x:{enum:7}}),{type:'object',required:3},{type:'object',$schema:4}]) {
    assert.throws(()=>siteToolSchema.parse(tool(schema)),e=>{
      const detail=errorInfo(e);assert.equal(detail.code,'INVALID_INPUT_SCHEMA');assert(detail.issues[0].path.startsWith('#/'));return true;
    });
  }
  for(const ref of ['#/missing','https://not-downloaded.test/schema'])assert.throws(()=>compileInputSchema(wrap({x:{$ref:ref}})),e=>e.code==='INVALID_INPUT_SCHEMA');
  assert.throws(()=>compileInputSchema({type:'object',$schema:'https://not-supported.test/schema'}),e=>e.code==='INVALID_INPUT_SCHEMA');
  assert.throws(()=>compileInputSchema({type:'object',$vocabulary:{'https://custom.test/vocab':true}}),e=>e.code==='INVALID_INPUT_SCHEMA');
});

test('保存、查询、重载完整保留 Schema；MCP 调用非法 enum 在发送任何请求前被拒绝',async t=>{
  const data={sites:[]};let requests=0;
  const api={storage:{local:{get:async()=>structuredClone(data),set:async v=>Object.assign(data,structuredClone(v))}},permissions:{contains:async()=>true},tabs:{query:async()=>{requests++;return [];}}};
  globalThis.chrome=api;t.after(()=>{delete globalThis.chrome;});
  const store=createSiteStore(()=>api,[]);const {site}=await store.createPending({name:'站点',baseUrl:'https://fixture.test'});
  await store.enablePending(site.id,site.baseUrl);
  const schema=wrap({resource:{type:'string',enum:['pod','service'],'x-label':'保留扩展注解'}});
  const saved={...tool(schema),execution:undefined,request:{method:'GET',path:'/query',query:{resource:{parameter:'resource'}}},response:{format:'json'}};
  await store.saveTool(site.id,(await store.load()).configs[site.id].revision,undefined,saved);
  const handler=createToolHandler([],undefined,undefined,store);
  const definition=await handler('call_tool',{name:'get_site_tool',arguments:{siteId:site.id,name:'query'}});
  assert.deepEqual(definition.tool.inputSchema,schema);
  await assert.rejects(handler('call_tool',{name:'call_site_tool',arguments:{siteId:site.id,name:'query',arguments:{resource:'secret'}}}),e=>{
    const detail=errorInfo(e);assert.equal(detail.code,'INVALID_ARGUMENTS');assert.equal(detail.issues[0].path,'#/resource');assert.equal(detail.issues[0].keyword,'enum-error');return true;
  });assert.equal(requests,0);
});

test('浏览器打包校验器在禁止 eval/Function 的 CSP 环境运行标准 Schema 校验',async()=>{
  const result=await build({stdin:{contents:'export {parseToolArguments} from "./shared/input-schema.js";',resolveDir:process.cwd()},bundle:true,write:false,format:'iife',globalName:'Schema',platform:'browser',target:'chrome120'});
  const context=vm.createContext({URL,TextEncoder,TextDecoder,structuredClone,console},{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext(result.outputFiles[0].text,context);
  const schema=wrap({kind:{enum:['pod']}});
  assert.equal(context.Schema.parseToolArguments(schema,{siteId:'s',kind:'pod'}).kind,'pod');
  assert.throws(()=>context.Schema.parseToolArguments(schema,{siteId:'s',kind:'other'}));
});

test('显式草案按对应标准解释，2020-12 format/default 保持注解语义',()=>{
  const old={$schema:'http://json-schema.org/draft-07/schema#',type:'object',properties:{tuple:{type:'array',items:[{type:'string'},{type:'integer'}],additionalItems:false}}};
  assert.doesNotThrow(()=>parse(old,{tuple:['x',1]}));assert.throws(()=>parse(old,{tuple:['x','bad']}));
  const annotations=wrap({email:{type:'string',format:'email',default:'example@test.com'}});
  assert.doesNotThrow(()=>parse(annotations,{email:'format is annotation'}));assert.deepEqual(parse(annotations,{}),{siteId:'s'});
});

test('动态递归引用支持嵌套约束，拒绝错误节点且不改变 Schema',()=>{
  const schema={$schema:defaultDialect,$id:'https://fixture.test/tree',$dynamicAnchor:'node',type:'object',properties:{value:{type:'integer'},children:{type:'array',items:{$dynamicRef:'#node'}}},required:['value'],additionalProperties:false};
  const before=structuredClone(schema);
  assert.doesNotThrow(()=>parse(schema,{value:1,children:[{value:2,children:[{value:3}]}]}));
  assert.throws(()=>parse(schema,{value:1,children:[{value:'bad'}]}));assert.deepEqual(schema,before);
});
test('a catalogue of 224 distinct schemas reuses compiled validation across restore passes',()=>{
 const schemas=Array.from({length:224},(_,i)=>({type:'object',properties:{['restore_field_'+i]:{type:'string'}},additionalProperties:false}));
 const compiled=schemas.map(compileInputSchema);
 for(let pass=0;pass<3;pass++)for(let i=0;i<schemas.length;i++)assert.equal(compileInputSchema(structuredClone(schemas[i])),compiled[i]);
 const changed=structuredClone(schemas[0]);changed.properties.restore_field_0.type='number';assert.notEqual(compileInputSchema(changed),compiled[0]);assert.equal(compileInputSchema(changed).validate({restore_field_0:'wrong'}).valid,false);
});
