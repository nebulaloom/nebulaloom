export const installerUrl = 'https://app.nebulaloom.com/downloads/nebulaloom-setup.mjs';
export function setupCommand(server: string) {
  const command = 'node nebulaloom-setup.mjs';
  try {
    const url = new URL(server);
    if (url.origin === server.replace(/\/$/, '') && /^[a-z0-9.-]+$/i.test(url.hostname) &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))) {
      return `${command} ${url.origin}`;
    }
  } catch { /* The installer will ask for the trusted site. */ }
  return command;
}
