#!/usr/bin/env node
import { resolve } from 'node:path';
import { createNebulaLoomHub } from './hub.js';

async function main() {
  const host = process.env.NEBULALOOM_HUB_HOST ?? '127.0.0.1';
  const port = Number(process.env.NEBULALOOM_HUB_PORT ?? 3200);
  const dataDir =
    process.env.NEBULALOOM_HUB_DATA_DIR ??
    resolve(process.cwd(), '.nebulaloom-data/hub-pgdata');

  const hub = await createNebulaLoomHub({ dataDir });
  const running = await hub.listen({ host, port });

  console.log(`\n🌐 NebulaLoom Central Hub & Marketplace is running!`);
  console.log(`   Portal & API : ${running.url}`);
  console.log(`   Hub ID       : ${hub.hubId}`);
  console.log(`   Data Dir     : ${dataDir}\n`);

  const shutdown = async () => {
    await running.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('❌ Failed to start NebulaLoom Hub:', err);
  process.exit(1);
});
