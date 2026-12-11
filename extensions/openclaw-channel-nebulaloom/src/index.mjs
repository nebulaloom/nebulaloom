import {
  getNebulaLoomRuntime,
  nebulaloomChannelPlugin,
  setNebulaLoomRuntime,
} from './channel.mjs';

export {
  AUTH_BACKOFF_BASE_MS,
  AUTH_BACKOFF_MAX_MS,
  NETWORK_BACKOFF_BASE_MS,
  NETWORK_BACKOFF_MAX_MS,
  buildStreamUrl,
  classifyOpenClawAuthFailure,
  computeReconnectDelayMs,
  downloadNebulaLoomAttachment,
  getNebulaLoomChannelStatus,
  getNebulaLoomRuntime,
  inferMediaKind,
  nebulaloomChannelPlugin,
  preflightOpenClawChannel,
  resolveAttachmentDownloadUrl,
  resolveDefaultInboundMediaDir,
  sendNebulaLoomMessage,
  setNebulaLoomRuntime,
  uploadNebulaLoomFile,
} from './channel.mjs';

export default {
  id: 'nebulaloom',
  name: 'NebulaLoom Channel',
  description: 'NebulaLoom DM & Group Bot Channel for OpenClaw',
  register(api) {
    if (api?.runtime) {
      setNebulaLoomRuntime(api.runtime);
    }
    api.registerChannel({ plugin: nebulaloomChannelPlugin });
  },
};
