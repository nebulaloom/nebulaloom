import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Stage 4: Standalone Mail Client & Org Mail Plugin (official.mail)', () => {
  const bundles: ServerBundle[] = [];

  afterEach(async () => {
    while (bundles.length > 0) {
      await bundles.pop()?.kernel.close();
    }
  });

  it('delivers local org mail with strict user isolation, blocks SSRF mail hosts, supports AI writing/summary, and converts emails to Task/Doc/Calendar/Chat', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.tasks',
        'official.calendar',
        'official.mail',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    bundles.push(bundle);
    const { kernel } = bundle;

    const localOwner = (await kernel.resolvePrincipal())!;
    const adminSetup = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' },
      localOwner
    );
    const admin = (await kernel.resolvePrincipal(adminSetup.token))!;

    await kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'alice', displayName: 'Alice', password: 'AlicePassword123!', roles: ['member'] },
      admin
    );
    await kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'bob', displayName: 'Bob', password: 'BobPassword123!', roles: ['member'] },
      admin
    );
    const aliceLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'AlicePassword123!' },
      localOwner
    );
    const bobLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'BobPassword123!' },
      localOwner
    );
    const alice = (await kernel.resolvePrincipal(aliceLogin.token))!;
    const bob = (await kernel.resolvePrincipal(bobLogin.token))!;

    // 1. Default local org mailbox auto-provisions with welcome email
    const initInbox = await kernel.invokeAction<{
      accounts: Array<{ emailAddress: string; provider: string }>;
      messages: Array<{ id: string; subject: string }>;
    }>('official.mail', 'list_messages', { folder: 'inbox' }, admin);
    expect(initInbox.accounts[0]?.emailAddress).toBe('admin@nebulaloom.local');
    expect(initInbox.messages.length).toBeGreaterThanOrEqual(1);

    // 2. SSRF Egress Guard blocks private/loopback/metadata IMAP & SMTP hosts
    await expect(
      kernel.invokeAction(
        'official.mail',
        'upsert_account',
        {
          displayName: 'Malicious Internal SMTP',
          emailAddress: 'evil@example.com',
          provider: 'imap_smtp',
          smtpHost: '169.254.169.254',
          smtpPort: 25,
        },
        admin
      )
    ).rejects.toThrow(/SSRF/i);

    // Valid external host saves password securely in Vault (never leaks password in list_accounts)
    const savedAcct = await kernel.invokeAction<{
      account: { id: string; hasPassword: boolean; password?: string };
    }>(
      'official.mail',
      'upsert_account',
      {
        displayName: 'External Corp Mail',
        emailAddress: 'admin@corp.example.com',
        provider: 'imap_smtp',
        imapHost: 'imap.example.com',
        imapPort: 993,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        password: 'SuperSecretAppPassword!',
      },
      admin
    );
    expect(savedAcct.account.hasPassword).toBe(true);
    expect(savedAcct.account.password).toBeUndefined();

    // 3. Draft -> Send via local org mail to Alice -> lands in Alice's inbox & Admin's sent
    const localAcctId = (
      await kernel.invokeAction<{ accounts: Array<{ id: string; provider: string }> }>(
        'official.mail',
        'list_accounts',
        {},
        admin
      )
    ).accounts.find((a) => a.provider === 'local_org')!.id;

    const draft = await kernel.invokeAction<{ message: { id: string } }>(
      'official.mail',
      'save_draft',
      {
        accountId: localAcctId,
        to: ['alice@nebulaloom.local'],
        subject: '客户交付方案确认',
        text: '请在本周五前确认部署清单与压测指标。',
      },
      admin
    );

    const sent = await kernel.invokeAction<{
      message: { id: string; folder: string };
      deliveryMode: string;
    }>(
      'official.mail',
      'send_mail',
      {
        accountId: localAcctId,
        draftId: draft.message.id,
        to: ['alice@nebulaloom.local'],
        subject: '客户交付方案确认',
        text: '请在本周五前确认部署清单与压测指标。',
      },
      admin
    );
    expect(sent.deliveryMode).toBe('local_org');
    expect(sent.message.folder).toBe('sent');

    // Alice receives it in her inbox; Bob CANNOT read Alice's private mail!
    const aliceInbox = await kernel.invokeAction<{
      messages: Array<{ id: string; subject: string; isRead: boolean }>;
    }>('official.mail', 'list_messages', { folder: 'inbox' }, alice);
    const received = aliceInbox.messages.find((m) => m.subject === '客户交付方案确认');
    expect(received).toBeTruthy();

    await expect(
      kernel.invokeAction('official.mail', 'get_message', { messageId: received!.id }, bob)
    ).rejects.toThrow(/无权访问/);

    // 4. AI Draft & AI Summarize
    const aiDraft = await kernel.invokeAction<{ subject: string; body: string }>(
      'official.mail',
      'ai_draft_mail',
      { intent: '确认方案无误，明天上午开始压测', tone: 'formal', replyToMessageId: received!.id },
      alice
    );
    expect(aiDraft.subject).toContain('Re:');
    expect(aiDraft.body).toContain('压测');

    const aiSum = await kernel.invokeAction<{ summary: string }>(
      'official.mail',
      'ai_summarize_mail',
      { messageId: received!.id },
      alice
    );
    expect(aiSum.summary).toContain('客户交付方案确认');

    // 5. All 4 Lark-style Protocol v2 Cross-Plugin Conversions
    const taskConv = await kernel.invokeAction<{ task: { id: string; title: string } }>(
      'official.mail',
      'convert_to_task',
      { messageId: received!.id },
      alice
    );
    expect(taskConv.task.title).toContain('客户交付方案确认');

    const docConv = await kernel.invokeAction<{ doc: { id: string; title: string } }>(
      'official.mail',
      'save_to_doc',
      { messageId: received!.id },
      alice
    );
    expect(docConv.doc.title).toContain('客户交付方案确认');

    const calConv = await kernel.invokeAction<{ event: { id: string; title: string } }>(
      'official.mail',
      'convert_to_event',
      { messageId: received!.id },
      alice
    );
    expect(calConv.event.title).toContain('客户交付方案确认');

    const chatShare = await kernel.invokeAction<{ shared: boolean }>(
      'official.mail',
      'share_to_chat',
      { messageId: received!.id, channelId: 'chn_general' },
      alice
    );
    expect(chatShare.shared).toBe(true);

    // Inspect Alice's email detail -> shows all 3 linked workplace assets via Protocol v2!
    const detail = await kernel.invokeAction<{
      message: { isRead: boolean };
      links: Array<{ preview?: { title: string } }>;
    }>('official.mail', 'get_message', { messageId: received!.id }, alice);
    expect(detail.message.isRead).toBe(true);
    expect(detail.links.length).toBeGreaterThanOrEqual(3);
  });
});
