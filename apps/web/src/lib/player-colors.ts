/**
 * 成员身份色：按服务端分配的 colorIndex 取色（前三色沿用定稿原型的琥珀 / 青 / 粉）。
 */
export interface PlayerTint {
  readonly color: string;
  readonly soft: string;
}

const PALETTE: readonly PlayerTint[] = [
  { color: '#e2a73e', soft: 'rgba(226,167,62,0.22)' },
  { color: '#3fb4cc', soft: 'rgba(63,180,204,0.22)' },
  { color: '#cf7fb4', soft: 'rgba(207,127,180,0.22)' },
  { color: '#7fcf7a', soft: 'rgba(127,207,122,0.22)' },
  { color: '#9a7fd1', soft: 'rgba(154,127,209,0.22)' },
  { color: '#e8604c', soft: 'rgba(232,96,76,0.22)' },
  { color: '#5b9fe0', soft: 'rgba(91,159,224,0.22)' },
  { color: '#d9c25a', soft: 'rgba(217,194,90,0.22)' },
];

export function tintOf(colorIndex: number | null | undefined): PlayerTint {
  const i = typeof colorIndex === 'number' && colorIndex >= 0 ? colorIndex % PALETTE.length : 0;
  return PALETTE[i] ?? PALETTE[0]!;
}

/** 昵称首字（按码位取，兼容表情与生僻字）。 */
export function initialOf(nickname: string | null | undefined): string {
  const first = Array.from((nickname ?? '').trim())[0];
  return first ?? '？';
}
