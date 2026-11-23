// 局內動態戰術懸賞：生存者模式每隔一段時間發佈限時挑戰，
// 鼓勵玩家依據當前場面節奏臨機應變（衝連擊、無傷閃避、引爆元素反應或極速清怪），
// 達成後即時空投物資箱＋金幣＋本局永久屬性加成。
import { WEAPONS } from '../config.js';
import { DropItem } from '../entities/DropItem.js';
import { sound } from '../audio.js';

const FIRST_AT = 55;   // 第一筆懸賞出現時間（秒）
const EVERY = 85;      // 之後間隔（± JITTER）
const JITTER = 10;

function ensureMeta(p) {
  return (p.meta ||= { dmg: 0, hp: 0, speed: 0, magnet: 0, gold: 0, cdr: 0, crit: 0, critdmg: 0, armor: 0, exp: 0 });
}

function countWeaponElements(game) {
  const elems = new Set();
  const weapons = game.weaponManager && game.weaponManager.weapons;
  if (!weapons) return 0;
  for (const [id] of weapons) {
    const el = WEAPONS[id]?.element;
    if (el && el !== 'physical') elems.add(el);
  }
  return elems.size;
}

export const BOUNTY_TYPES = [
  {
    id: 'combo_rush',
    name: '狂熱連擊',
    icon: '🔥',
    color: '#ff9e00',
    duration: 18,
    target: (game) => Math.min(45, 25 + Math.floor((game.gameTime || 0) / 120) * 5),
    desc: (t) => `達成 ${t} 連擊`,
    rewardDesc: '物資箱 + 金幣 + 永久暴擊 +4%',
    progress: (game) => game.combo || 0,
    applyReward: (_game, p) => {
      p.blessing = p.blessing || { crit: 0, critDmg: 0, exp: 0 };
      p.blessing.crit = (p.blessing.crit || 0) + 0.04;
    },
  },
  {
    id: 'no_hit',
    name: '極限無傷',
    icon: '🛡️',
    color: '#00e5ff',
    duration: 12,
    target: () => 12,
    desc: (t) => `無傷存活 ${t} 秒`,
    rewardDesc: '物資箱 + 金幣 + 永久生命 +15 & 護盾 +25',
    progress: (_game, b) => Math.min(b.target, b.elapsed),
    failed: (game, b) => (game._damageTaken || 0) > b.startDmgTaken,
    applyReward: (_game, p) => {
      const m = ensureMeta(p);
      m.hp = (m.hp || 0) + 15;
      p.shield = (p.shield || 0) + 25;
      p.maxShield = Math.max(p.maxShield || 0, p.shield);
    },
  },
  {
    id: 'element_chain',
    name: '元素連鎖',
    icon: '⚡',
    color: '#c77dff',
    duration: 22,
    target: () => 6,
    eligible: (game) => countWeaponElements(game) >= 2,
    desc: (t) => `觸發 ${t} 次元素反應`,
    rewardDesc: '物資箱 + 金幣 + 永久全傷害 +6%',
    progress: (game, b) => (game._totalReactions || 0) - b.startReactions,
    applyReward: (_game, p) => {
      const m = ensureMeta(p);
      m.dmg = (m.dmg || 0) + 0.06;
    },
  },
  {
    id: 'slayer_spree',
    name: '極速獵殺',
    icon: '⚔️',
    color: '#ff4d6d',
    duration: 18,
    target: (game) => Math.min(55, 30 + Math.floor((game.gameTime || 0) / 120) * 5),
    desc: (t) => `限時擊殺 ${t} 隻敵人`,
    rewardDesc: '物資箱 + 金幣 + 永久冷卻 -4%',
    progress: (game, b) => (game.kills || 0) - b.startKills,
    applyReward: (_game, p) => {
      const m = ensureMeta(p);
      m.cdr = Math.min(0.45, (m.cdr || 0) + 0.04);
    },
  },
];

export function initBounty(game) {
  game.bounty = null;
  game._bountyNextAt = game.td ? Infinity : FIRST_AT;
}

export function startBounty(game, forcedId = null) {
  if (game.td) return null;
  let def = forcedId ? BOUNTY_TYPES.find((t) => t.id === forcedId) : null;
  if (!def) {
    const pool = BOUNTY_TYPES.filter((t) => !t.eligible || t.eligible(game));
    def = pool[Math.floor(Math.random() * pool.length)] || BOUNTY_TYPES[0];
  }
  const target = def.target(game);
  const b = {
    id: def.id,
    def,
    name: def.name,
    icon: def.icon,
    color: def.color,
    duration: def.duration,
    remaining: def.duration,
    elapsed: 0,
    target,
    cur: 0,
    startKills: game.kills || 0,
    startDmgTaken: game._damageTaken || 0,
    startReactions: game._totalReactions || 0,
  };
  game.bounty = b;
  game.ui?.say?.(`🎯 戰術懸賞【${def.name}】：${def.duration} 秒內${def.desc(target)} → ${def.rewardDesc}`, def.color, 3.6);
  return b;
}

function finishBounty(game, won) {
  const b = game.bounty;
  if (!b) return;
  const p = game.player;
  game.bounty = null;
  game._bountyNextAt = (game.gameTime || 0) + EVERY + (Math.random() * 2 - 1) * JITTER;

  if (won && p) {
    const goldMul = typeof game.goldMul === 'function' ? game.goldMul() : 1;
    const gold = Math.round((50 + (game.gameTime || 0) / 5) * goldMul);
    game.gold += gold;
    game.dropItems.push(new DropItem(p.x + 56, p.y, 'CHEST'));
    b.def.applyReward(game, p);
    game.weaponManager?.applyPassives?.();
    sound.playEvoFanfare();
    game.particles?.createShockwave?.(p.x, p.y, 190, b.color);
    game.ui?.say?.(`🏆 懸賞【${b.name}】達成！空投物資箱 +${gold} 🪙（${b.def.rewardDesc}）`, '#ffd166', 3.6);
  } else {
    game.ui?.say?.(`⌛ 懸賞【${b.name}】失敗`, '#ff6b6b', 2.2);
  }
}

export function updateBounty(game, dt) {
  if (game.td || !game.player || game.player.isDead) return;
  const b = game.bounty;
  if (!b) {
    if ((game.gameTime || 0) >= (game._bountyNextAt ?? Infinity) && !game.boss) {
      startBounty(game);
    }
    return;
  }

  b.elapsed += dt;
  b.remaining = Math.max(0, b.duration - b.elapsed);

  if (b.def.failed && b.def.failed(game, b)) {
    finishBounty(game, false);
    return;
  }

  b.cur = Math.max(0, b.def.progress(game, b));
  if (b.cur >= b.target) {
    finishBounty(game, true);
    return;
  }

  if (b.remaining <= 0) {
    finishBounty(game, false);
  }
}

export function drawBounty(game, ctx) {
  const b = game.bounty;
  if (!b || game.td) return;

  const x = 14;
  const y = 78;
  const w = 210;
  const h = 48;
  const ratio = Math.max(0, Math.min(1, b.cur / (b.target || 1)));
  const progressStr = b.id === 'no_hit'
    ? `${Math.min(b.target, b.cur).toFixed(1)}s / ${b.target}s`
    : `${Math.min(b.target, Math.floor(b.cur))} / ${b.target}`;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 10, 18, 0.84)';
  ctx.strokeStyle = b.color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 10);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 12px "Noto Sans TC", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = b.color;
  ctx.fillText(`${b.icon} ${b.name}`, x + 10, y + 14);

  ctx.textAlign = 'right';
  ctx.fillStyle = b.remaining <= 4 ? '#ff6b6b' : '#ffffff';
  ctx.font = '800 11px "Chakra Petch", system-ui, sans-serif';
  ctx.fillText(`${Math.ceil(b.remaining)}s`, x + w - 10, y + 14);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#d0dce8';
  ctx.font = '11px "Noto Sans TC", sans-serif';
  ctx.fillText(b.def.desc(b.target), x + 10, y + 30);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffd166';
  ctx.font = 'bold 11px "Chakra Petch", system-ui, sans-serif';
  ctx.fillText(progressStr, x + w - 10, y + 30);

  // 進度條
  const barX = x + 10;
  const barY = y + h - 7;
  const barW = w - 20;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(barX, barY, barW, 3);
  ctx.fillStyle = b.color;
  ctx.fillRect(barX, barY, barW * ratio, 3);
  ctx.restore();
}
