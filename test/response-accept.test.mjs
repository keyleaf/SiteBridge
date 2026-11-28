import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {requestInPage} from '../extension/package-page.js';

test('JSON 工具协商 JSON 响应，保留显式 Accept；文本工具不强制 JSON',async()=>{
  const observed=[];
  const context=vm.createContext({URL,URLSearchParams,AbortSignal,TextEncoder,fetch:async(url,options)=>{
    observed.push(options);
    // Model a server which returns HTML unless JSON is explicitly requested.
    return new Response(new Headers(options.headers).get('accept')==='application/json'?'{}':'<html>console</html>',{status:200});
  }});
  const invoke=vm.runInContext('('+requestInPage.toString()+')',context);
  const base={baseUrl:'https://fixture.test',executionContext:'background',args:{},request:{method:'GET',path:'/v3/clusters',query:{}},response:{format:'json',fields:{},equals:[]}};
  const result=await invoke(base);
  assert(result.result?.data);assert.equal(observed[0].headers.Accept,'application/json');
  const overridden=await invoke({...base,authHeaders:{accept:'application/vnd.example+json'}});
  assert.equal(overridden.errorCode,'RESPONSE_FORMAT_ERROR');
  assert.equal(observed[1].headers.accept,'application/vnd.example+json');
  assert.equal(Object.keys(observed[1].headers).filter(k=>k.toLowerCase()==='accept').length,1);
  const text=await invoke({...base,response:{format:'text',fields:{},equals:[]}});
  assert.equal(text.result.body,'<html>console</html>');assert.equal(observed[2].headers.Accept,undefined);
});
