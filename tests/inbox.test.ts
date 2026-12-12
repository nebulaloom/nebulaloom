import { it,expect } from 'vitest';
import * as inbox from '../apps/web/src/lib/inbox';
it('routes message and call notifications directly into the intended channel without query injection',()=>{
 expect(inbox.notificationTarget('/im','a&user=x')).toBe('/im?channel=a%26user%3Dx');
 expect(inbox.notificationTarget('/im',null)).toBe('/im');
 expect(inbox.notificationTarget('/tasks','a')).toBe('/tasks');
});
it('filters unread, mentions and apps without changing source items',()=>{
 const items=[{topic:'im.message.created',read:true,mentioned:true},{topic:'tasks.updated',read:false},{topic:'im.message',read:false}];
 expect(inbox.filterInbox(items,'unread')).toEqual(items.slice(1));
 expect(inbox.filterInbox(items,'mentions')).toEqual([items[0]]);
 expect(inbox.filterInbox(items,'apps')).toEqual([items[1]]);
 expect(inbox.filterInbox(items,'all')).toHaveLength(3);
});
it('matches explicit IM mentions by username or display name, not substrings',()=>{
 const self={id:'u1',username:'lee',displayName:'小李'};
 expect(inbox.mentionsMe(['Lee'],self)).toBe(true);
 expect(inbox.mentionsMe(['小李'],self)).toBe(true);
 expect(inbox.mentionsMe(['leela'],self)).toBe(false);
 expect(inbox.mentionsMe(undefined,self)).toBe(false);
});
