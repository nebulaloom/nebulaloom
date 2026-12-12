import { afterEach, describe, expect, it } from 'vitest';
import { S3CompatibleStorageDriver } from '@nebulaloom/kernel';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Cloud HA Infrastructure Hardening (S3 SeaweedFS/COS, Presigned Offload & Multi-Region Discovery)', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('Supports SeaweedFS path-style with auto-bucket creation, Tencent COS virtual-host style, and SigV4 presigned GET offload', async () => {
    // 1. SeaweedFS / MinIO path-style + auto bucket creation on first 404 NoSuchBucket
    const calls: Array<{ method: string; url: string }> = [];
    let bucketCreated = false;
    const seaweedDriver = new S3CompatibleStorageDriver({
      endpoint: 'http://seaweedfs:8333',
      bucket: 'nebulaloom',
      region: 'ap-hongkong',
      accessKeyId: 'nl_ak_test',
      secretAccessKey: 'nl_sk_test_secret',
      keyPrefix: 'cloud',
      fetchFn: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url });
        if (method === 'PUT' && url === 'http://seaweedfs:8333/nebulaloom') {
          bucketCreated = true;
          return new Response('', { status: 200 });
        }
        if (method === 'PUT' && !bucketCreated) {
          return new Response('<Code>NoSuchBucket</Code>', { status: 404 });
        }
        return new Response('ok', { status: 200 });
      },
    });

    await seaweedDriver.put('ws_1/demo.txt', Buffer.from('hello'), 'text/plain');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'PUT http://seaweedfs:8333/nebulaloom/cloud/ws_1/demo.txt',
      'PUT http://seaweedfs:8333/nebulaloom',
      'PUT http://seaweedfs:8333/nebulaloom/cloud/ws_1/demo.txt',
    ]);

    // 2. Tencent COS auto-detected virtual-host style + SigV4 presigned GET URL
    const cosDriver = new S3CompatibleStorageDriver({
      endpoint: 'https://cos.ap-hongkong.myqcloud.com',
      bucket: 'nebulaloom-1250000000',
      region: 'ap-hongkong',
      accessKeyId: 'AKID_TEST',
      secretAccessKey: 'SECRET_TEST',
      keyPrefix: 'cloud',
      publicEndpoint: 'https://cos.ap-hongkong.myqcloud.com',
    });

    const signedPut = cosDriver.buildSignedRequest('PUT', 'ws_1/file.pdf', Buffer.from('pdf'));
    expect(signedPut.url).toBe('https://nebulaloom-1250000000.cos.ap-hongkong.myqcloud.com/cloud/ws_1/file.pdf');
    expect(signedPut.headers.Authorization).toContain('AWS4-HMAC-SHA256');
    expect(signedPut.headers.Authorization).toContain('/ap-hongkong/s3/aws4_request');

    const presigned = cosDriver.getPresignedGetUrl('ws_1/file.pdf', 300);
    expect(presigned).toContain(
      'https://nebulaloom-1250000000.cos.ap-hongkong.myqcloud.com/cloud/ws_1/file.pdf?'
    );
    expect(presigned).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(presigned).toContain('X-Amz-Expires=300');
    expect(presigned).toContain('X-Amz-Signature=');
  });

  it('Exposes region metadata on /api/health, /api/regions directory, and 302 presigned S3 offload on /api/storage/files/:id', async () => {
    const prevRegion = process.env.NEBULALOOM_REGION;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    const prevDomain = process.env.NEBULALOOM_PUBLIC_DOMAIN;
    process.env.NEBULALOOM_REGION = 'ap-hongkong';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    process.env.NEBULALOOM_PUBLIC_DOMAIN = 'app.nebulaloom.com';

    try {
      const store = new Map<string, Buffer>();
      const s3Driver = new S3CompatibleStorageDriver({
        endpoint: 'https://cos.ap-hongkong.myqcloud.com',
        bucket: 'nebulaloom-1250000000',
        region: 'ap-hongkong',
        accessKeyId: 'AKID_TEST',
        secretAccessKey: 'SECRET_TEST',
        keyPrefix: 'cloud',
        publicEndpoint: 'https://cos.ap-hongkong.myqcloud.com',
        fetchFn: async (input, init) => {
          const url = String(input);
          if (init?.method === 'PUT') {
            store.set(url, Buffer.from(init.body as Uint8Array));
            return new Response('', { status: 200 });
          }
          const found = store.get(url);
          return found ? new Response(found, { status: 200 }) : new Response('nf', { status: 404 });
        },
      });

      const bundle = await createNebulaLoomServer({ storageDriver: s3Driver });
      servers.push(bundle);

      const healthRes = await bundle.app.request('/api/health');
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { region: string; storageDriver: string; instanceFingerprint: string };
      expect(health.region).toBe('ap-hongkong');
      expect(health.storageDriver).toBe('s3');
      expect(health.instanceFingerprint).not.toBe('610a8779bd40ab9081531561');

      const regionsRes = await bundle.app.request('/api/regions');
      expect(regionsRes.status).toBe(200);
      const regionsData = (await regionsRes.json()) as {
        currentRegion: string;
        regions: Array<{ id: string; endpoint: string }>;
      };
      expect(regionsData.currentRegion).toBe('ap-hongkong');
      expect(regionsData.regions[0]!.endpoint).toBe('https://app.nebulaloom.com');

      // Upload a blob -> verify /api/storage/files/:id returns 302 presigned redirect to COS/S3 edge!
      const upRes = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'global-video.mp4',
          mimeType: 'video/mp4',
          dataBase64: Buffer.from('sample-video-bytes').toString('base64'),
        }),
      });
      expect(upRes.status).toBe(201);
      const upData = (await upRes.json()) as { file: { id: string; signedPath: string } };

      const dlRes = await bundle.app.request(upData.file.signedPath);
      expect(dlRes.status).toBe(302);
      const loc = dlRes.headers.get('location') ?? '';
      expect(loc).toContain('https://nebulaloom-1250000000.cos.ap-hongkong.myqcloud.com/cloud/');
      expect(loc).toContain('X-Amz-Signature=');

      // `?proxy=1` falls back to app streaming when explicitly requested
      const proxyRes = await bundle.app.request(`${upData.file.signedPath}&proxy=1`);
      expect(proxyRes.status).toBe(200);
      expect(await proxyRes.text()).toBe('sample-video-bytes');
    } finally {
      if (prevRegion === undefined) delete process.env.NEBULALOOM_REGION;
      else process.env.NEBULALOOM_REGION = prevRegion;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      if (prevDomain === undefined) delete process.env.NEBULALOOM_PUBLIC_DOMAIN;
      else process.env.NEBULALOOM_PUBLIC_DOMAIN = prevDomain;
    }
  });
});
