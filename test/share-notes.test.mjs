import test from "node:test";
import assert from "node:assert/strict";
import { generateShareNotes } from "../ui/src/core/share-notes.js";
import { publishInfo } from "../shared/share-info.js";

test("草稿区分同 ID 的不同工作空间，仅列出站点和工具名", () => {
  const site = (workspaceId, names) => ({
    workspaceId, id: "same", name: "Nacos",
    tools: names.map(name => ({name, script:"private-script"})),
  });
  const workspaces = [{id:"a",name:"A"},{id:"b",name:"B"}];
  const before = {workspaces,sites:[site("a",["edit","remove"]),site("b",["keep"])]};
  const after = {workspaces,sites:[site("a",["edit","add"]),site("b",["keep"])]};
  after.sites[0].tools[0].script="secret";
  const draft=generateShareNotes(before,after,x=>x);
  assert.match(draft,/修改工具 · A \/ Nacos · edit/);
  assert.match(draft,/新增工具 · A \/ Nacos · add/);
  assert.match(draft,/移除工具 · A \/ Nacos · remove/);
  assert.doesNotMatch(draft,/private|secret|keep|修改站点/);
  assert.equal(generateShareNotes(before,before,x=>x),"");
  after.sites[0].name="New";
  after.sites.pop();
  after.sites.push({...site("b",[]),id:"new"});
  const changes=generateShareNotes(before,after,x=>x);
  for (const label of ["新增站点","修改站点","移除站点"]) assert.ok(changes.includes(label));
});

test("自动生成草稿限长且保留省略提示，空白说明不新增记录",()=>{
  const draft=generateShareNotes({workspaces:[],sites:[]},{
    workspaces:[{id:"a",name:"A"}],
    sites:[{workspaceId:"a",id:"a",name:"Test",tools:Array.from({length:500},(_,i)=>({name:"tool_"+i}))}],
  },x=>x);
  assert.ok(draft.length<=1000);
  assert.match(draft,/补充重点/);
  assert.equal(publishInfo(undefined,"  "," "),undefined);
  const info=publishInfo(undefined,"a".repeat(500),"b".repeat(1000));
  assert.deepEqual(publishInfo(info,undefined," "),info);
});
