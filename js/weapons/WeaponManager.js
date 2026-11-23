// 武器管理器 (自動鎖定、冷卻計時、投射物生成、超武進化檢測與傷害統計)

import { WEAPONS, PASSIVES, CHARGE, WEAPON_ASPECTS, rangeTradeoffMul, weaponRangeMul, weaponRangeTier, PIERCE_ALL } from '../config.js';
import { Projectile } from '../entities/Projectile.js';
import { drawHeldWeapon, HELD_MOUNTS, WEAPON_ART, WEAPON_PNG_CONFIG } from './WeaponArt.js';
import { sound } from '../audio.js';

// 同一隻敵人被同一個投射物再次命中的間隔 (秒)
const ORBIT_REHIT = 0.4;   // 環繞刀刃：每目標 DPS ≈ 單刀傷害 / 0.4
const SOCCER_REHIT = 0.5;  // 彈跳球：讓「彈跳次數」真的能轉成傷害
const SOCCER_LIFE = 2.5;   // 球的存活時間：命中兩次即消（_soccerHit），這只是「沒打中」的保險
                           // （舊版 8 秒 → 空彈的球會在畫面上累積十幾顆）

// 武器 id → 型態家族。8 把超武都掛在自己基礎武器的型態上（型態由出擊選單選擇，
// 存在存檔的 weaponAspects，鍵是 6 把基礎武器）。phase_blade 與 phase_storm 的
// 行為由苦無的型態決定 —— 先前引擎永遠讀 'kunai'，連帶讓「基隆苦無」把進化後的
// 幽靈手裏劍與相位風暴一起砍成 60% 傷害。
const ASPECT_FAMILY = {
  kunai: 'kunai', ghost_shuriken: 'kunai', phase_blade: 'kunai', phase_storm: 'kunai',
  guardian: 'guardian', eternal_domain: 'guardian', orbit_saw: 'guardian', singularity_ring: 'guardian',
  rocket: 'rocket', shark_torpedo: 'rocket',
  molotov: 'molotov', napalm_sea: 'molotov',
  lightning: 'lightning', plasma_storm: 'lightning',
  soccer: 'soccer', quantum_sphere: 'soccer',
  boomerang: 'boomerang', twin_storm: 'boomerang',
  railgun: 'railgun', annihilation_beam: 'railgun',
  frost_nova: 'frost_nova', absolute_zero: 'frost_nova',
  shotgun: 'shotgun', dragon_breath: 'shotgun',
  // 沒有型態的武器：指到不存在的家族 → stats 為空（不寫的話會退回 kunai 家族、吃到苦無的型態，
  // 例如選了基隆型態的人，爆彈槍也會變成扇形射擊）
  bolter: 'none', storm_bolter: 'none', chainsword: 'none', power_sword: 'none',
  lance: 'none', goddess_bracelet: 'none', torch: 'none', battle_axe: 'none',
};

export class WeaponManager {
  constructor(player) {
    this.shotCount = new Map(); // 各武器累計發數 (蓄能彈用)
    this.player = player;
    this.game = null;

    // 擁有的武器: Map<weaponId, { level, cooldownTimer, isEvo, totalDamage }>
    this.weapons = new Map();

    // 擁有的被動配件: Map<passiveId, { level }>
    this.passives = new Map();

    // 本局已經被超武「吃掉」的基礎武器／配方件。
    //
    // 為什麼需要這個紀錄：evolveWeapon 會把基礎武器從 weapons 刪掉，於是它又符合
    // 「新武器」卡的條件（!isEvo && !weapons.has(id)）。同一箱 5 張卡裡，第 1 張進化
    // 之後第 4 張就可能把剛吃掉的基礎武器當成新武器再送回來 —— 實測重現率約 1/6，
    // 玩家看到的是「進化完苦無又回到身上」而且白佔一個武器格。
    //
    // 放在 constructor：weaponManager 每局都重新 new（main.js 的 start()），
    // 所以不需要另外在局與局之間重置。同一局內只增不減是正確的 ——
    // 超武不會退化成基礎武器。
    this.absorbedByEvo = new Set();

    // 投射物集合
    this.projectiles = [];

    // 延遲射擊佇列：以遊戲時間倒數 (取代 setTimeout)。暫停/升級選卡時 update()
    // 不會執行 → 佇列自然凍結；重開新局時舊 manager 直接棄置，不會有殘留射擊。
    this.delayed = [];

    // 傭兵部隊與防禦砲塔獨立傷害統計
    this.mercTotalDamage = 0;
    this.turretTotalDamage = 0;

    // 混沌型態的飛盤發射冷卻：以遊戲時間倒數 (原本用 Date.now()，
    // 暫停或開升級卡時照樣在跑，回來就白送一發)
    this._sawEjectCd = 0;
    this._stormCd = 0;   // 永恆守護力場的擊退風暴冷卻（同樣以遊戲時間倒數）

    // 初始武器由角色決定（若無效則退回 kunai，避免角色開局無武器）
    const startW = player.character.startWeapon;
    this.addWeapon(WEAPONS[startW] ? startW : 'kunai');
  }

  addWeapon(weaponId) {
    if (this.weapons.has(weaponId)) return;
    const def = WEAPONS[weaponId];
    if (!def) return;

    this.weapons.set(weaponId, {
      id: weaponId,
      level: 1,
      cooldownTimer: 0,
      isEvo: !!def.isEvo,
      totalDamage: 0,
      // 手持外觀用：最後一次開火方向、後座與槍口火光的剩餘量 (0~1)
      aim: this.player.facing < 0 ? Math.PI : 0,
      recoil: 0,
      muzzle: 0,
    });
  }

  upgradeWeapon(weaponId) {
    const item = this.weapons.get(weaponId);
    if (!item) {
      this.addWeapon(weaponId);
      return;
    }

    const def = WEAPONS[weaponId];
    if (item.level < def.maxLevel) {
      item.level++;
    }
  }

  // 這件基礎武器／配方件能不能再以「新武器／新配件」的形式出現。
  // 已經被超武吃掉的不能再給 —— 見 constructor 的 absorbedByEvo 說明。
  skipsAsNewCard(id) {
    return this.absorbedByEvo.has(id);
  }

  evolveWeapon(baseWeaponId, evoWeaponId) {
    if (!this.weapons.has(baseWeaponId)) return;
    const old = this.weapons.get(baseWeaponId);

    // 彩鴿式雙武合成：配方是另一把武器 → 一併消耗，傷害加總繼承
    const baseDef = WEAPONS[baseWeaponId];
    const partnerId = baseDef ? baseDef.pairPassive : null;
    const partnerDef = partnerId ? WEAPONS[partnerId] : null;
    let partnerDmg = 0;
    if (partnerDef && !partnerDef.isEvo && this.weapons.has(partnerId)) {
      const partnerItem = this.weapons.get(partnerId);
      if (partnerItem) partnerDmg = partnerItem.totalDamage || 0;
      this.weapons.delete(partnerId);
    }

    // 記下這一局被吃掉的材料：不管是武器型配方件還是配件型配方件，
    // 都不能再從「新武器／新配件」卡回到玩家身上。
    this.absorbedByEvo.add(baseWeaponId);
    if (partnerId) this.absorbedByEvo.add(partnerId);

    // 替換為超武 (繼承主武器與副手武器之累計總傷害)
    this.weapons.delete(baseWeaponId);
    this.weapons.set(evoWeaponId, {
      id: evoWeaponId,
      level: 1,
      cooldownTimer: 0,
      isEvo: true,
      totalDamage: old.totalDamage + partnerDmg,
      aim: old.aim != null ? old.aim : (this.player.facing < 0 ? Math.PI : 0),
      recoil: 0,
      muzzle: 1,   // 進化瞬間讓槍口亮一下，作為「換手了」的視覺提示
    });

    sound.playEvoFanfare();
  }

  addOrUpgradePassive(passiveId) {
    const item = this.passives.get(passiveId);
    const def = PASSIVES[passiveId];
    if (!def) return;

    if (!item) {
      this.passives.set(passiveId, { id: passiveId, level: 1 });
    } else if (item.level < def.maxLevel) {
      item.level++;
    }

    this.applyPassives();
  }

  applyPassives() {
    const p = this.player;
    const meta = p.meta || { dmg: 0, hp: 0, speed: 0, magnet: 0, gold: 0, cdr: 0, crit: 0, critdmg: 0, armor: 0, exp: 0 };
    const run = p.runMuls || { speed: 1, magnet: 1 };
    // 傳奇特效的屬性加成（音速突進／引力漩渦）。這些在引擎裡是加到「最終倍率」上，
    // 與詞條／天賦（加在角色基礎值）語意不同 —— 混在一起會讓 50% 移速變成 +8%。
    const leg = p.legendary || { cdr: 0, speed: 0, magnet: 0 };

    // 唯一的「局外加成套用點」。計算語意是「重算」而不是「累加」：
    // 每次升級／買被動都會重跑這裡，所以任何加成只要寫成 += 就會被疊第二次或沖掉。
    //
    // 每一條 meta 欄位都是「永久層 + 局內層」相加：
    //   永久層 = player.meta（天賦＋裝備詞條），局內層 = player.blessing*（祝福、興奮劑）
    // 為什麼要分局內層：祝福是單局的，但這些欄位的總和必須每次重算 ——
    // 直接寫進總和欄位（例如 p.metaCrit += 0.15）會在升級時被這行重算歸零，
    // 祝福就等於沒選到（實測 crit_storm 選了之後 metaCrit 一直是 0）。
    const bl = p.blessing || {};
    p.legendaryEffects = this.game?.gearEffects || p.legendaryEffects || [];
    p.metaDmg = meta.dmg;
    p.metaCdr = meta.cdr;
    p.metaCrit = (meta.crit || 0) + (bl.crit || 0);
    p.metaCritDmg = (meta.critdmg || 0) + (bl.critDmg || 0);
    p.metaArmor = Math.min(0.5, meta.armor);   // 減傷上限 50%，防止堆滿免疫
    p.metaExp = (meta.exp || 0) + (bl.exp || 0);
    p.gearHp = meta.hp;

    p.damageMultiplier = 1.0 + (p.metaDmg || 0);          // 天賦／裝備的常駐傷害
    // 角色基礎移速 + 裝備詞條移速 + 傳奇特效移速。
    // baseSpeedMul 保持「不含單局加成」的語意，單局加成只反映在 speedMultiplier 上
    // （唯一寫入點就是這三行，其他地方不該再改它）。
    const baseSpeed = (p.charBaseSpeedMul ?? 1.0) + (meta.speed || 0) + (leg.speed || 0);
    const baseMagnet = (p.charBaseMagnet ?? 1.0) + (meta.magnet || 0) + (leg.magnet || 0);
    p.baseSpeedMul = baseSpeed;
    p.baseMagnet = baseMagnet;
    p.speedMultiplier = baseSpeed * (run.speed || 1);
    p.magnetMultiplier = baseMagnet * (run.magnet || 1);
    p.cdrMultiplier = 1.0;
    p.rangeMultiplier = 1.0;
    p.hpRegen = 0;
    const prevMaxHp = p.maxHp;
    p.maxHp = (p.charMaxHp ?? p.baseMaxHp ?? 100) + (p.gearHp || 0);
    p.hp = Math.min(p.maxHp, p.hp + Math.max(0, p.maxHp - prevMaxHp));

    let vestLevel = 0;
    for (const [id, data] of this.passives.entries()) {
      const def = PASSIVES[id];
      if (!def) continue;

      const lvl = data.level;
      switch (id) {
        case 'atk_scroll':
          this.player.damageMultiplier += def.valuePerLevel * lvl;
          break;
        case 'speed_shoes':
          this.player.speedMultiplier += def.valuePerLevel * lvl;
          break;
        case 'max_hp_vest':
          vestLevel = lvl;
          break;
        case 'magnet':
          this.player.magnetMultiplier += def.valuePerLevel * lvl;
          break;
        case 'cdr_battery':
          this.player.cdrMultiplier = Math.max(0.4, 1.0 - def.valuePerLevel * lvl);
          break;
        case 'range_fuel':
          this.player.rangeMultiplier += def.valuePerLevel * lvl;
          break;
      }
    }

    // 防彈護甲：生命上限 = 角色基礎 + 裝備 + 護甲被動。維持「角色基礎值往上加」
    // 的語意（企鵝 130 不會被覆寫回 100），升級瞬間把多出來的上限同步補進當前 HP。
    if (vestLevel > 0) {
      const prevMax = this.player.maxHp;
      const nextMax = (this.player.charMaxHp ?? this.player.baseMaxHp ?? 100)
        + (this.player.gearHp || 0)
        + PASSIVES.max_hp_vest.valuePerLevel * vestLevel;
      this.player.maxHp = nextMax;
      this.player.baseMaxHp = nextMax;
      this.player.hp = Math.min(nextMax, this.player.hp + Math.max(0, nextMax - prevMax));
      this.player.hpRegen = 1.2 * vestLevel;
    }
    // 守塔英雄的等級血量倍率（TDHero.heroLevelUp 累乘）：放在所有加法之後，重算時不會被洗掉
    if (this.player.heroHpMul) {
      const prev = this.player.maxHp;
      this.player.maxHp = Math.round(prev * this.player.heroHpMul);
      this.player.hp = Math.min(this.player.maxHp, this.player.hp + Math.max(0, this.player.maxHp - prev));
    }

    // 模式的武器輸出倍率 (守塔模式壓低玩家自身火力，讓砲塔成為主力)
    if (this.player.modeDmgMul !== undefined) {
      this.player.damageMultiplier *= this.player.modeDmgMul;
    }

    // 局內祝福效果乘數。15 個祝福各自用 blessingXxxMul 欄位，這裡集中套用；
    // 原本還有一個 blessingDmgMul 分支，但全 repo 沒有任何祝福會設定它（死讀取）。
    if (this.player.blessingCdrMul) {
      this.player.cdrMultiplier = Math.max(0.3, this.player.cdrMultiplier * this.player.blessingCdrMul);
    }
    // 出擊規則卡的冷卻倍率（貫穿彈頭 ×1.15、時間壓縮 ×0.8）
    if (this.player.runCardCdrMul) {
      this.player.cdrMultiplier = Math.max(0.3, this.player.cdrMultiplier * this.player.runCardCdrMul);
    }
    if (this.player.blessingAreaMul) {
      this.player.rangeMultiplier *= this.player.blessingAreaMul;
    }
    if (this.player.traitRangeMul) {
      this.player.rangeMultiplier *= this.player.traitRangeMul;
    }
    if (this.player.blessingMagnetMul) {
      this.player.magnetMultiplier *= this.player.blessingMagnetMul;
    }

    // 協同效果：彈幕風暴 (投射物冷卻 -20%)
    // 商人臨時增益必須在每次被動重算後重新套用。applyPassives 會把
    // cdrMultiplier / magnetMultiplier 從頭算，而買了「臨時過載晶片」之後
    // 只要再升一級就會被重置掉 —— 計時器還在跑，效果卻消失了。
    const buffs = this.game && this.game._tempBuffs;
    if (buffs && buffs.length > 0) {
      for (const b of buffs) {
        if (!b.reapply) continue;
        b.reapply(this.player);
      }
    }

    const syn = this.player.synergies;
    if (syn) {
      if (syn.projCdrMul) {
        this.player.cdrMultiplier = Math.max(0.3, this.player.cdrMultiplier * syn.projCdrMul);
      }
      if (syn.synCdrMul) {
        this.player.cdrMultiplier = Math.max(0.3, this.player.cdrMultiplier * syn.synCdrMul);
      }
      if (syn.synDmgMul) {
        this.player.damageMultiplier *= syn.synDmgMul;
      }
      if (syn.synRangeMul) {
        this.player.rangeMultiplier *= syn.synRangeMul;
      }
      if (syn.synSpeedMul) {
        this.player.speedMultiplier *= syn.synSpeedMul;
      }
      if (syn.synCrit) {
        this.player.metaCrit = (this.player.metaCrit || 0) + syn.synCrit;
      }
      if (syn.synRegen) {
        this.player.hpRegen = (this.player.hpRegen || 0) + syn.synRegen;
      }
    }
    if (this.player._altarCdrMul) {
      this.player.cdrMultiplier = Math.max(0.25, this.player.cdrMultiplier * this.player._altarCdrMul);
    }
    if (this.player._altarSpeedMul) {
      this.player.speedMultiplier *= this.player._altarSpeedMul;
    }

    // 局外裝備的冷卻縮減：被動算完後再乘 (被動是直接指派，不能相加)。
    // 詞條（metaCdr）與傳奇特效「極限超頻」（leg.cdr）同語意，一起算。
    const totalCdr = (this.player.metaCdr || 0) + (leg.cdr || 0);
    if (totalCdr > 0) {
      this.player.cdrMultiplier = Math.max(0.3, this.player.cdrMultiplier * (1 - totalCdr));
    }

    // 承受傷害 = 基礎層（角色特質 × 每日詞綴 × 關卡／難度規則）× 祝福的風險懲罰 × 協同減傷 × 祭壇契約。
    // 風險懲罰在這裡重算而不是在 applyBlessing 裡寫死：祝福是每局重新拿的，
    // 但這條公式會被升級、買被動、換祝福反覆重跑，寫死就會被沖掉或疊兩次。
    if (p.baseDamageTaken !== undefined) {
      p.damageTakenMul = p.baseDamageTaken
        * (p.blessingDamageRisk || 1)
        * (syn?.synDmgTakenMul || 1)
        * (p._altarDmgTakenMul || 1);
    } else {
      if (p._rawDamageTaken === undefined) p._rawDamageTaken = p.damageTakenMul;
      p.damageTakenMul = p._rawDamageTaken
        * (p.blessingDamageRisk || 1)
        * (syn?.synDmgTakenMul || 1)
        * (p._altarDmgTakenMul || 1);
    }

    // 角色特質的常駐加成 (例如兔兔「跑得越快打越痛」)
    this.player.character.passive?.(this.player);
  }

  // 目前這把武器吃的型態與數值表。型態的數字只放在 config.js 的
  // WEAPON_ASPECTS[*].stats，引擎不再各自硬寫第二份 —— 先前 18 個 stats 物件
  // 全部沒有讀者，而塔納托斯／阿基里斯／宙斯連鎖數等宣告的效果根本沒實作。
  aspectOf(weaponId) {
    const fam = ASPECT_FAMILY[weaponId] || 'kunai';
    const list = WEAPON_ASPECTS[fam] || [];
    const wanted = (this.player.weaponAspects && this.player.weaponAspects[fam]) || (list[0] && list[0].id);
    const entry = list.find((a) => a.id === wanted) || list[0] || null;
    return { fam, id: entry ? entry.id : null, stats: (entry && entry.stats) || {} };
  }

  // 這把武器「宣告」的穿透值 —— 穿透只有一個來源（config.js 的 WEAPONS[*].pierce /
  // pierceAll），所有 fire 方法都走這裡。先前是各方法自己讀 def.pierce、自己寫 9999、
  // 自己接 Array.isArray，於是「穿透能力有沒有區隔」完全取決於誰記得寫。
  //   pierceAll: true → 觸及即命中全部（範圍／光束／持續領域型：靠範圍而不是穿透吃群）
  //   pierce: 數字或等級陣列 → 線型武器的穿透次數（短射程低、長射程高）
  declaredPierce(def, level = 1) {
    if (!def) return 1;
    if (def.pierceAll) return PIERCE_ALL;
    const lv = Number(level) > 0 ? Number(level) : 1;
    const idx = Math.max(0, Math.min(lv, def.maxLevel || lv) - 1);
    const raw = def.pierce;
    if (Array.isArray(raw)) return raw[Math.min(idx, raw.length - 1)];
    return raw === undefined ? 1 : raw;
  }

  update(dt, enemies, particleSystem) {
    if (this._sawEjectCd > 0) this._sawEjectCd -= dt;
    if (this._stormCd > 0) this._stormCd -= dt;

    // 推進延遲射擊佇列 (倒數完才開火，吃暫停也吃遊戲結束)
    for (let i = this.delayed.length - 1; i >= 0; i--) {
      const d = this.delayed[i];
      d.t -= dt;
      if (d.t <= 0) {
        this.delayed.splice(i, 1);
        d.fn();
      }
    }

    // 移除已銷毀投射物
    this.projectiles = this.projectiles.filter((p) => !p.isDead);

    // 更新各武器冷卻與自動攻擊
    for (const [id, item] of this.weapons.entries()) {
      const def = WEAPONS[id];
      if (!def) continue;

      item.cooldownTimer -= dt;

      // 手持外觀的後座與槍口火光衰減（純視覺，不影響任何傷害路徑）。
      // 動作長度跟著這把武器的冷卻走（recoilDur，開火時設定）：重武器揮得慢、快槍不會動作沒做完就被重置
      if (item.recoil > 0) item.recoil = Math.max(0, item.recoil - dt / (item.recoilDur || 0.18));
      if (item.muzzle > 0) item.muzzle = Math.max(0, item.muzzle - dt * 14);   // 槍口火光約 70 毫秒
      // 瞄準平滑轉向：畫面上的角度 drawAim 追著實際瞄準 aim 轉（約 0.1 秒到位），換目標不再瞬間跳角度
      if (item.aim != null) {
        if (item.drawAim == null) item.drawAim = item.aim;
        const d = Math.atan2(Math.sin(item.aim - item.drawAim), Math.cos(item.aim - item.drawAim));
        item.drawAim += d * Math.min(1, dt * 20);
        // 主手換邊（帶遲滯）：瞄準接近正上/正下時維持原本那一手，避免左右來回閃
        const c = Math.cos(item.drawAim);
        if (c > 0.2) item.handSide = 1;
        else if (c < -0.2) item.handSide = -1;
        else if (!item.handSide) item.handSide = c >= 0 ? 1 : -1;
      }

      // 被封印精英鎖住的武器不攻擊（擊殺封印者才解封，見 main.js updateSeals）
      if (item.sealedBy) continue;
    }

    // ── 角色身軀與武器揮動聯動 ────────────────────────────────────
    // 追蹤主手/正處於開火/揮刀狀態的武器後座與動作強度，驅動角色身軀前傾與揮臂
    let maxRecoil = 0;
    let mainAim = null;
    let mainWeaponId = null;
    let slotIdx = 0;
    for (const [id, item] of this.weapons.entries()) {
      if (slotIdx === 0 || item.aim != null) {
        if (item.recoil > maxRecoil) {
          maxRecoil = item.recoil;
          mainAim = item.aim;
          mainWeaponId = id;
        }
      }
      slotIdx++;
    }
    if (this.player) {
      this.player.attackRecoil = maxRecoil;
      this.player.attackAim = mainAim;
      this.player.attackWeaponId = mainWeaponId;
    }

    // 檢查冷卻與自動攻擊
    for (const [id, item] of this.weapons.entries()) {
      const def = WEAPONS[id];
      if (!def || item.sealedBy) continue;

      // 檢查冷卻完畢
      if (item.cooldownTimer <= 0) {
        const fired = this.fireWeapon(id, item, def, enemies, particleSystem);

        // 重置冷卻時間 (套用玩家冷卻縮減 cdrMultiplier、角色特質 traitCdrMul 與型態的 cdMul)
        const baseCd = def.baseCooldown + (def.cooldownGrowth ? def.cooldownGrowth * (item.level - 1) : 0);
        const overload = this.player.overloadTimer > 0 ? 0.5 : 1;
        const traitCdr = this.player.traitCdrMul || 1;
        // 型態冷卻倍率：札格苦無 0.70 (射速 +30%)、赫斯提亞火箭 1.15 (冷卻 +15%)。
        // 這兩個數字先前都沒有任何讀者。
        const aspectCd = this.aspectOf(id).stats.cdMul || 1;
        item.cooldownTimer = Math.max(0.08, baseCd * this.player.cdrMultiplier * overload * traitCdr * aspectCd);
        // 苦無（冷卻 0.7）≈ 0.25 秒、鏈鋸劍（1.35）封頂 0.35 秒、快槍下限 0.12 秒
        item.recoilDur = Math.min(0.35, Math.max(0.12, item.cooldownTimer * 0.35));

        // 彈匣武器 (霰彈槍)：打完一匣進入換彈卡頓；沒目標沒開火就不扣彈
        if (def.magazine && fired !== false) {
          if (item.ammo == null) item.ammo = def.magazine;
          item.ammo--;
          if (item.ammo <= 0) {
            const lvl = Math.min(item.level, def.maxLevel) - 1;
            const reload = Array.isArray(def.reload) ? def.reload[lvl] : def.reload;
            item.ammo = def.magazine;
            item.reloadTime = Math.max(0.3, reload * this.player.cdrMultiplier);
            item.reloading = item.reloadTime;
            item.cooldownTimer = item.reloadTime;
            item.recoil = 1;   // 打完最後一發的槍身甩動，接著進入換彈
          }
        }
      }
      if (item.reloading > 0) item.reloading = Math.max(0, item.reloading - dt);
    }

    // 追蹤彈的目標死了就換離彈體最近的敵人（鎖定飛彈／幽靈手裏劍／鯊魚魚雷）
    for (const p of this.projectiles) {
      if (!p.homing || p.isDead || (p.target && !p.target.isDead)) continue;
      p.target = this.getClosestEnemy(enemies, p.x, p.y, 600);
    }

    // 重力環鋸／重力奇點環：環鋸運轉期間把附近的敵人往鋸環拉
    this.applyGravity(dt, enemies);

    // 更新現有投射物
    for (const p of this.projectiles) {
      p.update(dt, this.player, (rocketProj) => {
        // 火箭到期或碰撞爆炸回呼
        this.createExplosion(rocketProj, enemies, particleSystem);
      });
    }
  }

  // 投射物的出發點：主手武器從槍口／刃尖（與手持外觀同一套掛載點與 tipX），
  // 背在身上的武器從身體朝瞄準方向偏一點。延遲開火的閉包要在「真的射出那一刻」呼叫，玩家會移動。
  muzzle(id) {
    const p = this.player;
    const item = this.weapons.get(id);
    // 用「實際瞄準」而非畫面上還在轉的 drawAim：剛換到背後的目標時，子彈要從轉過去的那一側出，
    // 不能從舊方向的槍口飛出來再橫越身體
    const aim = item && item.aim;
    if (aim == null) return { x: p.x, y: p.y };
    const slot = [...this.weapons.keys()].indexOf(id);
    if (slot !== 0) return { x: p.x + Math.cos(aim) * 14, y: p.y + Math.sin(aim) * 14 };
    const m = HELD_MOUNTS[0];
    const tip = (WEAPON_PNG_CONFIG[id]?.tipX ?? WEAPON_ART[id]?.len ?? 20) * (m.scale || 1);
    const side = Math.cos(aim) >= 0 ? 1 : -1;
    return { x: p.x + side * m.dx + Math.cos(aim) * tip, y: p.y + m.dy + Math.sin(aim) * tip };
  }

  // 統一產生投射物。crit 必須由開火端顯式帶入 —— 延遲開火的閉包若回頭讀 this，
  // 期間別把武器開火會把旗標蓋掉，暴擊跳字與「連環爆裂」特效就會掛在錯的彈上。
  mkProjectile(options, crit = false) {
    if (this.player.legendaryEffects?.includes('pierce_all') && options.pierce !== undefined) {
      options.pierce = PIERCE_ALL;
    } else if (this.player.bonusPierce && options.pierce !== undefined && options.pierce < 900) {
      options.pierce += this.player.bonusPierce;
    }
    if (this.player.projSpeedMul && this.player.projSpeedMul !== 1) {
      if (options.vx) options.vx *= this.player.projSpeedMul;
      if (options.vy) options.vy *= this.player.projSpeedMul;
    }
    if (this.player.traitKnockbackMul && options.knockback) {
      options.knockback *= this.player.traitKnockbackMul;
    }
    const p = new Projectile(options);
    p.isCrit = crit;
    return p;
  }

  // 排入一發延遲開火 (秒)，由 update() 依遊戲時間觸發
  schedule(delay, fn) {
    this.delayed.push({ t: delay, fn });
  }

  fireWeapon(id, item, def, enemies, particleSystem) {
    // 環繞型武器沒有敵人也要維持旋轉
    if (enemies.length === 0 && id !== 'guardian' && id !== 'eternal_domain' &&
        id !== 'orbit_saw' && id !== 'singularity_ring') return false;

    // 覺醒：超武進化後仍可繼續升級（每級 +evoGrowth × 基礎傷害）。
    // 為什麼要這個：超武先前 `level` 永遠停在 1、也不會出現在升級卡裡 ——
    // 四把武器都進化完之後，升級卡就只剩「補血包」這個退路。
    const baseDmg = def.baseDamage
      + (def.damageGrowth ? def.damageGrowth * (item.level - 1) : 0)
      + (def.evoGrowth ? Math.round(def.baseDamage * def.evoGrowth * (item.level - 1)) : 0);
    // 幸運藥劑 (+25% 暴擊率) 與力量藥劑 (+40% 傷害) 在這裡讀計時器。
    // 兩者原本都只被倒數與畫光環，沒有任何傷害路徑讀取 —— 撿到等於沒撿。
    const crit = Math.random() < (this.player.critChance || 0) + (this.player.metaCrit || 0) +
      (this.player.luckPotionTimer > 0 ? 0.25 : 0) + (def.critBonus || 0);
    if (crit && this.player.ratSpeedTimer !== undefined) {
      this.player.ratSpeedTimer = 2.0;
    }
    const critMul = 2 + (this.player.metaCritDmg || 0);
    const potionDmgMul = this.player.atkPotionTimer > 0 ? 1.4 : 1;

    // 射程 ↔ 攻擊力 的反比規則（config.js 的 rangeTradeoffMul）—— **所有**武器都在這裡
    // 統一結算，而不是各武器自己算一份（先前只有霰彈槍有，其餘武器把射程拉長是純賺）。
    // 高能燃料（+15%/級）、烈焰之觸（範圍 +20%）、赫米斯型態（射程 +30%）都會依同一條
    // 規則把單發威力壓下來，換到的是覆蓋範圍 —— 「範圍」與「爆發」從此是同一條軸。
    // 用「比值」而非絕對值：等級造成的射程成長（守護輪盤 65→95、烈焰新星 110→165）
    // 不列入取捨，否則升級反而會讓武器變弱。
    const aspectStats = this.aspectOf(id).stats;
    const rangeMul = weaponRangeMul(aspectStats, this.player.rangeMultiplier);
    // 兩段相乘：① 這把武器「宣告的射程」決定的定位倍率（短射程 >1、長射程 <1）
    // ② 玩家把射程拉長之後的取捨。少了 ①，config 裡的 range 就只是註解。
    const rangeDamage = weaponRangeTier(def) * rangeTradeoffMul(rangeMul);

    const finalDamage = Math.round(
      baseDmg * this.player.damageMultiplier * (this.player.traitDmgMul || 1) * potionDmgMul
      * (crit ? critMul : 1) * (this.player.blessingBerserkerMul || 1) * rangeDamage
    );

    // 手持武器外觀：記下這一發瞄準的方向，並補上後座與槍口火光。
    // 方向以「最近的敵人」為準 —— 與各武器實際鎖定的目標一致，玩家看到的槍口
    // 永遠指著它正在打的東西（沒有敵人時維持上一個方向，不會亂轉）。
    const aimTarget = this.pickTarget(def, enemies);
    if (aimTarget) item.aim = Math.atan2(aimTarget.y - this.player.y, aimTarget.x - this.player.x);
    item.recoil = 1;
    item.muzzle = 1;

    switch (id) {
      case 'kunai':
      case 'ghost_shuriken':
      case 'phase_blade':
      case 'phase_storm':
      case 'lance':
        this.fireKunai(def, item, finalDamage, enemies, crit);
        break;

      case 'torch':
        this.fireMolotov(def, item, finalDamage, enemies, crit);
        break;

      case 'battle_axe':
        this.fireAxe(def, item, finalDamage, enemies, crit);
        break;

      case 'goddess_bracelet':
        this.fireBracelet(def, item, finalDamage, enemies, crit);
        break;

      case 'guardian':
      case 'eternal_domain':
      case 'orbit_saw':
      case 'singularity_ring':
        this.fireGuardian(def, item, finalDamage, crit);
        break;

      case 'rocket':
      case 'shark_torpedo':
        this.fireRocket(def, item, finalDamage, enemies, crit);
        break;

      case 'molotov':
      case 'napalm_sea':
        this.fireMolotov(def, item, finalDamage, enemies, crit);
        break;

      case 'lightning':
      case 'plasma_storm':
        this.fireLightning(def, item, finalDamage, enemies, particleSystem, crit);
        break;

      case 'boomerang':
      case 'twin_storm':
        this.fireBoomerang(def, item, finalDamage, enemies, crit);
        break;

      case 'railgun':
      case 'annihilation_beam':
        this.fireRailgun(def, item, finalDamage, enemies, particleSystem, crit);
        break;

      case 'soccer':
      case 'quantum_sphere':
        this.fireSoccer(def, item, finalDamage, enemies, crit);
        break;

      case 'frost_nova':
      case 'absolute_zero':
        this.fireFrostNova(def, item, finalDamage, enemies, particleSystem);
        break;

      case 'shotgun':
      case 'dragon_breath':
        return this.fireShotgun(def, item, finalDamage, enemies, crit);

      case 'bolter':
      case 'storm_bolter':
        this.fireBolter(def, item, finalDamage, enemies, crit);
        break;

      case 'chainsword':
      case 'power_sword':
        this.fireChainsword(def, item, finalDamage, enemies, crit, particleSystem);
        break;
    }
  }

  // 1. 苦無 / 幽靈手裏劍 (追蹤發射)
  // 蓄能：逐發計數 (不是逐輪)，每 charge.every 發回傳一次元素效果 (協同：元素融合可減少間隔)
  chargeFor(def) {
    if (!def.charge) return null;
    const n = (this.shotCount.get(def.id) || 0) + 1;
    this.shotCount.set(def.id, n);
    const interval = Math.max(1, def.charge.every - (this.player.synergies?.chargeReduction || 0));
    return n % interval === 0 ? def.charge.effect : null;
  }

  fireKunai(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;

    // 型態要跟著「這把武器自己的家族」而不是永遠讀 kunai：fireKunai 同時服務
    // phase_blade / ghost_shuriken / phase_storm，原本選了基隆苦無會讓進化後的
    // 幽靈手裏劍與相位風暴永久只打 60% 傷害 (扇形補償對 isEvo 不生效)。
    const { id: aspect, stats } = this.aspectOf(def.id);
    let finalCrit = crit;
    let finalDmg = damage;

    // 涅墨西斯型態：翻滾後 dashCritDur 秒內必暴 + 暴擊傷害倍率
    if (stats.dashCritDur && this.player.nemesisCritTimer > 0) {
      finalCrit = true;
      finalDmg = Math.round(damage * (stats.critDmgMul || 1.5));
    }

    const baseCount = def.isEvo ? 1 : def.projectiles[item.level - 1];
    const pierce = this.declaredPierce(def, item.level);
    const speed = def.speed * (stats.speedMul || 1);
    const rangeMul = this.player.rangeMultiplier * (stats.rangeMul || 1);

    for (let i = 0; i < baseCount; i++) {
      const charged = this.chargeFor(def);

      this.schedule(i * 0.07, () => {
        if (!target) return;
        // 相位風暴：飛刃從玩家周圍隨機的相位裂隙射出，而不是全部從手上出來
        let { x: ox, y: oy } = this.muzzle(def.id);
        if (def.riftRadius) {
          ox = this.player.x;
          oy = this.player.y;
          const ra = Math.random() * Math.PI * 2;
          ox += Math.cos(ra) * def.riftRadius;
          oy += Math.sin(ra) * def.riftRadius;
        }
        const dx = target.x - ox;
        const dy = target.y - oy;
        const dist = Math.hypot(dx, dy);
        if (dist === 0) return;

        // 基隆型態：每發扇形射出 fanCount 枚標記飛刀 (只有非超武吃這個扇形)
        const fanCount = (!def.isEvo && stats.fanCount) ? stats.fanCount : 1;
        for (let f = 0; f < fanCount; f++) {
          const spread = (i - (baseCount - 1) / 2) * 0.12 + (f - (fanCount - 1) / 2) * 0.18;
          const baseAngle = Math.atan2(dy, dx) + spread;

          this.projectiles.push(
            this.mkProjectile({
              type: def.projType || 'kunai',
              weaponId: def.id,
              x: ox,
              y: oy,
              vx: Math.cos(baseAngle) * speed,
              vy: Math.sin(baseAngle) * speed,
              // 扇形傷害補償只在「真的射出多發」時套用：先前條件寫成 aspect === 'chiron'
              // 而不管 fanCount，進化武器 (扇形被停用) 因此白吃 ×0.6 的永久減傷
              damage: fanCount > 1 ? Math.round(finalDmg * (stats.fanDamageMul || 1)) : finalDmg,
              radius: 7 * rangeMul,
              pierce: pierce,
              life: 2.2,
              isEvo: def.isEvo,
              charge: charged,
              knockback: 1.5,
              markOnHit: !!stats.markDamageBonus,
              markDur: stats.markDur || 5,
              markBonus: stats.markDamageBonus || 0,
              homing: def.homing || 0,
              target,
              phaseJump: def.phaseJump || 0,
              phaseJumps: def.phaseJumps || 0,
              afterimage: !!def.phaseJump,
              pierceRamp: def.pierceRamp || 0,
              pinStun: def.pinStun || 0,
            }, finalCrit)
          );
        }
        sound.playShoot(def.id === 'phase_blade' || def.id === 'phase_storm' ? 'phase_blade' : 'kunai', this.player.x);
      });
    }
  }

  // 2. 守護輪盤 / 永恆守護力場
  fireGuardian(def, item, damage, crit = false) {
    const fam = def.projType || 'guardian';
    const { stats } = this.aspectOf(def.id);
    if (def.forceField) {
      this.fireForceField(def, item, damage, stats, crit);
      return;
    }
    let count = (def.isEvo ? def.count : def.count[item.level - 1]) + (stats.extraBlades || 0);
    const radius = (def.isEvo ? def.radius : def.radius[item.level - 1]) * this.player.rangeMultiplier * (stats.radiusMul || 1);
    const spinSpeed = def.spinSpeed * (stats.spinSpeedMul || 1) * (this.player.blessingSpinMul || 1) * (this.player.synergies?.orbitSpeedMul || 1);

    // 混沌型態：定時向外發射一枚高速穿透飛刃。
    // 這裡必須放在「超武規格沒變就跳過重建」的早退之前，否則超武版本的輪盤
    // 永遠不會發射飛盤 (早退會直接 return)。
    if (stats.ejectRate && this._sawEjectCd <= 0) {
      this._sawEjectCd = stats.ejectRate;
      const randAngle = Math.random() * Math.PI * 2;
      this.projectiles.push(
        this.mkProjectile({
          type: 'saw',
          weaponId: def.id,
          x: this.player.x,
          y: this.player.y,
          vx: Math.cos(randAngle) * (stats.ejectSpeed || 360),
          vy: Math.sin(randAngle) * (stats.ejectSpeed || 360),
          damage: Math.round(damage * (stats.ejectDamageMul || 1.2)),
          radius: 14,
          pierce: stats.ejectPierce || 8,
          life: stats.ejectLife || 3.0,
          knockback: 3,
        }, crit)
      );
    }

    const alive = this.projectiles.filter((p) => p.type === fam && !p.isDead);
    if (def.isEvo && alive.length === count &&
        alive[0].damage === damage && Math.abs(alive[0].orbitRadius - radius) < 0.01) {
      return;
    }
    this.projectiles = this.projectiles.filter((p) => p.type !== fam);

    for (let i = 0; i < count; i++) {
      const angle = (i * 2 * Math.PI) / count;
      this.projectiles.push(
        this.mkProjectile({
          type: fam,
          weaponId: def.id,
          x: this.player.x,
          y: this.player.y,
          damage: damage,
          radius: 12 * this.player.rangeMultiplier,
          orbitAngle: angle,
          orbitRadius: radius,
          spinSpeed: spinSpeed,
          pierce: this.declaredPierce(def, item.level),
          life: def.duration,
          isEvo: def.isEvo,
          knockback: 4.5,
          rehit: ORBIT_REHIT,
          reflectBullets: !!stats.reflectBullets || !!def.blockBullets,
        }, crit)
      );
    }
  }

  // 永恆守護力場：跟著玩家的圓形領域，範圍內每 rehit 秒結算一次傷害，
  // 每 stormEvery 秒放一次向外的擊退風暴。守護輪盤的型態照樣生效：
  // 聖盾（半徑 +30%、消彈）、札格（跳傷更快、+1 刃 → 傷害 +15%）、混沌（飛盤在上面已處理）。
  fireForceField(def, item, damage, stats, crit) {
    const radius = def.radius * this.player.rangeMultiplier * (stats.radiusMul || 1);
    const dmg = Math.round(damage * (1 + 0.15 * (stats.extraBlades || 0)));
    const rehit = ORBIT_REHIT / (stats.spinSpeedMul || 1);
    let field = this.projectiles.find((p) => p.type === 'force_field' && p.weaponId === def.id && !p.isDead);
    if (!field) {
      field = this.mkProjectile({
        type: 'force_field', weaponId: def.id, x: this.player.x, y: this.player.y,
        damage: dmg, radius, pierce: this.declaredPierce(def, item.level), life: def.duration, isEvo: true,
        knockback: 1.5, rehit, reflectBullets: !!stats.reflectBullets || !!def.blockBullets, followPlayer: true,
      }, crit);
      this.projectiles.push(field);
    }
    field.damage = dmg;
    field.radius = radius;
    field.rehit = rehit;
    field.reflectBullets = !!stats.reflectBullets || !!def.blockBullets;

    // 擊退風暴：以遊戲時間倒數（update 扣 _stormCd，暫停時不會偷跑）
    if (this._stormCd <= 0) {
      this._stormCd = def.stormEvery;
      const px = this.player.x;
      const py = this.player.y;
      const enemies = this.game ? this.game.enemies : [];
      for (const e of enemies) {
        if (e.isDead) continue;
        if (Math.hypot(e.x - px, e.y - py) <= radius * 1.35 + e.radius) {
          e.takeDamage(dmg, 9, px, py, def.element || 'physical');
          this.recordDamage(def.id, dmg);
        }
      }
      if (this.game?.particles) {
        this.game.particles.createShockwave(px, py, radius * 1.35, '#ffd166');
      }
    }
  }

  // 3. 火箭 / 鯊魚核彈
  fireRocket(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;

    const { id: aspect, stats } = this.aspectOf(def.id);
    let count = def.isEvo ? def.count : def.count[item.level - 1];
    if (stats.clusterMul) count *= stats.clusterMul; // 埃里斯：蜂巢集群微型火箭

    let expRadius = (def.isEvo ? def.explosionRadius : def.explosionRadius[item.level - 1]) * this.player.rangeMultiplier * (this.player.synergies?.explosionRangeMul || 1) * (stats.blastRadiusMul || 1);

    for (let i = 0; i < count; i++) {
      const charged = this.chargeFor(def);
      this.schedule(i * (stats.delay || 0.15), () => {
        // 鎖定飛彈：每一發各自鎖一個目標（第一發鎖主目標，其餘分散索敵），
        // 發射時往外側偏一點，再靠 homing 轉回來 —— 看得出「鎖定、轉彎、追上」
        let lock = i === 0 ? target : this.getRandomEnemy(enemies);
        if (!lock || lock.isDead) lock = this.getClosestEnemy(enemies);
        if (!lock) return;
        const dx = lock.x - this.player.x;
        const dy = lock.y - this.player.y;
        const dist = Math.hypot(dx, dy);
        if (dist === 0) return;

        const spd = def.speed * (stats.speedMul || 1);
        const dmg = Math.round(damage * (stats.damageMul || 1));
        const side = (i % 2 === 0 ? 1 : -1) * (0.35 + Math.random() * 0.35);
        const a = Math.atan2(dy, dx) + side;

        this.projectiles.push(
          this.mkProjectile({
            type: 'rocket',
            weaponId: def.id,
            ...this.muzzle(def.id),
            vx: Math.cos(a) * spd,
            vy: Math.sin(a) * spd,
            damage: dmg,
            radius: stats.projRadius || 10,
            explosionRadius: expRadius,
            pierce: stats.pierce || 1,
            life: 2.5,                     // 追不到就在 2.5 秒後原地引爆
            homing: def.homing || 0,
            target: lock,
            swim: !!def.swim,
            isEvo: def.isEvo,
            charge: charged,
            aspect: aspect,
            lavaDuration: stats.lavaDuration,
            lavaRadius: stats.lavaRadius,
            lavaDamageMul: stats.lavaDamageMul,
          }, crit)
        );
        sound.playShoot('rocket', this.player.x);
      });
    }
  }

  // 4. 燃燒瓶 / 燃油煉獄
  fireMolotov(def, item, damage, enemies, crit = false) {
    const { id: aspect, stats } = this.aspectOf(def.id);
    const count = def.isEvo ? def.count : def.count[item.level - 1];
    const r = (def.isEvo ? def.radius : def.radius[item.level - 1]) * this.player.rangeMultiplier * (stats.radiusMul || 1);

    // 逐個丟出：每瓶間隔 throwGap 秒 (超武較密)，落點在丟出當下才挑
    const throwGap = def.isEvo ? 0.12 : 0.28;
    for (let i = 0; i < count; i++) this.schedule(i * throwGap, () => {
      const target = this.getRandomEnemy(enemies);
      const targetX = target ? target.x + (Math.random() * 40 - 20) : this.player.x + (Math.random() * 160 - 80);
      const targetY = target ? target.y + (Math.random() * 40 - 20) : this.player.y + (Math.random() * 160 - 80);

      sound.playShoot('molotov', this.player.x);   // 燃燒瓶原本沒有任何投擲音效（六種武器唯一的靜音）
      const from = this.muzzle(def.id);

      // 真的「投擲」：瓶子沿拋物線飛到落點（純視覺、不碰撞），落地摔碎才點燃火海。
      // 先前火海是開火當下直接出現在目標腳下，看不出是丟出去的瓶子。
      const dist = Math.hypot(targetX - this.player.x, targetY - this.player.y);
      const flight = Math.min(0.55, 0.28 + dist / 1400);
      this.projectiles.push(
        this.mkProjectile({
          type: def.flightType || 'bottle', weaponId: def.id, x: from.x, y: from.y,
          toX: targetX, toY: targetY, flight, arcHeight: 40 + dist * 0.15,
          damage, radius: 6, pierce: this.declaredPierce(def, item.level), life: flight, isEvo: def.isEvo, noCollide: true,
        }, crit)
      );

      this.schedule(flight, () => this.landMolotov(def, item, stats, damage, r, targetX, targetY, enemies, crit, from));
    });
  }

  // 旋轉戰斧（亞瑟專屬）：出手先偏 curve 弧度，再以 homing 轉回目標 → 弧線劈過去
  fireAxe(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;
    const n = def.count[item.level - 1];
    for (let i = 0; i < n; i++) this.schedule(i * 0.15, () => {
      const side = i % 2 === 0 ? 1 : -1;   // 多把時左右交替，像雙手輪流甩
      const a = Math.atan2(target.y - this.player.y, target.x - this.player.x) - side * def.curve;
      this.projectiles.push(this.mkProjectile({
        type: 'axe', weaponId: def.id, ...this.muzzle(def.id),
        vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
        damage, radius: 13 * this.player.rangeMultiplier, pierce: this.declaredPierce(def, item.level),
        life: def.range / def.speed + 0.3, homing: def.homing, target, knockback: 6,
      }, crit));
      sound.playShoot('chainsword', this.player.x);
    });
  }

  // 女神手環（騎士長矛的超武）：向四周放一圈追蹤光球
  fireBracelet(def, item, damage, enemies, crit = false) {
    const offset = Math.random() * Math.PI * 2;
    for (let i = 0; i < def.count; i++) {
      const a = offset + (i / def.count) * Math.PI * 2;
      this.projectiles.push(this.mkProjectile({
        type: 'holy_orb', weaponId: def.id, x: this.player.x, y: this.player.y,
        vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
        damage, radius: 10 * this.player.rangeMultiplier, pierce: this.declaredPierce(def, item.level),
        life: def.range / def.speed + 0.6, homing: def.homing, target: this.getRandomEnemy(enemies), isEvo: true, knockback: 2,   // 各追各的，不要全部擠向同一隻
      }, crit));
    }
    sound.playShoot('phase_blade', this.player.x);
  }

  // 燃燒瓶落地：玻璃碎裂 → 火海（燃油煉獄的火海會沿地面擴散）
  landMolotov(def, item, stats, damage, r, targetX, targetY, enemies, crit, from = null) {
    const ps = this.game?.particles;
    if (ps) {
      ps.createHitSpark(targetX, targetY, '#e9ecef');
      ps.createShockwave(targetX, targetY, r * 0.6, def.isEvo ? '#4cc9f0' : '#ff9f1c');
    }
    // 波塞頓型態：落地時激流爆破，強力擊退並減速
    if (stats.splashDamageMul) {
      sound.playExplosion(targetX);
      for (const e of enemies) {
        const d = Math.hypot(e.x - targetX, e.y - targetY);
        if (d <= r + 40) {
          const hitElem = def.element || 'fire';
          e.takeDamage(Math.round(damage * stats.splashDamageMul), stats.knockback || 18, targetX, targetY, hitElem);
          e.applySlow(stats.slowDur || 3.0);
          this.game?.triggerElementReaction?.(e, hitElem, e.lastDamageTaken || damage, def.id);
        }
      }
    }

    // 妖火火把：落地展開成一道垂直於投擲方向的火牆（fireWall 段），擋住一整條來路；
    // 燃燒瓶則是一灘圓形火海。兩者用的是同一種 fire_pool 實體。
    const wall = def.fireWall || 1;
    const dirA = from ? Math.atan2(targetY - from.y, targetX - from.x) : 0;
    const segR = wall > 1 ? r * 0.6 : r;
    for (let k = 0; k < wall; k++) {
      const off = (k - (wall - 1) / 2) * segR * 1.5;
      this.projectiles.push(
        this.mkProjectile({
          type: 'fire_pool',
          weaponId: def.id,
          x: targetX - Math.sin(dirA) * off,
          y: targetY + Math.cos(dirA) * off,
          damage: damage,
          radius: segR,
          pierce: this.declaredPierce(def, item.level),
          life: def.duration,
          isEvo: def.isEvo,
          knockback: 0.2,
          isSanctuary: !!stats.sanctuary,
          // 雅典娜型態的 dmgResist 先前**全 repo 沒有讀取端**（宣告了 25% 減傷但完全沒生效），
          // 這裡把值傳進火海實體，站在領域內時由 Player.takeDamage 套用
          sanctuaryResist: stats.dmgResist || 0,
          // 札格型態：火海跳頻 +30% (tickRateMul 0.70) —— 這個欄位先前沒有讀者
          tickInterval: 0.25 * (stats.tickRateMul || 1),
          healPerSec: stats.healPerSec || 0,
          // 燃油煉獄：火海從 spreadFrom 倍擴散到 spreadTo 倍（spreadTime 秒內）
          growFrom: def.spreadFrom || 0,
          growTo: def.spreadTo || 0,
          growTime: def.spreadTime || 0,
        }, crit)
      );
    }
  }

  // 5. 雷電矩陣 / 狂雷星暴
  // 雷電矩陣：落雷打在「不同的」敵人身上，相鄰落點之間拉起電網（3 點以上首尾相接成環），
  //   電網線段上的敵人吃 linkDamageMul 倍的傷害 —— 落點越多，網越密，名字裡的「矩陣」。
  // 狂雷星暴：中心一記巨雷，外圈等距落雷呈星形爆開，中心與每個外圈落點以電光射線相連。
  // 型態（宙斯連鎖／索爾眩暈／混沌牽引）對每一記落雷都照樣生效。
  fireLightning(def, item, damage, enemies, particleSystem, crit = false) {
    const { stats } = this.aspectOf(def.id);
    const strikes = def.isEvo ? def.strikes : def.strikes[item.level - 1];
    const finalDmg = Math.round(damage * (stats.damageMul || 1));
    const blastRadius = 45 * this.player.rangeMultiplier * (stats.radiusMul || 1);
    const linkDmg = Math.round(finalDmg * (def.linkDamageMul || 0.5));

    // 落點：{ enemy?, x, y }。有 enemy 的落點在落雷當下讀它的最新位置
    const nodes = [];
    if (def.starBurst) {
      const center = this.getRandomEnemy(enemies);
      if (!center) return;
      nodes.push({ enemy: center, big: true });
      const n = strikes - 1;
      const rot = Math.random() * Math.PI * 2;
      const R = def.starRadius * this.player.rangeMultiplier;
      for (let i = 0; i < n; i++) {
        const a = rot + (i * Math.PI * 2) / n;
        const x = center.x + Math.cos(a) * R;
        const y = center.y + Math.sin(a) * R;
        // 星芒點附近 110px 內有敵人就吸附過去（形狀仍是星形，但不會整排劈空地）
        const near = this.getClosestEnemy(enemies, x, y, 110);
        nodes.push(near && near !== center ? { enemy: near } : { x, y });
      }
    } else {
      // 從「還沒被劈過」的活敵人裡隨機挑，保證每一記落雷打在不同敵人身上
      const pool = enemies.filter((e) => !e.isDead);
      for (let i = 0; i < strikes && pool.length > 0; i++) {
        const k = Math.floor(Math.random() * pool.length);
        nodes.push({ enemy: pool[k] });
        pool[k] = pool[pool.length - 1];
        pool.pop();
      }
      if (nodes.length === 0) return;
    }

    const posOf = (n) => (n.enemy && !n.enemy.isDead ? { x: n.enemy.x, y: n.enemy.y } : { x: n.x ?? n.enemy.x, y: n.y ?? n.enemy.y });

    const strike = (node) => {
      const pt = posOf(node);
      node.x = pt.x; node.y = pt.y;   // 記住落點，連線用
      const R = node.big ? blastRadius * 1.5 : blastRadius;   // 星暴中心：巨雷範圍較大
      const dmg = finalDmg;
      sound.playLightning();
      if (particleSystem) particleSystem.createLightning(pt.x, pt.y, R, def.isEvo || !!stats.stunDur);
      let anchor = null;
      for (const enemy of enemies) {
        if (enemy.isDead) continue;
        const d = Math.hypot(enemy.x - pt.x, enemy.y - pt.y);
        if (d <= R + enemy.radius) {
          if (!anchor) anchor = enemy;
          const hitElem = def.element || 'shock';
          enemy.takeDamage(dmg, 2, pt.x, pt.y, hitElem);
          this.recordDamage(def.id, dmg);
          if (stats.stunDur) enemy.applyStun(stats.stunDur);
          if (particleSystem) particleSystem.createDamageText(enemy.x, enemy.y, dmg, true);
          this.game?.triggerElementReaction?.(enemy, hitElem, enemy.lastDamageTaken || dmg, def.id);
        }
      }
      // 宙斯型態：連鎖電弧（從落點上的敵人起跳）
      const chainFrom = node.enemy && !node.enemy.isDead ? node.enemy : anchor;
      if (stats.chainTargets && chainFrom && this.game?.chainShock) {
        this.game.chainShock(chainFrom, Math.round(dmg * (stats.chainDamageRatio || 0.7)), 'lightning', stats.chainTargets);
      }
      // 混沌型態：電磁脈衝把半徑內的敵人往落點牽引
      if (stats.pullRadius) {
        for (const e of enemies) {
          const ed = Math.hypot(e.x - pt.x, e.y - pt.y);
          if (ed > 10 && ed < stats.pullRadius) {
            e.x += ((pt.x - e.x) / ed) * (stats.pullStrength || 80);
            e.y += ((pt.y - e.y) / ed) * (stats.pullStrength || 80);
          }
        }
      }
    };

    // 兩個落點之間的電網：線段附近（線寬 + 敵人半徑）的敵人吃連線傷害
    const link = (a, b) => {
      if (particleSystem) particleSystem.createArc(a.x, a.y, b.x, b.y, def.isEvo ? '#c77dff' : '#ffe600');
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const len2 = vx * vx + vy * vy || 1;
      const w = def.linkWidth || 18;
      for (const e of enemies) {
        if (e.isDead) continue;
        const t = Math.max(0, Math.min(1, ((e.x - a.x) * vx + (e.y - a.y) * vy) / len2));
        const cx = a.x + vx * t;
        const cy = a.y + vy * t;
        if (Math.hypot(e.x - cx, e.y - cy) <= w + e.radius) {
          const hitElem = def.element || 'shock';
          e.takeDamage(linkDmg, 0.5, cx, cy, hitElem);
          this.recordDamage(def.id, linkDmg);
          this.game?.triggerElementReaction?.(e, hitElem, e.lastDamageTaken || linkDmg, def.id);
        }
      }
    };

    const gap = def.isEvo ? 0.12 : 0.3;   // 逐道劈下 (原本 0.12 秒看起來像同時落下)
    nodes.forEach((node, i) => {
      this.schedule(i * gap, () => {
        strike(node);
        if (def.starBurst) {
          if (i > 0) link(nodes[0], node);          // 星芒：中心 → 外圈
        } else if (i > 0) {
          link(nodes[i - 1], node);                   // 電網：前一個落點 → 這一個
          if (i === nodes.length - 1 && nodes.length >= 3) link(node, nodes[0]);   // 收成環
        }
      });
    });
  }

  // 6. 量子足球 / 量子星雲球
  // 迴力鏢：去程 outTime 秒後折返，去回都會切開路徑（靠 rehit 讓同一隻敵人被兩次命中）
  fireBoomerang(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;

    const { stats } = this.aspectOf(def.id);
    const lvl = Math.min(item.level, def.maxLevel) - 1;
    const outTime = (def.outTime && def.outTime[lvl]) || 0.38;
    const count = ((def.count && def.count[lvl]) || 1) + (stats.extraProjectiles || 0);
    const pierce = this.declaredPierce(def, item.level) + (stats.pierce || 0);
    const speed = def.speed * (stats.speedMul || 1);
    const dmg = Math.round(damage * (stats.damageMul || 1));
    const rehit = (def.rehit || 0.4) * (stats.rehitMul || 1);
    const baseAngle = Math.atan2(target.y - this.player.y, target.x - this.player.x);

    for (let i = 0; i < count; i++) {
      const a = baseAngle + (i - (count - 1) / 2) * 0.22;
      this.projectiles.push(
        this.mkProjectile({
          type: 'boomerang',
          weaponId: def.id,
          ...this.muzzle(def.id),
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed,
          damage: dmg,
          radius: 12,
          pierce,
          life: outTime * 2 + 1.4,   // 保險：就算沒接到也會自己消失
          isEvo: def.isEvo,
          knockback: 2,
          outTime,
          speed0: speed,
          rehit,
          burnOnHit: def.burnOnHit || 0,
        }, crit)
      );
    }
    sound.playShoot('boomerang', this.player.x);
  }

  // 軌道炮：開火當下就結算整條直線的傷害（不是飛行彈體），再補一個純視覺的光束實體
  fireRailgun(def, item, damage, enemies, particleSystem, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;

    const { stats } = this.aspectOf(def.id);
    const lvl = Math.min(item.level, def.maxLevel) - 1;
    const width = ((def.width && def.width[lvl]) || 30) * (stats.widthMul || 1);
    const range = def.range * (stats.rangeMul || 1) * this.player.rangeMultiplier;
    const lanes = (def.laneCount || 1) + (stats.laneCount || 0);
    const dmg = Math.round(damage * (stats.damageMul || 1));
    const baseAngle = Math.atan2(target.y - this.player.y, target.x - this.player.x);
    const hit = new Set();

    for (let i = 0; i < lanes; i++) {
      const a = baseAngle + (i - (lanes - 1) / 2) * 0.16;
      const ox = Math.cos(a);
      const oy = Math.sin(a);
      // 直線命中：把敵人投影到射線上，長度在射程內、垂直距離在線寬內就算命中
      for (const enemy of enemies) {
        if (enemy.isDead || hit.has(enemy)) continue;
        const rx = enemy.x - this.player.x;
        const ry = enemy.y - this.player.y;
        const along = rx * ox + ry * oy;
        if (along < 0 || along > range) continue;
        const perp = Math.abs(rx * oy - ry * ox);
        if (perp > width / 2 + enemy.radius) continue;

        hit.add(enemy);
        const hitElem = def.element || 'shock';
        enemy.takeDamage(dmg, 3, this.player.x, this.player.y, hitElem);
        this.recordDamage(def.id, dmg);
        if (def.burnOnHit || stats.burnOnHit) {
          enemy.applyBurn(def.burnOnHit || stats.burnOnHit, 2.5, def.id);
        }
        if (particleSystem) particleSystem.createDamageText(enemy.x, enemy.y, dmg, true);
        this.game?.triggerElementReaction?.(enemy, hitElem, enemy.lastDamageTaken || dmg, def.id);
      }

      // 視覺光束：不帶傷害，只負責畫出這條射線並淡出
      this.projectiles.push(
        this.mkProjectile({
          type: 'rail_beam',
          weaponId: def.id,
          x: this.player.x,
          y: this.player.y,
          vx: Math.cos(a),
          vy: Math.sin(a),
          damage: 0,
          radius: width / 2,
          beamRange: range,
          pierce: this.declaredPierce(def, item.level),
          life: 0.18,
          isEvo: def.isEvo,
          knockback: 0,
        }, crit)
      );
    }
    sound.playShoot('railgun', this.player.x);
  }

  fireSoccer(def, item, damage, enemies, crit = false) {
    const { id: aspect, stats } = this.aspectOf(def.id);
    const count = def.isEvo ? def.count : def.count[item.level - 1];
    const bounces = def.isEvo ? def.bounces : def.bounces[item.level - 1];
    const rad = 10 * this.player.rangeMultiplier * (stats.radiusMul || 1);

    // 開球：朝敵人踢出去（先前是亂數方向，常常一腳踢向沒有怪的地方）
    const kickAt = this.getClosestEnemy(enemies);
    const aim = kickAt ? Math.atan2(kickAt.y - this.player.y, kickAt.x - this.player.x) : Math.random() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      // 第一顆正中目標，其餘左右交錯張開（0, +0.18, -0.18, +0.36…），不會整排都擦邊而過
      const angle = aim + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.18;
      this.projectiles.push(
        this.mkProjectile({
          type: 'soccer',
          weaponId: def.id,
          x: this.player.x,
          y: this.player.y,
          vx: Math.cos(angle) * def.speed,
          vy: Math.sin(angle) * def.speed,
          damage: damage,
          radius: rad,
          bounces: bounces,
          soccerStages: bounces,   // 兩段球：這一發的爆發段數（不受牆壁反彈影響）
          pierce: this.declaredPierce(def, item.level),
          life: SOCCER_LIFE,
          isEvo: def.isEvo,
          knockback: 3.5,
          rehit: SOCCER_REHIT,
          charge: stats.freezeDur ? 'freeze' : this.chargeFor(def),
          aspect: aspect,
          freezeDur: stats.freezeDur,
          // 塔納托斯：每次命中傷害成長與第 N 次命中的虛空引爆 (先前 thanatosBounces
          // 只被寫入一次、從未遞增或讀取，整個型態等於不存在)
          thanatosBounces: 0,
          bounceGrowth: stats.bounceDmgGrowth || 0,
          implosionAt: stats.implosionAt || 0,
          implosionRadius: stats.implosionRadius || 0,
          implosionDamage: stats.implosionDamage || 0,
          // 量子星雲球：命中裂變出子球、拖著能量殘影
          maxSplitGen: def.splitGen || 0,
          afterimage: !!def.splitGen,
        }, crit)
      );
      sound.playShoot('soccer', this.player.x);
    }
  }

  // 冰霜新星：以玩家為中心的瞬發脈衝（跟軌道炮一樣開火當下就結算，沒有飛行彈體）
  fireFrostNova(def, item, damage, enemies, particleSystem) {
    const { stats } = this.aspectOf(def.id);
    const lvl = Math.min(item.level, def.maxLevel) - 1;
    const baseR = Array.isArray(def.radius) ? def.radius[lvl] : def.radius;
    const radius = baseR * this.player.rangeMultiplier * (stats.radiusMul || 1);
    const dmg = Math.round(damage * (stats.damageMul || 1));
    const freezeDur = def.freezeOnHit || stats.freezeDur || 0;
    const px = this.player.x;
    const py = this.player.y;

    if (particleSystem) {
      particleSystem.createShockwave(px, py, radius, def.isEvo ? '#e0fbff' : '#7fd8ff');
    }
    sound.playShoot('frost_nova', px);

    for (const enemy of enemies) {
      if (enemy.isDead) continue;
      const d = Math.hypot(enemy.x - px, enemy.y - py);
      if (d > radius + enemy.radius) continue;
      // 赫爾型態：已被減速／冰凍／眩暈的目標吃碎冰加成（判定在本次減速之前）
      const brittle = enemy.slowTimer > 0 || enemy.freezeTimer > 0 || enemy.stunTimer > 0;
      const hit = stats.shatterMul && brittle ? Math.round(dmg * stats.shatterMul) : dmg;
      const hitElem = def.element || 'frost';
      enemy.takeDamage(hit, stats.knockback || 1, px, py, hitElem);
      this.recordDamage(def.id, hit);
      enemy.applySlow(def.slowDur || 2);
      if (freezeDur) enemy.applyFreeze(freezeDur);
      if (particleSystem) particleSystem.createDamageText(enemy.x, enemy.y, hit, def.isEvo);
      this.game?.triggerElementReaction?.(enemy, hitElem, enemy.lastDamageTaken || hit, def.id);
    }
  }

  // 霰彈槍：朝最近敵人扇形噴出多顆短射程彈丸（射程 = 彈速 × 壽命）
  fireShotgun(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return false;

    const { stats } = this.aspectOf(def.id);
    const lvl = Math.min(item.level, def.maxLevel) - 1;
    const at = (v) => (Array.isArray(v) ? v[lvl] : v);
    const slug = !!stats.slugShot;   // 阿瑞斯型態：單發獨頭彈
    const count = slug ? 1 : at(def.pellets);
    const spread = def.spread * (stats.spreadMul || 1);
    const range = def.range * (stats.rangeMul || 1) * this.player.rangeMultiplier;
    // 射程取捨已由 fireWeapon 統一套用（見該處的說明），這裡只負責彈道。
    const dmg = slug ? Math.round(damage * (stats.slugDamageMul || 2.5)) : damage;
    const pierce = slug ? (stats.pierce || 3) : this.declaredPierce(def, item.level);
    const baseAngle = Math.atan2(target.y - this.player.y, target.x - this.player.x);

    for (let i = 0; i < count; i++) {
      // 彈丸平均分布在扇形內，再加一點抖動，避免每次都是同一把梳子
      const t = count > 1 ? i / (count - 1) - 0.5 : 0;
      const a = baseAngle + t * spread + (count > 1 ? (Math.random() - 0.5) * 0.08 : 0);
      const speed = def.speed * (0.92 + Math.random() * 0.16);
      this.projectiles.push(
        this.mkProjectile({
          type: 'pellet',
          weaponId: def.id,
          ...this.muzzle(def.id),
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed,
          damage: dmg,
          radius: slug ? 9 : 5,
          pierce,
          life: range / speed,
          isEvo: def.isEvo,
          knockback: slug ? 6 : 4,
          burnOnHit: def.burnOnHit || stats.burnOnHit || 0,
        }, crit)
      );
    }
    sound.playShoot('shotgun', this.player.x);
    return true;
  }

  // 火箭爆炸處理
  createExplosion(rocketProj, enemies, particleSystem) {
    if (rocketProj.hasExploded) return;
    rocketProj.hasExploded = true;
    rocketProj.isDead = true;

    sound.playExplosion(rocketProj.x);

    if (particleSystem) {
      particleSystem.createExplosion(rocketProj.x, rocketProj.y, rocketProj.explosionRadius, rocketProj.isEvo);
    }
    // 鯊魚核彈：核爆 —— 畫面震動 + 雙層衝擊波（內圈白熱、外圈蕈狀雲邊緣）
    if (rocketProj.swim) {
      if (this.game?.camera) this.game.camera.shake = Math.max(this.game.camera.shake || 0, 14);
      if (particleSystem) {
        particleSystem.createShockwave(rocketProj.x, rocketProj.y, rocketProj.explosionRadius * 0.55, '#ffffff');
        particleSystem.createShockwave(rocketProj.x, rocketProj.y, rocketProj.explosionRadius * 1.15, '#ffe066');
      }
    }

    // 範圍傷害
    for (const enemy of enemies) {
      const dist = Math.hypot(enemy.x - rocketProj.x, enemy.y - rocketProj.y);
      if (dist <= rocketProj.explosionRadius + enemy.radius) {
        const hitElem = rocketProj.element || 'toxic';
        enemy.takeDamage(rocketProj.damage, 5, rocketProj.x, rocketProj.y, hitElem);
        this.recordDamage(rocketProj.weaponId, rocketProj.damage);
        // 毒氣彈：爆炸範圍內全員中毒 (火箭的蓄能效果走爆炸，不走直接命中)
        if (rocketProj.charge === 'poison') {
          enemy.applyPoison(CHARGE.poison.duration, rocketProj.weaponId);
        }
        if (particleSystem) {
          particleSystem.createDamageText(enemy.x, enemy.y, rocketProj.damage, true);
        }
        this.game?.triggerElementReaction?.(enemy, hitElem, enemy.lastDamageTaken || rocketProj.damage, rocketProj.weaponId);
      }
    }

    // 爆炸波及破壞地圖木箱/油桶
    if (this.player.game && this.player.game.destructibles) {
      for (let i = this.player.game.destructibles.length - 1; i >= 0; i--) {
        const crate = this.player.game.destructibles[i];
        if (crate.isDead) continue;
        const dist = Math.hypot(crate.x - rocketProj.x, crate.y - rocketProj.y);
        if (dist <= rocketProj.explosionRadius + crate.radius) {
          const destroyed = crate.takeDamage(rocketProj.damage);
          if (particleSystem) {
            particleSystem.createDamageText(crate.x, crate.y, Math.round(rocketProj.damage), false);
          }
          if (destroyed) {
            crate.splinter(particleSystem);
            this.player.game.dropCrateLoot(crate.x, crate.y, crate.kind);
            this.player.game.destructibles.splice(i, 1);
          }
        }
      }
    }

    // 路西法型態：爆炸在地面留下熔岩坑 (秒數/半徑/傷害倍率都來自型態資料)
    if (rocketProj.lavaDuration) {
      this.projectiles.push(
        this.mkProjectile({
          type: 'fire_pool',
          weaponId: rocketProj.weaponId,
          x: rocketProj.x,
          y: rocketProj.y,
          damage: Math.round(rocketProj.damage * (rocketProj.lavaDamageMul || 0.4)),
          radius: rocketProj.lavaRadius || 55,
          pierce: PIERCE_ALL,   // 鯊魚核彈留下的火海：範圍型固定全中
          life: rocketProj.lavaDuration,
          knockback: 0.1,
        })
      );
    }
  }

  // 重力：以玩家為圓心、鋸環半徑為目標，把 pullRadius 內的雜兵每秒往內拉 pullSpeed。
  // 只拉到鋸環外緣（不會把怪直接塞進玩家身上），Boss 不受影響。
  applyGravity(dt, enemies) {
    this._gravity = null;
    for (const [id] of this.weapons) {
      const def = WEAPONS[id];
      if (!def || !def.pullSpeed) continue;
      let ring = -1;
      for (const p of this.projectiles) {
        if (p.weaponId === id && !p.isDead) {
          ring = p.orbitRadius;
          break;
        }
      }
      if (ring < 0) continue;
      const reach = ring + def.pullRadius * this.player.rangeMultiplier;
      const reach2 = reach * reach;
      const px = this.player.x;
      const py = this.player.y;
      const maxPull = def.pullSpeed * dt;
      for (const e of enemies) {
        if (e.isDead || e.isBoss) continue;
        const dx = px - e.x;
        const dy = py - e.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > reach2) continue;
        const stop = ring + e.radius * 0.5;
        if (d2 <= stop * stop) continue;
        const d = Math.sqrt(d2);
        const step = Math.min(d - stop, maxPull);
        e.x += (dx / d) * step;
        e.y += (dy / d) * step;
      }
      this._gravity = { ring, reach, isEvo: !!def.isEvo };
    }
  }

  recordDamage(weaponId, amount) {
    if (weaponId === 'merc') {
      this.mercTotalDamage += amount;
      return;
    }
    if (weaponId === 'turret' || weaponId === 'electric_grid' || weaponId === 'purifier' || weaponId === 'barricade') {
      // 四種設施都算進「設施傷害」：先前只特判 'turret'，電網與淨化裝置打出的
      // 傷害會在結算面板上整批消失
      this.turretTotalDamage += amount;
      return;
    }
    const item = this.weapons.get(weaponId);
    if (item) {
      item.totalDamage += amount;
    }
  }

  // 預設以玩家為中心；追蹤彈換目標時改用彈體位置與搜尋半徑
  // 瞄準規則（WEAPONS[id].targeting）：每把武器打不同的目標，不再全部擠向最近那一隻。
  //   nearest（預設）最近的 ／ strongest 射程內血量最高（精英、Boss 優先）／ densest 射程內最密集的怪群
  //   random 射程內隨機 ／ heading 朝玩家移動方向最近的那隻（沒有就退回最近）
  pickTarget(def, enemies) {
    const rule = def.targeting;
    if (!rule || rule === 'nearest') return this.getClosestEnemy(enemies);
    if (rule === 'random') return this.getRandomEnemy(enemies);
    const p = this.player;
    const R = (def.range || 600) * 1.1 * (p.rangeMultiplier || 1);
    const R2 = R * R;
    const inRange = this._inRangeBuf || (this._inRangeBuf = []);
    inRange.length = 0;
    for (const e of enemies) {
      if (e.isDead) continue;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      if (dx * dx + dy * dy <= R2) inRange.push(e);
    }
    if (!inRange.length) return this.getClosestEnemy(enemies);
    let best = null, bestScore = -Infinity;
    if (rule === 'strongest') {
      for (const e of inRange) { const sc = e.hp * (e.isBoss ? 3 : e.isElite ? 2 : 1); if (sc > bestScore) { bestScore = sc; best = e; } }
    } else if (rule === 'densest') {
      // ponytail: O(n²)，候選只取 60 隻；怪海時夠準，要更準再改用 main.js 的空間格
      const limit = Math.min(inRange.length, 60);
      for (let i = 0; i < limit; i++) {
        const e = inRange[i];
        let n = 0;
        for (const o of inRange) {
          const dx = o.x - e.x;
          const dy = o.y - e.y;
          if (dx * dx + dy * dy < 10000) n++;
        }
        if (n > bestScore) { bestScore = n; best = e; }
      }
    } else if (rule === 'heading') {
      const v = this.game?.input?.vector || { x: 0, y: 0 };
      const len = Math.hypot(v.x, v.y);
      const hx = len > 0.1 ? v.x / len : (p.facing || 1), hy = len > 0.1 ? v.y / len : 0;
      for (const e of inRange) {
        const dx = e.x - p.x, dy = e.y - p.y, d = Math.hypot(dx, dy) || 1;
        const sc = (dx * hx + dy * hy) / d - (d / R) * 0.3;
        if (sc > bestScore) { bestScore = sc; best = e; }
      }
      if (bestScore < 0) best = null;
    }
    return best || this.getClosestEnemy(enemies);
  }

  getClosestEnemy(enemies, fromX = this.player.x, fromY = this.player.y, maxDist = Infinity) {
    let closest = null;
    let minDist2 = maxDist === Infinity ? Infinity : maxDist * maxDist;
    for (const e of enemies) {
      if (e.isDead) continue; // 本幀剛死、還沒被清除的屍體不鎖定
      const dx = e.x - fromX;
      const dy = e.y - fromY;
      const d2 = dx * dx + dy * dy;
      if (d2 < minDist2) {
        minDist2 = d2;
        closest = e;
      }
    }
    return closest;
  }

  getRandomEnemy(enemies) {
    let alive = 0;
    for (const e of enemies) if (!e.isDead) alive++;
    if (alive === 0) return null;
    let pick = Math.floor(Math.random() * alive);
    for (const e of enemies) {
      if (e.isDead) continue;
      if (pick-- === 0) return e;
    }
    return null;
  }

  draw(ctx, camera) {
    // 重力井：鋸環外圍的吸積螺旋（奇點環多一顆黑洞核心）
    const gv = this._gravity;
    if (gv && this.player && !this.player.isDead) {
      const sx = this.player.x - camera.x;
      const sy = this.player.y - camera.y;
      const t = performance.now() * 0.001;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.strokeStyle = gv.isEvo ? 'rgba(255,214,10,0.35)' : 'rgba(199,125,255,0.3)';
      ctx.lineWidth = 2;
      for (let k = 0; k < 3; k++) {
        const r = gv.ring + ((t * 60 + k * (gv.reach - gv.ring) / 3) % (gv.reach - gv.ring));
        // 由外往內收縮的虛線環 = 「被吸進去」
        const rr = gv.reach - (r - gv.ring);
        ctx.setLineDash([10, 14]);
        ctx.lineDashOffset = -t * 40;
        ctx.globalAlpha = 0.25 + 0.6 * (1 - (rr - gv.ring) / (gv.reach - gv.ring));
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (gv.isEvo) {
        // 奇點：暗色吸積盤（比角色大，才不會被角色蓋住）+ 三條往內捲的金色旋臂
        const R = gv.ring * 1.35;
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.85;
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R);
        g.addColorStop(0, 'rgba(0,0,0,0.75)');
        g.addColorStop(0.6, 'rgba(30,0,60,0.45)');
        g.addColorStop(1, 'rgba(255,214,10,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, R, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,214,10,0.7)';
        ctx.lineWidth = 2.5;
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          for (let j = 0; j <= 16; j++) {
            const u = j / 16;
            const a = t * 2.4 + k * (Math.PI * 2 / 3) + u * 2.6;   // 越往內轉越多圈
            const r = R * (1 - u * 0.75);
            if (j === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
            else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          }
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    for (const p of this.projectiles) {
      p.draw(ctx, camera);
    }
  }

  // 手持武器：依 `HELD_MOUNTS` 的掛載點畫在角色身上。
  // main.js 會呼叫兩次（'back' 在 player.draw 之前、'front' 之後），讓背在身上的武器
  // 被角色擋住一部分，四把同時出現時也讀得出各自是什麼。武器欄上限 4。
  drawHeldWeapons(ctx, camera, layer = 'front') {
    const p = this.player;
    if (!p || p.isDead) return;
    const sx = p.x - camera.x;
    const sy = p.y - camera.y;
    const now = performance.now() * 0.001;
    let slot = 0;
    for (const [id, item] of this.weapons.entries()) {
      // slot 一定要跟著所有武器遞增（不能只算這一層），否則前後兩層會被塞到同一個掛載點
      const mount = HELD_MOUNTS[slot] || HELD_MOUNTS[HELD_MOUNTS.length - 1];
      slot++;
      if (mount.layer !== layer) continue;
      drawHeldWeapon(ctx, id, {
        x: sx,
        y: sy,
        aim: item.drawAim ?? item.aim,
        side: item.handSide,
        recoil: item.recoil || 0,
        muzzle: item.muzzle || 0,
        level: item.level,
        mount,
        facing: p.facing,
        time: now,
      });
    }

    // 換彈中：頭頂轉圈進度 + 「換彈」字樣 (霰彈槍打完一匣的卡頓)
    if (layer !== 'front') return;
    for (const item of this.weapons.values()) {
      if (!(item.reloading > 0) || !item.reloadTime) continue;
      const prog = 1 - item.reloading / item.reloadTime;
      // 高度 46 → 60：46 的時候這個環（半徑 9 → sy-55..sy-37）會壓在血條上方的
      // 屬性狀態圓點（sy-41..sy-35）上，兩個一起出現時糊成一團（實測截圖確認）。
      // 往上挪到 60 之後兩者完全分開：環 sy-69..sy-51、圓點 sy-41..sy-35。
      const cy = sy - 60;
      ctx.save();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.arc(sx, cy, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#ffb347';
      ctx.beginPath();
      ctx.arc(sx, cy, 9, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.strokeText('換彈', sx, cy - 11);
      ctx.fillStyle = '#ffb347';
      ctx.fillText('換彈', sx, cy - 11);
      ctx.restore();
      break;
    }
  }

  // 11. 帝國爆彈槍 / 神聖風暴爆彈槍 (高爆火箭穿甲彈)
  fireBolter(def, item, damage, enemies, crit = false) {
    const target = this.pickTarget(def, enemies);
    if (!target) return;

    const baseCount = Array.isArray(def.projectiles) ? def.projectiles[item.level - 1] : (def.projectiles || 1);
    const pierce = this.declaredPierce(def, item.level);
    const speed = def.speed || 760;
    const expR = Array.isArray(def.explosionRadius) ? def.explosionRadius[item.level - 1] : (def.explosionRadius || 50);

    const isStorm = def.id === 'storm_bolter';
    const interval = isStorm ? 0.05 : 0.08;

    for (let i = 0; i < baseCount; i++) {
      this.schedule(i * interval, () => {
        if (!target || target.isDead) return;
        const { x: ox, y: oy } = this.muzzle(def.id);
        const dx = target.x - ox;
        const dy = target.y - oy;
        const dist = Math.hypot(dx, dy);
        if (dist === 0) return;

        // 風暴爆彈槍雙聯微幅散射
        const spread = isStorm ? ((i % 2 === 0 ? -1 : 1) * 0.08 + (Math.random() - 0.5) * 0.05) : ((i - (baseCount - 1) / 2) * 0.06);
        const baseAngle = Math.atan2(dy, dx) + spread;

        item.aim = baseAngle;
        item.recoil = 1;
        item.muzzle = 1;

        sound.playShoot(isStorm ? 'storm_bolter' : 'bolter', ox);

        this.projectiles.push(
          this.mkProjectile({
            type: def.projType || 'bolter',
            shred: def.shred || null,   // 破甲：命中的敵人一段時間內受傷增加
            weaponId: def.id,
            x: ox,
            y: oy,
            vx: Math.cos(baseAngle) * speed,
            vy: Math.sin(baseAngle) * speed,
            damage: Math.round(damage),
            radius: isStorm ? 9 : 7,
            pierce: pierce,
            isCrit: crit,
            isEvo: !!def.isEvo,
            explosionRadius: expR,
            maxLife: 2.0,
            knockback: isStorm ? 16 : 11,
          })
        );
      });
    }
  }

  // 12. 咆哮鏈鋸劍 / 帝皇動力神劍
  fireChainsword(def, item, damage, enemies, crit = false, particleSystem = null) {
    const isPower = def.id === 'power_sword';
    const radius = isPower ? def.radius : def.radius[item.level - 1];
    const aim = item.aim != null ? item.aim : (this.player.facing < 0 ? Math.PI : 0);

    // 撕裂次數與打擊
    const hits = isPower ? 1 : def.hits[item.level - 1];
    const arc = isPower ? Math.PI * 2 : def.arc[item.level - 1];
    const hitDmg = Math.round(damage / (isPower ? 1 : Math.max(1, hits * 0.65)));

    sound.playShoot(isPower ? 'power_sword' : 'chainsword', this.player.x);

    for (let h = 0; h < hits; h++) {
      this.schedule(h * 0.07, () => {
        const px = this.player.x;
        const py = this.player.y;

        // 視覺特效：斬擊弧光與火花
        if (particleSystem) {
          particleSystem.createShockwave(px + Math.cos(aim) * (radius * 0.5), py + Math.sin(aim) * (radius * 0.5), radius * 0.6, isPower ? '#00f5ff' : '#ffb703');
        }

        // 判定範圍內敵兵
        for (const e of enemies) {
          if (e.isDead) continue;
          const ex = e.x - px;
          const ey = e.y - py;
          const d = Math.hypot(ex, ey);
          if (d > radius + e.radius) continue;

          if (!isPower) {
            // 扇形夾角判定
            const enemyAngle = Math.atan2(ey, ex);
            let diff = enemyAngle - aim;
            while (diff < -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;
            if (Math.abs(diff) > arc / 2) continue;
          }

          // 鏈鋸劍只給一點擊退：原本 10 會把怪推出自己 75~120 的攻擊半徑，後面幾段鋸齒全部落空
          // （tools/weapon-dps.mjs 量到 Lv5 貼身只有 167）；動力神劍有衝擊波補射程，維持 16
          const hitElem = def.element || 'physical';
          const died = e.takeDamage(hitDmg, isPower ? 16 : 2, px, py, hitElem);
          this.recordDamage(def.id, hitDmg);
          if (particleSystem) {
            particleSystem.createDamageText(e.x, e.y, hitDmg, crit || isPower, crit);
          }
          this.game?.triggerElementReaction?.(e, hitElem, e.lastDamageTaken || hitDmg, def.id);

          // 鏈鋸劍流血效果
          if (def.bleedDps && !died) {
            if (e.applyBleed) e.applyBleed(def.bleedDps, def.bleedDur || 3, def.id);
            else e.applyBurn(def.bleedDps, def.bleedDur || 3, def.id);
          }
        }
      });
    }

    // 帝皇動力神劍額外激發 2 道月牙型解離空間衝擊波
    if (isPower) {
      const waveDmg = Math.round(damage * ((def.shockwaveDmg || 85) / (def.baseDamage || 115)));
      [-0.18, 0.18].forEach((offset) => {
        const waveAngle = aim + offset;
        const sp = def.shockwaveSpeed || 520;
        this.projectiles.push(
          this.mkProjectile({
            type: 'power_wave',
            weaponId: def.id,
            x: this.player.x,
            y: this.player.y,
            vx: Math.cos(waveAngle) * sp,
            vy: Math.sin(waveAngle) * sp,
            damage: waveDmg,
            radius: 20,
            pierce: def.shockwavePierce || PIERCE_ALL,
            isCrit: crit,
            isEvo: true,
            maxLife: 1.4,
            knockback: 14,
          })
        );
      });
    }
  }
}
