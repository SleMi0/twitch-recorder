import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('manifest', () => {
  const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
  it('is MV3 for Chrome 116+', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe('116');
  });
  it('declares permissions and hosts', () => {
    expect(manifest.permissions).toEqual(expect.arrayContaining([
      'tabCapture', 'activeTab', 'offscreen', 'storage', 'unlimitedStorage', 'downloads',
    ]));
    expect(manifest.host_permissions).toEqual(expect.arrayContaining([
      'https://www.twitch.tv/*',
      'https://static-cdn.jtvnw.net/*',
      'https://cdn.7tv.app/*',
      'https://cdn.betterttv.net/*',
      'https://cdn.frankerfacez.com/*',
    ]));
  });
  it('wires entries', () => {
    expect(manifest.background).toEqual({ service_worker: 'background.js', type: 'module' });
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.content_scripts[0].matches).toEqual(['https://www.twitch.tv/*']);
    expect(manifest.content_scripts[0].js).toEqual(['content.js']);
  });
});
