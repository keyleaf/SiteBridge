// Iterative traversal keeps nesting independent of the JavaScript call stack.
export function groupChain(groups, id) {
  const byId = new Map(groups.map(group => [group.id, group]));
  const chain = [], seen = new Set();
  while (id) {
    if (seen.has(id)) throw new Error("分组不能包含循环层级");
    seen.add(id);
    const group = byId.get(id);
    if (!group) throw new Error("上级分组不存在，请刷新后重试");
    chain.push(group); id = group.parentId || "";
  }
  return chain.reverse();
}
export function groupPath(groups, id) { return id ? groupChain(groups, id).map(group => group.name).join(" / ") : "未分组"; }
export function groupBranch(groups, id) {
  const result = new Set([id]), children = new Map();
  for (const group of groups) {
    const parent = group.parentId || "";
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(group.id);
  }
  const queue = [id];
  for (let i = 0; i < queue.length; i++) for (const child of children.get(queue[i]) || []) {
    if (result.has(child)) throw new Error("分组不能包含循环层级");
    result.add(child); queue.push(child);
  }
  return result;
}
export function validateGroupParent(groups, id, parentId) {
  if (parentId && groupChain(groups, parentId).some(group => group.id === id)) throw new Error("不能移入自身或自己的子分组");
}
