import {
  getNebulaLoomRuntime,
  nebulaloomChannelPlugin,
  setNebulaLoomRuntime,
} from './channel.mjs';

export {
  getNebulaLoomRuntime,
  nebulaloomChannelPlugin,
  setNebulaLoomRuntime,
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
