// 源码守卫：界面源码不得出现扑克 / 卡牌类词汇、硬编码 IP，以及 JSX 中的英文界面文案。
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['../src/**/*.{ts,tsx,css}', '../index.html'], { query: '?raw', import: 'default', eager: true });
const files = Object.entries(sources).map(([path, text]) => ({ path, text }));

/** 以码位书写，保证本测试文件自身也不含这些字。 */
const FORBIDDEN = [String.fromCodePoint(0x724c), String.fromCodePoint(0x6251, 0x514b), String.fromCodePoint(0x5361, 0x6c60)];

function offending(pattern: RegExp | ((line: string) => boolean)): string[] {
  const hits: string[] = [];
  for (const f of files) {
    f.text.split(/\r?\n/).forEach((line, i) => {
      const bad = typeof pattern === 'function' ? pattern(line) : pattern.test(line);
      if (bad) hits.push(`${f.path}:${i + 1}: ${line.trim()}`);
    });
  }
  return hits;
}

describe('界面源码守卫', () => {
  it('扫描到了源码', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('不含扑克 / 卡牌类词汇（含注释）', () => {
    expect(offending((line) => FORBIDDEN.some((w) => line.includes(w)))).toEqual([]);
  });

  it('不硬编码 IP 地址', () => {
    expect(offending(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)).toEqual([]);
  });

  it('JSX 文本节点与无障碍属性不含英文', () => {
    const jsxText = />\s*[^<>{}();=\s][^<>{}();=]*[A-Za-z]{2,}[^<>{}();=]*</;
    const attr = /(?:aria-label|title|placeholder|alt)="[^"]*[A-Za-z]{2,}/;
    const tsx = files.filter((f) => f.path.endsWith('.tsx'));
    const hits = tsx.flatMap((f) =>
      f.text
        .split(/\r?\n/)
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => !line.trim().startsWith('//') && (jsxText.test(line) || attr.test(line)))
        .map(({ line, i }) => `${f.path}:${i + 1}: ${line.trim()}`),
    );
    expect(hits).toEqual([]);
  });
});
