import { describe, expect, it } from 'vitest';
import { formatBytes, formatTime } from '../src/player/format';

describe('formatTime', () => {
  it('formats minutes and hours, and handles invalid durations', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(5.9)).toBe('0:05');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(3599)).toBe('59:59');
    expect(formatTime(3661)).toBe('1:01:01');
    expect(formatTime(-3)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('--:--');
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe('--:--');
  });
});

describe('formatBytes', () => {
  it('formats bytes in Russian units', () => {
    expect(formatBytes(0)).toBe('0 Б');
    expect(formatBytes(512)).toBe('512 Б');
    expect(formatBytes(2048)).toBe('2.0 КБ');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 МБ');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 ГБ');
  });
});
