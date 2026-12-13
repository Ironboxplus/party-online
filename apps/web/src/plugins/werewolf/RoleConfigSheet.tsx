// 一夜狼人杀身份池配置：通用 DeckConfigSheet + 一夜的角色表、3–10 人推荐预设与共享校验函数。
// 目标数量为「人数 + 3」（3 个进中央席）；草稿按自身对应人数校验（与服务端 update_role_config 一致），
// 人没到齐也能先保存其他人数的合法板子。
import {
  CENTER_SEAT_IDS,
  getRecommendedOneNightDeck,
  ONE_NIGHT_PRESETS,
  ROLE_DICTIONARY,
  V1_ROLE_IDS,
  validateDeckConfig,
  type RoleId,
} from '@online/shared';
import { useMemo } from 'react';
import { DeckConfigSheet, type DeckPreset, type DeckRoleOption } from '../../components/DeckConfigSheet';
import { oneNightSkillOf } from '../../lib/game-guides';
import { RoleToken } from './RoleToken';

const ROLE_OPTIONS: readonly DeckRoleOption<RoleId>[] = V1_ROLE_IDS.map((r) => ({
  id: r,
  name: ROLE_DICTIONARY[r].nameZh,
  campLabel: ROLE_DICTIONARY[r].teamNameZh,
  skill: oneNightSkillOf(r),
  maxCopies: ROLE_DICTIONARY[r].maxCopies,
  token: <RoleToken role={r} size={36} />,
}));

/** 中央席数量：身份总数 = 人数 + 3。 */
const CENTER_SEATS = CENTER_SEAT_IDS.length;

const PRESETS: readonly DeckPreset<RoleId>[] = [3, 4, 5, 6, 7, 8, 9, 10].flatMap((n) => {
  const roleIds = ONE_NIGHT_PRESETS[n];
  return roleIds ? [{ key: String(n), label: `${n} 人`, roleIds }] : [];
});

export interface RoleConfigSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deck: readonly RoleId[];
  /** 房间人数（3–10）。 */
  playerCount: number;
  isHost: boolean;
  busy: boolean;
  onSave: (roleIds: RoleId[]) => void;
}

export function RoleConfigSheet(p: RoleConfigSheetProps) {
  const recommended = useMemo(() => getRecommendedOneNightDeck(p.playerCount), [p.playerCount]);
  return (
    <DeckConfigSheet
      open={p.open}
      onOpenChange={p.onOpenChange}
      title="身份池配置"
      description={`${p.playerCount} 人局需要 ${p.playerCount + 3} 个身份：${p.playerCount} 个发给玩家，另外 3 个放进中央席。人没到齐时也可以先选好目标人数的板子。`}
      roles={ROLE_OPTIONS}
      presets={PRESETS}
      recommended={recommended}
      deck={p.deck}
      target={p.playerCount + 3}
      playersOf={(size) => size - CENTER_SEATS}
      validate={(draft) => validateDeckConfig(draft, draft.length - CENTER_SEATS)}
      isHost={p.isHost}
      busy={p.busy}
      onSave={p.onSave}
    />
  );
}
