export function reviewSelection(items: Array<{id:string;dispatchedTaskId?:string|null}>, selected:string[]) {
  const allowed=new Set(items.filter(item=>!item.dispatchedTaskId).map(item=>item.id));
  return [...new Set(selected)].filter(id=>allowed.has(id));
}
