import {expect,it} from 'vitest';
import {existsSync} from 'node:fs';
it('review only includes pending items and requires explicit selection',async()=>{
 const path='../apps/web/src/lib/minuteReview';expect(existsSync('apps/web/src/lib/minuteReview.ts')).toBe(true);
 const {reviewSelection}=await import(path);
 const rows=[{id:'old',dispatchedTaskId:'t'},{id:'a'},{id:'b'}];
 expect(reviewSelection(rows,[])).toEqual([]);
 expect(reviewSelection(rows,['old','missing','b','b'])).toEqual(['b']);
});
