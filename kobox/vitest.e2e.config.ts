import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

// The e2e runs real members: their rTorrent build is placed once, first.
export default mergeConfig(
  base,
  defineConfig({ test: { globalSetup: ['test/e2e/support/rtorrentBuild.ts'] } }),
);
