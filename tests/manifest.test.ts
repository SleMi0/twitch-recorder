import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('manifest', () => {
  const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
  it('is MV3 for Chrome 120+', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe('120');
  });
  it('declares permissions and hosts', () => {
    expect(manifest.permissions).toEqual(expect.arrayContaining([
      'tabCapture', 'activeTab', 'offscreen', 'storage', 'unlimitedStorage', 'downloads', 'cookies', 'alarms',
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
  it('declares PNG icons for the extension and toolbar', () => {
    const icons: Record<string, string> = {
      '16': 'icons/icon16.png', '32': 'icons/icon32.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png',
    };
    expect(manifest.icons).toEqual(icons);
    expect(manifest.action.default_icon).toEqual(icons);
    for (const [size, path] of Object.entries(icons)) {
      const buf = readFileSync(`src/${path}`);
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(buf.readUInt32BE(16)).toBe(Number(size));
      expect(buf.readUInt32BE(20)).toBe(Number(size));
    }
  });
});
