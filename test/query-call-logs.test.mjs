import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createMcpCallLog} from '../src/mcp-call-log.mjs';
import {encodeFrame,frameDecoder} from '../src/frames.mjs';
import {managementTools} from '../shared/management-tools.js';

test('日志组合筛选、边界、同ID空间隔离、参数投影及分页',async()=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),'query-logs-'));
  let time=1000;
  const log=createMcpCallLog(work,{now:()=>time});
  try {
    for(const workspaceId of ['a','b','a']) {
      const id=await log.start({workspaceId,siteId:'same',tool:'call_site_tool',siteToolName:'build',clientName:'OpenCode',clientVersion:'2',clientSessionId:'session',arguments:{value:'secret'}});
      await log.finish({id,duration:time===1000?10:100,errorCode:time===1000?undefined:'PAGE_REQUIRED',phase:'execution',errorMessage:'missing page'});
      time+=1000;
    }
    const filters={workspaceId:'a',siteId:'same',tool:'call_site_tool',siteToolName:'build',client:'opencode',clientSessionId:'session',status:'failed',errorCode:'PAGE_REQUIRED',startTime:2000,endTime:3000,minDurationMs:100,includeArguments:false};
    const result=await log.list(filters);
    assert.equal(result.total,1);assert.equal(result.rows[0].time,3000);
    assert.equal('arguments' in result.rows[0],false);
    const detail=await log.list({id:result.rows[0].id});
    assert.deepEqual(detail.rows[0].arguments,{value:'secret'});
    const page=await log.list({limit:1,offset:1});
    assert.equal(page.total,3);assert.equal(page.rows[0].time,2000);
    assert.equal((await log.list({client:"' OR 1=1 --"})).total,0);
    assert.equal((await log.list({minDurationMs:101})).total,0);
  }finally{await log.close();await fs.rm(work,{recursive:true,force:true});}
});

test('MCP 到 Native Host 查询日志，不依赖站点页面，不产生查询日志', {timeout:15000},async t=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),'query-logs-mcp-'));
  const seed=createMcpCallLog(path.join(work,'logs'));
  const id=await seed.start({tool:'site_request',arguments:{body:'private'}});
  await seed.finish({id,duration:123});await seed.close();
  const host=spawn(process.execPath,['src/native-host.mjs'],{env:{...process.env,CHROME_MCP_BRIDGE_DIR:work},stdio:['pipe','pipe','pipe']});
  let errors='';host.stderr.on('data',chunk=>errors+=chunk);
  host.stdout.on('data',frameDecoder(message=>{
    if(message.action==='list_tools')host.stdin.write(encodeFrame({id:message.id,result:{tools:[],managementTools}}));
  }));
  const client=new Client({name:'log-test',version:'1'});
  t.after(async()=>{await client.close().catch(()=>{});if(host.exitCode===null){const done=once(host,'exit');host.kill();await done;}await fs.rm(work,{recursive:true,force:true});});
  const deadline=Date.now()+5000;
  while(true){try{await fs.access(path.join(work,'bridge.sock'));break;}catch{assert.ok(Date.now()<deadline,errors);await pause(20);}}
  await client.connect(new StdioClientTransport({command:process.execPath,args:['src/mcp.mjs'],env:{...process.env,CHROME_MCP_BRIDGE_DIR:work}}));
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==='query_call_logs'));
  async function query(args){return client.callTool({name:'query_call_logs',arguments:args});}
  const first=JSON.parse((await query({})).content[0].text);
  assert.equal(first.total,1);assert.equal(first.limit,20);assert.equal(first.hasMore,false);
  assert.equal('arguments' in first.rows[0],false);
  const detail=JSON.parse((await query({id,includeArguments:true})).content[0].text);
  assert.deepEqual(detail.rows[0].arguments,{body:'private'});
  assert.equal((await query({startTime:2,endTime:1})).isError,true);
  assert.equal((await query({limit:101})).isError,true);
  assert.equal((await query({sql:'DROP TABLE mcp_calls'})).isError,true);
  assert.equal(JSON.parse((await query({offset:1})).content[0].text).total,1);
});
