// 怪物實體類別 (普通殭屍、突襲蝙蝠、生化巨漢、自爆蟲、噴吐者、衝刺獵犬、孵化胞囊、攻城巨像、Boss 暴君)

import { ENEMY_TYPES, ELITE_AFFIXES, CHARGE, ENEMY_ELEMENTS, LEVEL_ENEMY_ELEMENTS, elementOf, getElementMultiplier, ELEMENTS, VIEW } from '../config.js';
import { getSprite, blit, FRAMES, firstSpriteKey } from '../sprites.js';

// 狀態光暈烘焙：灼燒/中毒原本每隻每幀都重建一個徑向漸層，再填一個半徑 1.5 倍的
// 加色大圓 —— 後期滿場中燒時這是最貴的一段 (實測 250 隻：開啟 21fps / 關閉 48fps)。
// 改成依半徑烘一次到離屏畫布，之後每幀只剩一次 drawImage；動態明滅改用 globalAlpha
// 調變，色階比例照舊，外觀維持不變。
const GLOW_CACHE = new Map();

// 火星/毒氣泡同樣烘成小 sprite。原本每顆都要組一次 rgba() 字串給 fillStyle (字串解析)
// 再走 beginPath/arc/fill —— 250 隻 × 最多 8 顆 = 每幀兩千次，實測 fill 次數與 fps
// 幾乎完全負相關。顏色只有固定幾種、只有透明度在變，改用 globalAlpha 調變後外觀不變。
const SPARK_COLORS = ['rgb(255, 140, 40)', 'rgb(255, 170, 40)', 'rgb(255, 200, 40)',
                      'rgb(150, 255, 170)'];
const SPARK_R = 16;
const SPARKS = SPARK_COLORS.map((color) => {
  const cv = document.createElement('canvas');
  cv.width = SPARK_R * 2;
  cv.height = SPARK_R * 2;
  const x = cv.getContext('2d');
  x.fillStyle = color;
  x.beginPath();
  x.arc(SPARK_R, SPARK_R, SPARK_R, 0, Math.PI * 2);
  x.fill();
  return cv;
});

// 雜兵被打之後小血條顯示幾秒（精英常駐、Boss 用頂部 HUD）
const HP_BAR_SHOW = 1.5;

// 敵人小血條的預烘條圖。
//
// 為什麼要烘：小血條是「每隻受傷的怪、每幀」畫一次，滿場 250 隻時就是每幀
// 250×3 次 fill + 250 次 roundRect 路徑建構。血條只有 3 種顏色、寬度也只由
// radius 決定（全場只有個位數種），所以整條「底框 + 三種顏色的填色」可以先烘成
// 一張小畫布，繪製時每條只要 2 次 drawImage（底框全寬 + 依血量比例取填色前段）。
// 250 隻的場景因此少掉約 500 次路徑建構與填色，外觀與原本逐格畫的完全一致。
const HPBAR_CACHE = new Map();
const HPBAR_ROWS = ['#ff3b5c', '#ffc233', '#ffffff'];
const HPBAR_INSET = 1.5;          // 底框相對條身的出血

function hpBarSheet(w0, h) {
  const key = w0 | 0;
  let sheet = HPBAR_CACHE.get(key);
  if (sheet) return sheet;

  const pad = Math.ceil(HPBAR_INSET);
  const sw = key + pad * 2;
  const sh = h + pad * 2;
  const cv = document.createElement('canvas');
  cv.width = sw;
  cv.height = sh * HPBAR_ROWS.length + 2;
  const c = cv.getContext('2d');

  // 逐列：底框（不透明近黑）+ 條身。外框不透明是刻意的 —— 半透明黑疊在亮地板
  // 或霓虹 accent 上會整條失去邊界，敵人數一多就完全讀不出血量。
  HPBAR_ROWS.forEach((color, row) => {
    const oy = row * sh;
    c.fillStyle = 'rgba(4,6,12,0.92)';
    c.fillRect(0, oy, sw, sh);
    c.fillStyle = color;
    c.fillRect(pad, oy + pad, key, h);
  });

  sheet = { cv, sw, sh, pad, h, w: key };
  HPBAR_CACHE.set(key, sheet);
  return sheet;
}

// 以中心點與半徑貼上烘好的火星
function blitSpark(ctx, idx, cx, cy, r, alpha) {
  ctx.globalAlpha = alpha;
  ctx.drawImage(SPARKS[idx], cx - r, cy - r, r * 2, r * 2);
}

function statusGlow(kind, radius) {
  const r = Math.round(radius);
  const key = `${kind}${r}`;
  let glow = GLOW_CACHE.get(key);
  if (glow) return glow;

  const rad = r * (kind === 'burn' ? 1.5 : 1.4);
  const size = Math.max(2, Math.ceil(rad * 2));
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const x = cv.getContext('2d');
  const g = x.createRadialGradient(rad, rad, 0, rad, rad, rad);
  if (kind === 'burn') {
    // 烘焙時把 alpha 除以基準值 0.5，繪製時再乘回 globalAlpha，總和與原本一致
    g.addColorStop(0, 'rgba(255, 190, 60, 1)');
    g.addColorStop(0.55, 'rgba(255, 90, 0, 0.56)');
    g.addColorStop(1, 'rgba(180, 30, 0, 0)');
  } else {
    g.addColorStop(0, 'rgba(120, 255, 140, 1)');
    g.addColorStop(1, 'rgba(30, 160, 60, 0)');
  }
  x.fillStyle = g;
  x.fillRect(0, 0, size, size);

  glow = { cv, rad };
  GLOW_CACHE.set(key, glow);
  return glow;
}

export class Enemy {
  // scale: { hp, dmg, speed } — 關卡難度、時間成長與關卡規則合併後的係數
  constructor(typeKey, x, y, scale = {}) {
    const config = ENEMY_TYPES[typeKey] || ENEMY_TYPES.walker;
    this.typeKey = typeKey;
    this.skin = null; // Boss 關卡主題外觀 (生成後由 Spawner 依 def.skin 覆寫)
    this.name = config.name;
    this.maxHp = config.hp * (scale.hp || 1);
    this.hp = this.maxHp;
    this.speed = config.speed * (scale.speed || 1);
    this.damage = Math.round(config.damage * (scale.dmg || 1));
    this.radius = config.radius;
    this.color = config.color;
    this.exp = config.exp;
    this.isBoss = !!config.isBoss;

    // 攻擊屬性 (元素)。優先序：關卡主題覆寫 > 敵人自己的 element 欄位 > 全域對照表 > 物理。
    // scale.levelId / scale.elem 由 levels.js 的 enemyScale 帶進來（Spawner 與所有
    // 生成路徑共用同一份係數），所以「同一隻雜兵在冰封荒原與商業街不一樣」是資料驅動的。
    const lvOverride = (scale.levelId && LEVEL_ENEMY_ELEMENTS[scale.levelId]) || null;
    // elementOf() 對未知 key 會退回物理 —— 打錯字不會讓整隻怪變成 NaN 傷害。
    this.element = elementOf(
      (lvOverride && lvOverride[typeKey]) || config.element || ENEMY_ELEMENTS[typeKey] || 'physical'
    ).id;
    // 屬性壓力倍率：跟著時間成長（enemyScale().elem），決定 DoT 的絕對傷害。
    this.elementPotency = scale.elem || 1;
    // 外觀變異：一般怪隨機套一組烘焙好的尺寸變體，成群時不會看起來都一樣
    // (Boss 用關卡主題 skin，不套尺寸抖動)
    this.spriteVariant = this.isBoss ? 0 : Math.floor(Math.random() * 3);
    this.baseSpriteKey = this.spriteVariant > 0 ? this.typeKey + ':v' + this.spriteVariant : this.typeKey;
    this.explodes = !!config.explodes;
    this.splitInto = config.splitInto || null; // 孢子母體：死亡裂解
    this.splitCount = config.splitCount || 0;

    // ── 行為資料 (config.js 的 ENEMY_TYPES[key].ai) ──────────────
    // 原本 13 種敵人沒有任何一種帶行為資料，分派只有三條分支，其餘全是
    // 「直線逼近」換數字。現在每一種都有自己的 ai.kind 與參數。
    const ai = config.ai || {};
    this.ai = ai;
    this.animSpeed = ai.animSpeed || 8;        // 走動畫速度 (原為全體共用的 8)
    this.kbResist = ai.kbResist || 0;          // 擊退抗性 (重裝單位不會被推著走)
    this.wanderPhase = Math.random() * Math.PI * 2;
    this.orbitDir = Math.random() < 0.5 ? -1 : 1;  // 噴吐者繞行方向逐一隨機
    this.facingX = 0;                          // 面向 (盾衛正面判定、撲擊鎖定)
    this.facingY = 1;
    this.windupTimer = 0;                      // > 0 = 預警中 (可被玩家看見並反應)
    this.windupMax = 0;
    this.windupKind = null;                    // 'lunge' | 'slam' | 'shoot'
    this.windupDir = { x: 0, y: 0 };
    this.lungeTimer = ai.lunge ? Math.random() * ai.lunge.every : 0;
    this.lungeLeft = 0;
    this.lungeDir = { x: 0, y: 0 };
    this.slamTimer = ai.slam ? ai.slam.every * 0.6 : 0;
    this.fuseMax = ai.fuse || 0.8;             // 自爆引信長度 (原為引擎硬寫 0.8)
    this.ranged = config.ranged ? { ...config.ranged } : null; // 遠程噴吐怪
    // 遠程彈的屬性預設繼承這隻怪的近戰屬性（酸液噴吐者 = 毒），個別敵人可以用
    // ranged.element 覆寫。打到玩家時除了當下傷害，還會留下同屬性的持續傷害。
    if (this.ranged) this.ranged.element = elementOf(this.ranged.element || this.element).id;
    this.shootTimer = this.ranged ? Math.random() * this.ranged.cd : 0;
    this.hatchMinion = config.hatchMinion || null; // 增殖胞囊：定時孵化雜兵
    this.hatchInterval = config.hatchInterval || 0;
    this.hatchCount = config.hatchCount || 1;
    this.hatchTimer = this.hatchMinion ? this.hatchInterval * (0.6 + Math.random() * 0.4) : 0;
    this.healAura = config.healAura || null; // 屍群巫醫：群體回血
    this.healTimer = this.healAura ? this.healAura.every : 0;
    this.blink = config.blink || null;       // 虛空潛行者：瞬移貼近
    this.blinkTimer = this.blink ? Math.random() * this.blink.every : 0;
    this.mortar = config.mortar || null;     // 迫擊砲蟲：朝特工落點拋射，地面先出現預警圈
    this.mortarTimer = this.mortar ? this.mortar.every * (0.5 + Math.random() * 0.5) : 0;
    this.trail = config.trail || null;       // 焦油蛞蝓：沿路留下減速泥沼
    this.trailTimer = this.trail ? Math.random() * this.trail.every : 0;
    this.deathZone = config.deathZone || null; // 腐屍氣囊：死亡時留下毒池

    // 精英詞綴 (由 Spawner 隨機賦予；Boss 不會有)
    this.isElite = false;
    this.affixKey = null;
    this.eliteColor = null;
    this.damageTakenMul = config.damageTakenMul || 1; // 盾衛自帶減傷，裝甲詞綴再疊乘
    this.spriteScale = 1;    // 巨獸詞綴放大繪製用
    // 守塔模式的純視覺放大倍率（TowerDefense.spawn 設定；生存者模式維持 1）。
    // 只影響畫出來的大小，碰撞半徑、傷害、擊退都不動 —— 血條位置才需要跟著它走。
    this.tdDrawScale = 1;

    this.x = x;
    this.y = y;

    // 物理擊退向量
    this.kbX = 0;
    this.kbY = 0;

    // 動畫與受傷閃白
    this.flashTimer = 0;
    this.hpBarTimer = 0;   // 最近被打的秒數倒數：雜兵的小血條只在這段時間顯示（見 showHpBar）
    this.animTimer = Math.random() * 10;
    this.fuseTimer = 0; // 自爆倒數
    this.slowTimer = 0; // 極寒脈衝減速剩餘秒數 (遊戲時間倒數)
    this.burnTimer = 0; // 蓄能燃燒彈的灼燒剩餘秒數
    this.burnDps = 0;
    this.burnSource = null; // 灼燒傷害要記回原武器 (結算榜)
    this.freezeTimer = 0;   // 冰凍定身剩餘秒數 (Boss 不吃，改吃 slowTimer)
    this.stunTimer = 0;     // 眩暈剩餘秒數 (與冰凍分開，才畫得出不同的視覺)
    this.markTimer = 0;     // 基隆型態的追蹤印記剩餘秒數 (受傷加成)
    this.poisonTimer = 0;   // 中毒剩餘秒數
    this.elementAura = null;      // 附著中的前置元素（供元素反應連鎖消費）
    this.elementAuraTimer = 0;
    this._reactionCd = 0;         // 同目標反應冷卻，防止連發洗屏
    this.poisonStacks = 0;  // 中毒層數 (可疊，最多 CHARGE.poison.maxStacks)
    this.poisonSource = null;
    this.bleedTimer = 0;    // 鏈鋸劍流血剩餘秒數
    this.bleedDps = 0;
    this.bleedSource = null;
    this.isDead = false;
    this.lastDamageTaken = 0;  // 實際扣除的傷害 (供飄字/傷害榜顯示減傷後的數字)

    // Boss 專屬技能冷卻與移動風格
    if (this.isBoss) {
      this.moveStyle = config.moveStyle || null;
      this.chargeTimer = 0;
      this.isCharging = false;
      this.chargeDir = { x: 0, y: 0 };
      this.rushRebound = false;
      this.blinkTimer = 0;
      this.leapTimer = 0;
      this.leapState = 'idle'; // 'idle' | 'windup' | 'air'
      this.leapAirTimer = 0;
      this.leapAirDuration = 0.55;
      this.leapTarget = { x: 0, y: 0 };
      this.leapStart = { x: 0, y: 0 };
      this.leapWindupTimer = 0;
      this.orbitState = 'orbit'; // 'orbit' | 'dive'
      this.orbitTimer = 0;
      this.diveDir = { x: 0, y: 0 };
      this.skillTimer = 5;       // 離下一次專屬技能的時間
      this.behaviors = [];       // 由關卡 boss 定義帶入：'summon' / 'nova'
      this._lastSkill = null;    // 上一招 (避免連放同一招)
      this._bossStageSeen = 0;   // 已進入的狂暴階段 (0/1/2)
      this._enrageFlash = 0;     // 進階瞬間的紅光殘餘秒數
    }
  }

  // 賦予精英詞綴 (數值、外觀、受傷乘數一次到位)
  makeElite(affixKey) {
    const a = ELITE_AFFIXES[affixKey];
    if (!a) return;
    this.isElite = true;
    this.affixKey = affixKey;
    this.affixName = a.name;   // 顯示用 (原本只讀 color，玩家只能靠色調猜詞綴)
    this.eliteColor = a.color;
    this.maxHp = Math.round(this.maxHp * (a.hpMul || 1));
    this.hp = this.maxHp;
    this.speed *= a.speedMul || 1;
    this.damage = Math.round(this.damage * (a.damageMul || 1));
    this.radius = Math.round(this.radius * (a.radiusMul || 1));
    this.spriteScale = a.radiusMul || 1; // 巨獸體型跟著放大 (碰撞半徑同步)
    this.damageTakenMul *= a.damageTakenMul || 1;
    this.exp = Math.round(this.exp * (a.expMul || 1));
    if (this.ranged) {
      this.ranged.damage = Math.round(this.ranged.damage * (a.damageMul || 1));
      this.ranged.speed *= a.speedMul || 1;
    }
  }

  // target 是要追擊的對象：生存者模式為玩家，守塔模式的雜兵為基地核心 (兩者都有 x/y)
  // cb: { onExplode, onBossSkill, onShoot, onHatch, onHeal, onBlink, onMortar, onTrail }，缺的就當作沒有
  update(dt, target, cb = {}) {
    if (this.isDead) return;

    // 極寒減速倒數 (遊戲時間驅動：暫停/升級/開箱時同步凍結)
    if (this.slowTimer > 0) this.slowTimer = Math.max(0, this.slowTimer - dt);

    if (this.freezeTimer > 0) this.freezeTimer = Math.max(0, this.freezeTimer - dt);

    // 持續傷害：灼燒 (高傷短時、不疊層) 與中毒 (低傷長時、可疊層)
    // 兩者都不擊退、不觸發閃白，否則整片怪會狂閃
    let dot = 0;
    if (this.burnTimer > 0) {
      this.burnTimer -= dt;
      dot += this.burnDps * dt;
      cb.onBurn?.(this, this.burnDps * dt, this.burnSource);
    }
    if (this.poisonTimer > 0) {
      this.poisonTimer -= dt;
      const tick = CHARGE.poison.dps * (this.poisonMul || 1) * this.poisonStacks * dt;
      dot += tick;
      this._poisoned = true;
      cb.onBurn?.(this, tick, this.poisonSource);
      if (this.poisonTimer <= 0) {
        this.poisonStacks = 0;
        this._poisoned = false;
      }
    }
    if (this.bleedTimer > 0) {
      this.bleedTimer -= dt;
      const bTick = this.bleedDps * dt;
      dot += bTick;
      cb.onBurn?.(this, bTick, this.bleedSource);
    }
    if (dot > 0) {
      this.hp -= dot;
      if (this.hp <= 0) {
        this.hp = 0;
        this.isDead = true;
        return;
      }
    }

    if (this.markTimer > 0) this.markTimer -= dt;
    if (this.stunTimer > 0) this.stunTimer = Math.max(0, this.stunTimer - dt);
    if (this.elementAuraTimer > 0) {
      this.elementAuraTimer -= dt;
      if (this.elementAuraTimer <= 0) {
        this.elementAuraTimer = 0;
        this.elementAura = null;
      }
    }
    if (this._reactionCd > 0) this._reactionCd = Math.max(0, this._reactionCd - dt);

    this.animTimer += dt * this.animSpeed;   // 走動畫節奏逐種不同，不再全體同步
    if (this.flashTimer > 0) this.flashTimer -= dt;
    if (this.hpBarTimer > 0) this.hpBarTimer -= dt;

    // 計算朝向目標的向量 (用 sqrt 而非 Math.hypot：hypot 的溢位保護很貴，
    // 而這是每隻每幀都跑的最熱路徑)
    const dx = target.x - this.x;
    const dy = target.y - this.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    let moveX = 0;
    let moveY = 0;

    if (this.isBoss) {
      this.updateBoss(dt, dx, dy, dist, cb.onBossSkill, target, cb);
    } else if (this.ranged) {
      // 遠程怪邏輯：在射程外保持距離開火，太近則後撤；繞行方向逐隻隨機
      const desiredRange = this.ranged.range;
      const spd = this.speed * this.speedFactor();
      let nx = dist > 0.1 ? dx / dist : 0;
      let ny = dist > 0.1 ? dy / dist : 0;
      let aimDist = dist;
      if (this.path) {
        // 守塔路線上的遠程怪：一律沿路線前進（目標是路徑點，不能繞著它放風箏），
        // 而且只趕路不開火（經典守塔：怪不攻擊特工與砲塔）—— aimDist = 0 讓下方的射擊判定不成立
        moveX = nx * spd;
        moveY = ny * spd;
        aimDist = 0;
      } else if (dist > desiredRange) {
        moveX = nx * spd;
        moveY = ny * spd;
      } else if (dist < desiredRange * 0.45) {
        moveX = -nx * spd * 0.6;
        moveY = -ny * spd * 0.6;
      } else {
        moveX = -ny * spd * 0.25 * this.orbitDir;
        moveY = nx * spd * 0.25 * this.orbitDir;
      }
      this.facingX = nx;
      this.facingY = ny;

      // 射擊：先預警再發射 (原版冷卻一到當幀就開火，玩家完全無法預判)
      this.shootTimer += dt;
      if (this.windupTimer > 0 && this.windupKind === 'shoot') {
        this.windupTimer -= dt;
        if (this.windupTimer <= 0) {
          this.windupKind = null;
          this.fireRanged(aimDist, nx, ny, cb);
        }
      } else if (this.shootTimer >= this.ranged.cd) {
        this.shootTimer = 0;
        if (aimDist > 0 && aimDist <= desiredRange * 1.6 && this.freezeTimer <= 0 && this.stunTimer <= 0) {
          this.windupTimer = this.windupMax = this.ai.windup || 0.35;
          this.windupKind = 'shoot';
        }
      }
    } else {
      const m = this.moveMelee(dt, dx, dy, dist, target, cb);
      moveX = m.x;
      moveY = m.y;
    }

    // 自爆蟲邏輯：引信會隨距離增減。
    // 引信檢測距離放寬至 85px，更易讓玩家察覺引爆預警並帶心跳閃爍
    if (this.explodes) {
      if (dist < 85 && this.freezeTimer <= 0 && this.stunTimer <= 0) {
        this.fuseTimer += dt;
        if (Math.sin(this.fuseTimer * 22) > 0) this.flashTimer = 0.04;
      } else if (this.fuseTimer > 0) {
        this.fuseTimer = Math.max(0, this.fuseTimer - dt * 0.4);
      }
      if (this.fuseTimer >= this.fuseMax) {
        this.isDead = true;
        cb.onExplode?.(this);
      }
    }

    // 增殖胞囊邏輯：定時孵化雜兵 (孵化中的小小吞嚥動畫可從 animTimer 推得)
    if (this.hatchMinion && !this.isDead && this.freezeTimer <= 0 && this.stunTimer <= 0) {
      this.hatchTimer -= dt;
      if (this.hatchTimer <= 0) {
        this.hatchTimer = this.hatchInterval;
        cb.onHatch?.(this);
      }
    }

    const disabled = this.freezeTimer > 0 || this.stunTimer > 0;
    if (this.healAura && !disabled) {
      this.healTimer -= dt;
      if (this.healTimer <= 0) {
        this.healTimer = this.healAura.every;
        cb.onHeal?.(this);
      }
    }
    if (this.blink && !disabled) {
      this.blinkTimer += dt;
      if (this.blinkTimer >= this.blink.every && dist > this.blink.min) {
        this.blinkTimer = 0;
        const a = Math.random() * Math.PI * 2;
        cb.onBlink?.(this); // 起點特效
        this.x = target.x + Math.cos(a) * this.blink.dist;
        this.y = target.y + Math.sin(a) * this.blink.dist;
        cb.onBlink?.(this); // 落點特效
      }
    }

    if (this.mortar && !disabled) {
      this.mortarTimer -= dt;
      if (this.mortarTimer <= 0) {
        this.mortarTimer = this.mortar.every;
        cb.onMortar?.(this);
      }
    }
    if (this.trail && !disabled) {
      this.trailTimer -= dt;
      if (this.trailTimer <= 0) {
        this.trailTimer = this.trail.every;
        cb.onTrail?.(this);
      }
    }

    // 整合普通移動 + 擊退位移
    this.x += (moveX + this.kbX) * dt;
    this.y += (moveY + this.kbY) * dt;

    // 擊退力道衰減
    this.kbX *= Math.pow(0.05, dt);
    this.kbY *= Math.pow(0.05, dt);
  }

  // 遠程射擊 (從 update 抽出，讓預警與發射分離)
  fireRanged(dist, nx, ny, cb) {
    if (!cb.onShoot || dist <= 0 || dist > this.ranged.range * 1.6) return;
    // count > 1：扇形齊射 (狐妖的狐火三連)，spread 為相鄰兩發的夾角
    const count = this.ranged.count || 1;
    const base = Math.atan2(ny, nx);
    for (let i = 0; i < count; i++) {
      const a = base + (i - (count - 1) / 2) * (this.ranged.spread || 0);
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      cb.onShoot(this, {
        x: this.x + cx * (this.radius + 6),
        y: this.y + cy * (this.radius + 6),
        vx: cx * this.ranged.speed,
        vy: cy * this.ranged.speed,
        damage: this.ranged.damage,
        radius: this.ranged.radius,
        color: this.eliteColor || this.ranged.color,
        glow: this.eliteColor || this.ranged.color,
        // 屬性與壓力倍率一起帶到彈上：命中時 main.js 會把它交給 Player.takeDamage
        element: this.ranged.element || this.element,
        potency: this.elementPotency,
      });
    }
  }

  // 近戰移動：回傳「已乘上速度」的位移向量，由 update 統一積分。
  // 每種 ai.kind 一種轉向模型，並在這裡處理可預警的撲擊與踏地。
  moveMelee(dt, dx, dy, dist, target, cb) {
    const ai = this.ai || {};
    const kind = ai.kind || 'plod';
    const nx = dist > 0.1 ? dx / dist : 0;
    const ny = dist > 0.1 ? dy / dist : 0;
    let speedMul = 1;
    let mx = nx;
    let my = ny;

    // ── 撲擊 (lunge)：狂奔感染者 / 嗜血獵犬 ─────────────────────
    // 舊版是「冷卻一到直接 ×3.2~3.4 速度」，唯一的視覺還畫在爆發之後，玩家零反應窗。
    // 新版拆成 預警(減速、畫出方向扇形) → 鎖定方向突進 → 收尾。
    const lunge = ai.lunge;
    if (lunge) {
      if (this.lungeLeft > 0) {
        this.lungeLeft -= dt;
        this.facingX = this.lungeDir.x;
        this.facingY = this.lungeDir.y;
        const burst = this.speed * this.speedFactor() * lunge.mul;
        return { x: this.lungeDir.x * burst, y: this.lungeDir.y * burst };
      }
      if (this.windupKind === 'lunge') {
        this.windupTimer -= dt;
        this.facingX = this.windupDir.x;
        this.facingY = this.windupDir.y;
        if (this.windupTimer <= 0) {
          this.windupKind = null;
          this.lungeLeft = lunge.dur;
          this.lungeDir = { x: this.windupDir.x, y: this.windupDir.y };
        }
      } else {
        this.lungeTimer += dt;
        if (this.lungeTimer >= lunge.every && dist < 460) {
          this.lungeTimer = 0;
          this.windupTimer = this.windupMax = lunge.windup;
          this.windupKind = 'lunge';
          this.windupDir = { x: nx, y: ny };
        }
      }
    }

    // ── 踏地 (slam)：攻城巨像 ─────────────────────────────────
    const slam = ai.slam;
    if (slam) {
      if (this.windupKind === 'slam') {
        this.windupTimer -= dt;
        speedMul = 0.08;
        if (this.windupTimer <= 0) {
          this.windupKind = null;
          cb.onSlam?.(this, slam);
        }
      } else if (this.lungeLeft <= 0) {
        this.slamTimer += dt;
        if (this.slamTimer >= slam.every && dist < slam.radius * 0.85) {
          this.slamTimer = 0;
          this.windupTimer = this.windupMax = slam.windup;
          this.windupKind = 'slam';
        }
      }
    }

    // 預警中：明顯減速 (玩家看得到「牠要動作了」)
    if (this.windupKind === 'lunge') speedMul = 0.2;
    if (this.windupKind === 'shoot') speedMul = 0.3;

    // ── 轉向模型 ─────────────────────────────────────────────
    if (kind === 'weave') {
      // 狂暴突襲蝠：垂直於接近方向的編織擺動 + 速度忽快忽慢 (難瞄、難預測)
      const w = Math.sin(this.animTimer * (ai.weaveFreq || 3.6) * 0.5 + this.wanderPhase) * ((ai.weaveAmp || 46) / 90);
      mx = nx - ny * w;
      my = ny + nx * w;
      speedMul *= 1 + Math.sin(this.animTimer * (ai.hoverFreq || 2.4)) * (ai.hoverAmp || 0.4);
    } else if (kind === 'shamble') {
      // 喪屍步兵 / 孢子母體：慢速蛇行，成群時像一整片搖晃過來
      const w = Math.sin(this.animTimer * 1.1 + this.wanderPhase) * (ai.wander || 0.3);
      mx = nx - ny * w;
      my = ny + nx * w;
    } else if (kind === 'swarm') {
      // 孢子幼體：瘋狂抖動 + 速度脈動
      const j = ai.jitter || 0.8;
      const s = Math.sin(this.animTimer * 4.2 + this.wanderPhase) * j;
      mx = nx - ny * s;
      my = ny + nx * s;
      speedMul *= 0.9 + (Math.sin(this.animTimer * 6 + this.wanderPhase) * 0.5 + 0.5) * 0.3;
    } else if (kind === 'flank' && !this.path) {   // 守塔路線上的獵犬不繞圈，直接沿路走
      // 嗜血獵犬：保持在 standoff 半徑上側繞，再發起撲咬 (與狂奔感染者直衝區隔)
      const standoff = ai.standoff || 190;
      const err = Math.max(-1.2, Math.min(1.2, (dist - standoff) / standoff));
      const tang = this.orbitDir;
      mx = nx * err - ny * tang * 0.9;
      my = ny * err + nx * tang * 0.9;
    } else if (kind === 'rooted') {
      speedMul *= 0.5;   // 增殖胞囊幾乎不移動
    }
    // plod / shield / kite / suicide 走直進，差別在數值與抗性

    const ml = Math.sqrt(mx * mx + my * my);
    if (ml > 0.0001) {
      mx /= ml;
      my /= ml;
    }

    // 接觸距離內不再往內擠：怪會「圍住」目標而不是全部疊在目標身上。
    // 沒有這一條，分離力永遠打不贏逼近速度 (實測 96 隻怪：推力 30px/s 對上
    // 逼近 90~175px/s，坍塌比例只從 14.1% 降到 13.9%)，因為所有怪的目標
    // 都是同一個點。改成只保留切線分量後，怪群自然圍成一圈。
    const contactD = this.radius + (target && target.radius ? target.radius : 0);
    if (dist < contactD * 1.08 && dist > 0.001) {
      const radial = mx * nx + my * ny;      // 朝目標的分量
      if (radial > 0) {
        mx -= nx * radial;                   // 扣掉朝內分量，只留切線
        my -= ny * radial;
        const sl = Math.sqrt(mx * mx + my * my);
        if (sl > 0.0001) {
          mx /= sl;
          my /= sl;
        } else {
          mx = -ny;                          // 完全正對時改為繞行
          my = nx;
        }
      }
    }

    this.facingX = mx;
    this.facingY = my;
    if (this.windupKind === 'lunge') {
      // 預警時面向已鎖定的撲擊方向，不是當前朝向
      this.facingX = this.windupDir.x;
      this.facingY = this.windupDir.y;
    }
    const spd = this.speed * this.speedFactor() * speedMul;
    return { x: mx * spd, y: my * spd };
  }

  // 極寒脈衝減速：回傳當幀速度倍率 (0.5 = 半速；slowTimer 由遊戲時間倒數，暫停即凍結)
  speedFactor() {
    if (this.freezeTimer > 0 || this.stunTimer > 0) return 0; // 定身/眩暈 (擊退位移不受影響)
    return (this.slowTimer > 0 ? 0.5 : 1) * (this.terrainSpeedMul || 1); // 泥沼／疾風地形
  }

  // Boss 狂暴階段：血量過半、剩四分之一各進一階。技能更密、衝鋒更頻、移動更快。
  // 原本 Boss 從頭到尾行為一致，玩家火力後期成長後只剩「站著磨」，收尾毫無張力。
  bossStage() {
    const r = this.hp / this.maxHp;
    if (r <= 0.25) return 2;
    if (r <= 0.5) return 1;
    return 0;
  }

  // 獲取 Boss 實際移動風格 (支援自訂 moveStyle，若無則依 skin 或名稱智能判定)
  getEffectiveMoveStyle() {
    if (this.moveStyle) return this.moveStyle;
    const skin = (this.skin || '').toLowerCase();
    const name = (this.name || '').toLowerCase();
    if (skin.includes('inkfox') || skin.includes('swamp') || name.includes('蛇') || name.includes('狐') || name.includes('軟泥')) return 'serpentine';
    if (skin.includes('void') || skin.includes('thunder') || skin.includes('broodlord') || name.includes('瞬') || name.includes('雷尊') || name.includes('遊魂') || name.includes('魔王')) return 'blink';
    if (skin.includes('inkape') || skin.includes('nob') || skin.includes('carnifex') || skin.includes('arremer') || skin.includes('foundry') || name.includes('山魈') || name.includes('泰坦') || name.includes('巨神') || name.includes('猩猩') || name.includes('霸王龍')) return 'leap';
    if (skin.includes('core') || skin.includes('frostvoid') || name.includes('鴨') || name.includes('龍') || name.includes('兔') || name.includes('守望者') || name.includes('宿主') || name.includes('沙皇')) return 'orbit';
    return 'rush'; // 預設：二段狂暴折射衝鋒
  }

  updateBoss(dt, dx, dy, dist, onBossSkill = null, target = null, cb = {}) {
    const stage = this.bossStage();
    if (stage > this._bossStageSeen) {
      this._bossStageSeen = stage;
      this._enrageFlash = 1.0;          // 進階瞬間的視覺提示
      this.skillTimer = Math.min(this.skillTimer, 0.6);  // 立刻接一招
      if (stage >= 1 && !this._phase2ShieldTriggered) {
        this._phase2ShieldTriggered = true;
        cb.onBossPhase2?.(this);
      }
    }
    if (this._enrageFlash > 0) this._enrageFlash -= dt;
    if (this.phaseShieldTimer > 0) this.phaseShieldTimer = Math.max(0, this.phaseShieldTimer - dt);

    const rage = 1 + stage * 0.35;      // 階段 0/1/2 → 1.0 / 1.35 / 1.7
    const spdFactor = this.speedFactor();
    const style = this.getEffectiveMoveStyle();
    const nx = dist > 0.001 ? dx / dist : 0;
    const ny = dist > 0.001 ? dy / dist : 0;

    // ─────────────────────────────────────────────
    // 依 5 大移動風格分支
    // ─────────────────────────────────────────────
    if (style === 'serpentine') {
      // 1. 靈蛇游移 (S 形滑步穿插)：沿主朝向推進疊加正弦波切線側移
      this.chargeTimer += dt * rage;
      const isBurst = this.isCharging;
      if (!this.isCharging && this.chargeTimer >= 4.5) {
        this.isCharging = true;
        this.chargeTimer = 0;
      }
      if (this.isCharging && this.chargeTimer >= 1.4) {
        this.isCharging = false;
        this.chargeTimer = 0;
      }

      const freq = (isBurst ? 7.2 : 4.2) * rage;
      const sideAmp = (isBurst ? 210 : 125) * rage * spdFactor;
      const sideOffset = Math.sin(this.animTimer * freq) * sideAmp;
      const forwardMul = isBurst ? 2.3 : 1.0;
      const forwardSpd = this.speed * forwardMul * rage * spdFactor;

      this.x += (nx * forwardSpd - ny * sideOffset) * dt;
      this.y += (ny * forwardSpd + nx * sideOffset) * dt;
      this.facingX = nx;
      this.facingY = ny;

    } else if (style === 'blink') {
      // 2. 虛空折躍 (瞬移至視野盲區/背後)：
      this.blinkTimer = (this.blinkTimer || 0) + dt * rage;
      const blinkInterval = Math.max(2.6, 4.0 / rage);

      if (this.blinkTimer >= blinkInterval && dist > 140) {
        this.blinkTimer = 0;
        // 起點虛空殘影
        cb.onBlink?.(this);
        // 折躍至目標周圍角度 (盲區或側面 170~220px)
        const blinkAngle = Math.random() * Math.PI * 2;
        const blinkDist = Math.random() * 50 + 170;
        if (target) {
          this.x = target.x + Math.cos(blinkAngle) * blinkDist;
          this.y = target.y + Math.sin(blinkAngle) * blinkDist;
        } else {
          this.x += nx * 180;
          this.y += ny * 180;
        }
        // 落地虛空殘影與微衝擊
        cb.onBlink?.(this);
        this.flashTimer = 0.12;
      } else {
        // 平時優雅懸浮逼近
        if (dist > 0.1) {
          this.x += nx * this.speed * 0.95 * spdFactor * rage * dt;
          this.y += ny * this.speed * 0.95 * spdFactor * rage * dt;
          this.facingX = nx;
          this.facingY = ny;
        }
      }

    } else if (style === 'leap') {
      // 3. 飛撲躍擊 (泰山壓頂蓄力跳砸)：
      this.leapTimer = (this.leapTimer || 0) + dt * rage;
      const leapInterval = Math.max(3.2, 5.2 / rage);

      if (this.leapState === 'air') {
        this.leapAirTimer -= dt;
        const t = Math.max(0, 1 - (this.leapAirTimer / this.leapAirDuration));
        // 向落點平滑過渡
        this.x = this.leapStart.x + (this.leapTarget.x - this.leapStart.x) * t;
        this.y = this.leapStart.y + (this.leapTarget.y - this.leapStart.y) * t;

        if (this.leapAirTimer <= 0) {
          // 砸地重擊：泰山壓頂 Nova
          this.leapState = 'idle';
          this.leapTimer = 0;
          cb.onSlam?.(this, {
            radius: Math.round(this.radius * 3.4),
            dmg: Math.round(this.damage * 1.3),
            color: '#ff0055'
          });
          this.flashTimer = 0.15;
        }
      } else if (this.leapState === 'windup') {
        this.leapWindupTimer -= dt;
        this.facingX = nx;
        this.facingY = ny;
        if (this.leapWindupTimer <= 0) {
          // 起跳升空
          this.leapState = 'air';
          this.leapAirDuration = 0.55;
          this.leapAirTimer = 0.55;
          this.leapStart = { x: this.x, y: this.y };
        }
      } else {
        // idle 狀態
        if (this.leapTimer >= leapInterval && dist < 500 && dist > 110) {
          this.leapState = 'windup';
          this.leapWindupTimer = 0.45;
          this.leapTarget = target ? { x: target.x, y: target.y } : { x: this.x + dx, y: this.y + dy };
        } else if (dist > 0.1) {
          this.x += nx * this.speed * 0.85 * spdFactor * rage * dt;
          this.y += ny * this.speed * 0.85 * spdFactor * rage * dt;
          this.facingX = nx;
          this.facingY = ny;
        }
      }

    } else if (style === 'orbit') {
      // 4. 盤旋環伺與突襲 (維持中距離環繞，週期性高速俯衝掠過特工)：
      this.orbitTimer = (this.orbitTimer || 0) + dt * rage;
      const desiredRange = 210;

      if (this.orbitState === 'dive') {
        // 俯衝階段：暴衝掠過特工
        this.x += this.diveDir.x * this.speed * 2.8 * spdFactor * rage * dt;
        this.y += this.diveDir.y * this.speed * 2.8 * spdFactor * rage * dt;
        if (this.orbitTimer >= 0.85) {
          this.orbitState = 'orbit';
          this.orbitTimer = 0;
        }
      } else {
        // 盤旋階段：維持距離切向繞行
        const orbitDir = this.orbitDir || 1;
        let vx = 0;
        let vy = 0;
        if (dist > desiredRange + 40) {
          vx = nx * 1.1 - ny * 0.7 * orbitDir;
          vy = ny * 1.1 + nx * 0.7 * orbitDir;
        } else if (dist < desiredRange - 40) {
          vx = -nx * 1.0 - ny * 0.8 * orbitDir;
          vy = -ny * 1.0 + nx * 0.8 * orbitDir;
        } else {
          vx = -ny * 1.25 * orbitDir;
          vy = nx * 1.25 * orbitDir;
        }
        const vlen = Math.hypot(vx, vy) || 1;
        this.x += (vx / vlen) * this.speed * 1.15 * spdFactor * rage * dt;
        this.y += (vy / vlen) * this.speed * 1.15 * spdFactor * rage * dt;
        this.facingX = nx;
        this.facingY = ny;

        if (this.orbitTimer >= Math.max(2.4, 3.8 / rage)) {
          this.orbitState = 'dive';
          this.orbitTimer = 0;
          this.diveDir = { x: nx, y: ny };
        }
      }

    } else {
      // 5. rush (二段折衝狂暴衝鋒)：預設衝鋒，並帶二段折射突進
      this.chargeTimer += dt * rage;

      if (!this.isCharging && this.chargeTimer >= 4.5) {
        this.isCharging = true;
        this.chargeTimer = 0;
        this.rushRebound = false;
        this.chargeDir = dist > 0 ? { x: nx, y: ny } : { x: 1, y: 0 };
      }

      if (this.isCharging) {
        // 第一段直衝 0.7s -> 觸發二段折射 0.5s
        if (!this.rushRebound && this.chargeTimer >= 0.7) {
          this.rushRebound = true;
          const ang = Math.atan2(this.chargeDir.y, this.chargeDir.x) + (Math.random() < 0.5 ? 1.57 : -1.57);
          this.chargeDir = { x: Math.cos(ang), y: Math.sin(ang) };
          this.flashTimer = 0.08;
        }

        const burstMul = this.rushRebound ? 2.6 : 3.3;
        this.x += this.chargeDir.x * this.speed * spdFactor * burstMul * rage * dt;
        this.y += this.chargeDir.y * this.speed * spdFactor * burstMul * rage * dt;
        this.facingX = this.chargeDir.x;
        this.facingY = this.chargeDir.y;

        if (this.chargeTimer >= 1.25) {
          this.isCharging = false;
          this.rushRebound = false;
          this.chargeTimer = 0;
        }
      } else {
        if (dist > 0.1) {
          this.x += nx * this.speed * spdFactor * rage * dt;
          this.y += ny * this.speed * spdFactor * rage * dt;
          this.facingX = nx;
          this.facingY = ny;
        }
      }
    }

    // 關卡專屬技能定時施放：summon 召喚小怪 / nova 範圍震波
    if (this.skillTimer > 0) {
      this.skillTimer -= dt;
      if (this.skillTimer <= 0 && this.behaviors && this.behaviors.length > 0) {
        this.skillTimer = (8 + Math.random() * 3) / rage;
        let act = this.behaviors[Math.floor(Math.random() * this.behaviors.length)];
        if (this.behaviors.length > 1 && act === this._lastSkill) {
          const other = this.behaviors.filter((b) => b !== act);
          act = other[Math.floor(Math.random() * other.length)];
        }
        this._lastSkill = act;
        if (onBossSkill) onBossSkill(this, act);
      }
    }
  }

  // 灼燒：時間刷新而非疊層，避免多發蓄能彈把雜兵瞬間燒穿
  applyBurn(dps, duration, weaponId = null) {
    this.burnDps = Math.max(this.burnDps, dps);
    this.burnTimer = Math.max(this.burnTimer, duration);
    this.burnSource = weaponId || this.burnSource;
  }

  // 冰凍：雜兵完全定住；Boss 免疫硬控，改吃等長的減速
  applyFreeze(duration) {
    if (this.isBoss) {
      this.slowTimer = Math.max(this.slowTimer, duration * CHARGE.freeze.bossSlow);
      return;
    }
    this.freezeTimer = Math.max(this.freezeTimer, duration);
  }

  // 眩暈：與冰凍共用「定身」機制但用獨立欄位，才畫得出不同的視覺
  // (原本兩者都寫 freezeTimer，閃電眩暈的敵人是顯示成冰晶的)
  applyStun(duration) {
    if (this.isBoss) {
      this.slowTimer = Math.max(this.slowTimer, duration * 0.5);
      return;
    }
    this.stunTimer = Math.max(this.stunTimer, duration);
  }

  // 標記 (基隆型態)：被標記的目標受到額外傷害 (加成值由型態資料帶入)
  applyMark(duration, bonus = 0.25) {
    this.markTimer = Math.max(this.markTimer, duration);
    this.markBonus = bonus;
  }

  // 減速
  applySlow(duration) {
    this.slowTimer = Math.max(this.slowTimer, duration);
  }

  // 中毒：疊層 (上限 maxStacks)，每次命中都把持續時間刷滿
  applyPoison(duration, weaponId = null) {
    this.poisonStacks = Math.min(CHARGE.poison.maxStacks, this.poisonStacks + 1);
    this.poisonTimer = Math.max(this.poisonTimer, duration);
    this.poisonSource = weaponId || this.poisonSource;
    this._poisoned = true;
  }

  // 流血 (鏈鋸劍)：高頻撕裂物理持續傷害
  applyBleed(dps, duration, weaponId = null) {
    this.bleedDps = Math.max(this.bleedDps || 0, dps);
    this.bleedTimer = Math.max(this.bleedTimer || 0, duration);
    this.bleedSource = weaponId || this.bleedSource;
  }

  takeDamage(amount, knockbackDist = 0, sourceX = 0, sourceY = 0, element = 'physical') {
    // 屬性相剋運算 (🔥火 → ❄️冰 → ⚡電 → ☠️毒 → 🔥火)
    // 攻 vs 守：克制 1.4×、逆剋 0.8×、同屬抗性 0.75×、物理中立 1.0×
    const targetElem = this.element || 'physical';
    const elemResult = getElementMultiplier(element, targetElem);
    let mul = (this.damageTakenMul || 1) * elemResult.mul;
    this.lastElementHit = element;
    this.lastElementRelation = elemResult.relation;

    // 方向性防禦：防暴盾衛的「正面大盾」只看來襲方向 vs 面向。
    // 原本是一顆不分方向的 damageTakenMul: 0.55 —— README 寫的「正面」在程式裡
    // 根本不存在，從背後打也減傷 45%，於是「繞背」這個戰術完全不成立。
    const ai = this.ai || {};
    if (ai.kind === 'shield' && !this.isBoss) {
      const kdx = sourceX - this.x;
      const kdy = sourceY - this.y;
      const kd = Math.sqrt(kdx * kdx + kdy * kdy);
      if (kd > 0.001) {
        const dot = (kdx / kd) * this.facingX + (kdy / kd) * this.facingY;
        // dot > cos(arc/2) = 命中來自正面 → 吃盾牌減傷；否則完整傷害
        if (dot > Math.cos((ai.shieldArc || 1.6) / 2)) mul *= ai.shieldMul != null ? ai.shieldMul : 0.45;
      }
    }
    // 標記中的目標受到額外傷害 (基隆型態；倍率來自 stats.markDamageBonus)
    if (this.markTimer > 0) mul *= 1 + (this.markBonus != null ? this.markBonus : 0.25);
    // 首領二階段超載護盾：靈脈陣眼尚未全部踩破前減傷 55%
    if (this.phaseShieldTimer > 0) mul *= 0.45;

    // 減傷；至少造成 1 點，避免高血量時永遠打不動
    const applied = Math.max(1, Math.round(amount * mul));
    this.hp -= applied;
    this.hpBarTimer = HP_BAR_SHOW;
    this.lastDamageTaken = applied;
    this.flashTimer = 0.08; // 閃白效果

    // 施加擊退 (重裝單位有抗性，不會被推著走)
    if (knockbackDist > 0 && !this.isBoss) {
      const kdx = this.x - sourceX;
      const kdy = this.y - sourceY;
      const kdist = Math.sqrt(kdx * kdx + kdy * kdy);
      if (kdist > 0) {
        const kb = knockbackDist * 12 * (1 - this.kbResist);
        this.kbX += (kdx / kdist) * kb;
        this.kbY += (kdy / kdist) * kb;
      }
    }

    if (this.hp <= 0) {
      this.hp = 0;
      this.isDead = true;
    }
    return this.isDead;
  }

  // sprite 變體：Boss 用關卡主題 skin (一般/衝鋒/最終)，雜兵用尺寸抖動
  get spriteKey() {
    if (this.explodes && this.fuseTimer > 0) return 'boomer_armed';
    if (this.isBoss) {
      // 關卡資料給的 skin 可能是基底（boss_carnifex）；spawnBoss 會在最終首領後面接 _final，
      // 這裡遇到衝鋒再接 _charging。但 _final／_charging 只有 PNG 首領有圖，程序繪製的首領
      // 只有基底 key——直接回未知 key 會被 getSprite 靜默換成雜兵 walker（文字是首領、圖是雜兵）。
      // 逐級退回真的存在的圖，再退回 'boss'（v92）。
      const base = this.skin || 'boss';
      const plain = base.replace(/_final$/, '');
      return firstSpriteKey(
        this.isCharging ? [base + '_charging', base, plain, 'boss'] : [base, plain, 'boss'],
        base,
      );
    }
    // 靜態鍵在建構子就算好：原本每幀重建字串 (250 隻就是每幀 250 次串接)
    return this.baseSpriteKey;
  }

  // 畫面上的實際半徑：守塔把怪物放大（tdDrawScale）之後，血條與詞綴文字要跟著往上搬，
  // 否則會壓在放大的頭上。戰鬥判定一律仍用 this.radius。
  // 原本「非滿血就顯示」：怪群被範圍武器掃過一輪之後，每隻頭上都是一條紅槓，
  // 血條本身變成畫面上最大的雜訊（v125 截圖：冰原第 6 分鐘右側整片紅槓）。
  get showHpBar() {
    return !this.isBoss && this.hp < this.maxHp && (this.isElite || this.hpBarTimer > 0);
  }

  get drawRadius() {
    return this.radius * (this.tdDrawScale || 1);
  }

  // 灼燒／中毒光暈：整批一次畫完。原本每隻怪各自 save/translate/切 'lighter'/restore，
  // 250 隻怪就是 250 次合成模式切換；改成全場只切一次、直接用螢幕座標。
  //
  // 分兩層畫（layer）：'under' 只畫光暈、在怪的本體「之前」呼叫；'over' 只畫火星／毒泡、
  // 在本體之後呼叫。光暈原本整片加色蓋在怪身上，灼燒＋中毒或怪擠在一起時整隻被洗成
  // 黃白色剪影，分不出是哪種怪；墊到腳下之後光暈變成地上的一圈光，本體顏色不受影響。
  // 不給 layer 就兩層一起畫（舊行為，給工具用）。
  static drawStatusGlows(ctx, camera, enemies, layer) {
    const under = layer !== 'over', over = layer !== 'under';
    // 墊在腳下時放大 UNDER_K 倍，才會從本體輪廓外露出一圈（否則整個被本體擋住，看不出狀態）。
    // 不在本體上再疊一層染色：實測那會讓加色塗抹面積變 2.7 倍、最壞情境慢 20%。
    const kMul = layer === 'under' ? 1.2 : 1;
    const W = VIEW.w, H = VIEW.h;
    let on = false;
    // 光暈是加色混合，成本在塗抹面積：中狀態的怪越多，光暈越小 (<=40 隻原尺寸，>=160 隻 0.55 倍)
    let n = 0;
    for (const e of enemies) if (e.burnTimer > 0 || e.poisonTimer > 0) n++;
    const k = n <= 40 ? 1 : Math.max(0.55, 1 - (n - 40) * 0.0038);
    for (const e of enemies) {
      if (!(e.burnTimer > 0 || e.poisonTimer > 0)) continue;
      const sx = e.x - camera.x, sy = e.y - camera.y;
      if (sx < -90 || sx > W + 90 || sy < -90 || sy > H + 90) continue;
      if (!on) { ctx.globalCompositeOperation = 'lighter'; on = true; }
      const r = e.radius;
      if (e.burnTimer > 0) {
        const f = e.animTimer * 6;
        if (under) {
          const glow = statusGlow('burn', r);
          const kk = k * kMul;
          ctx.globalAlpha = 0.5 + Math.sin(f) * 0.15;
          ctx.drawImage(glow.cv, sx - glow.rad * kk, sy + r * 0.3 - glow.rad * kk, glow.rad * 2 * kk, glow.rad * 2 * kk);
        }
        if (over) for (let i = 0; i < 3; i++) {
          const p = ((f * 0.12 + i * 0.33) % 1);
          blitSpark(ctx, i, sx + Math.sin(f * 0.7 + i * 2.1) * r * 0.6,
            sy + r * 0.3 - p * r * 2, r * 0.14 * (1 - p * 0.5), (1 - p) * 0.9);
        }
      }
      if (e.poisonTimer > 0) {
        if (under) {
          const glow = statusGlow('poison', r);
          const kk = k * kMul;
          // 光暈墊在腳下之後（v119）不會再洗白本體，可以亮一點：原本 1 層只有 0.26，
          // 綠色的怪（喪屍步兵）身上幾乎看不出中毒（v126：1 層 0.42、5 層 0.7）
          ctx.globalAlpha = 0.35 + (e.poisonStacks / 5) * 0.35;
          ctx.drawImage(glow.cv, sx - glow.rad * kk, sy - glow.rad * kk, glow.rad * 2 * kk, glow.rad * 2 * kk);
        }
        if (over) for (let i = 0; i < e.poisonStacks; i++) {
          const p = ((e.animTimer * 0.35 + i * 0.27) % 1);
          blitSpark(ctx, 3, sx + Math.sin(e.animTimer * 1.4 + i * 2.4) * r * 0.7,
            sy + r * 0.3 - p * r * 1.8, r * 0.11, (1 - p) * 0.85);
        }
      }
    }
    if (on) { ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; }
  }

  draw(ctx, camera) {
    const screenX = this.x - camera.x;
    const screenY = this.y - camera.y;

    // 視野裁切 (超出螢幕過多則跳過繪製以優化效能)
    if (screenX < -90 || screenX > VIEW.w + 90 ||
        screenY < -90 || screenY > VIEW.h + 90) {
      return;
    }

    // 自爆蟲引爆倒數地面預警圈 (高反差毒綠與危險紅脈衝環)
    if (this.explodes && this.fuseTimer > 0) {
      const progress = Math.min(1, this.fuseTimer / this.fuseMax);
      const warnRadius = 85;
      ctx.save();
      ctx.beginPath();
      ctx.arc(screenX, screenY, warnRadius, 0, Math.PI * 2);
      ctx.strokeStyle = Math.sin(this.animTimer * 24) > 0 ? '#ff0055' : '#70e000';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 4]);
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 0, 85, ${0.08 + progress * 0.22})`;
      ctx.fill();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Boss 泰山壓頂飛撲 (leap) 落點紅色大預警圈
    if (this.isBoss && (this.leapState === 'windup' || this.leapState === 'air')) {
      const targetScreenX = this.leapTarget.x - camera.x;
      const targetScreenY = this.leapTarget.y - camera.y;
      const slamRadius = Math.round(this.radius * 3.4);
      ctx.save();
      ctx.beginPath();
      ctx.arc(targetScreenX, targetScreenY, slamRadius, 0, Math.PI * 2);
      ctx.strokeStyle = Math.sin(this.animTimer * 20) > 0 ? '#ff0055' : '#ff9900';
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 5]);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 0, 85, 0.16)';
      ctx.fill();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Boss 躍起滯空時的地面影子與高度拋物線
    let drawOffsetY = 0;
    let airScale = 1;
    if (this.isBoss && this.leapState === 'air') {
      const airProgress = Math.max(0, Math.min(1, 1 - (this.leapAirTimer / this.leapAirDuration)));
      const airHeight = Math.sin(airProgress * Math.PI) * 95;
      airScale = 1 + Math.sin(airProgress * Math.PI) * 0.35;
      drawOffsetY = -airHeight;

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(screenX, screenY, this.radius * 0.9, this.radius * 0.45, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
      ctx.fill();
      ctx.restore();
    }

    const sprite = getSprite(this.spriteKey);
    const frame = Math.floor(this.animTimer * 1.4) % FRAMES;
    const scale = (this.spriteScale || 1) * (this.tdDrawScale || 1) * airScale;
    const isFlashing = this.flashTimer > 0 || (this.explodes && this.fuseTimer > 0 && Math.sin(this.animTimer * 26) > 0);

    // 有方向的貼圖（守塔主題敵人，面朝右）：依實際移動方向左右翻轉
    let flip = 1;
    if (sprite.faceRight) {
      if (this._px != null) {
        if (this.x < this._px - 0.3) this._faceLeft = true;
        else if (this.x > this._px + 0.3) this._faceLeft = false;
      }
      this._px = this.x;
      if (this._faceLeft) flip = -1;
    }

    if (scale !== 1 || drawOffsetY !== 0) {
      ctx.save();
      ctx.translate(screenX, screenY + drawOffsetY);
      const swell = this.explodes && this.fuseTimer > 0 ? 1 + (this.fuseTimer / this.fuseMax) * 0.45 : 1;
      ctx.scale(scale * swell * flip, scale * swell);
      blit(ctx, sprite, frame, 0, 0, isFlashing);
      ctx.restore();
    } else if (this.explodes && this.fuseTimer > 0) {
      // 自爆倒數時整隻大幅膨脹
      const swell = 1 + (this.fuseTimer / this.fuseMax) * 0.45;
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.scale(swell * flip, swell);
      blit(ctx, sprite, frame, 0, 0, isFlashing);
      ctx.restore();
    } else if (flip < 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.scale(-1, 1);
      blit(ctx, sprite, frame, 0, 0, isFlashing);
      ctx.restore();
    } else {
      blit(ctx, sprite, frame, screenX, screenY, isFlashing);
    }

    // 預警前搖 (撲擊方向扇形 / 踏地範圍圈 / 射擊瞄準線)
    // 撲擊 (lunge) 的扇形預警已移除以節省繪製成本；預警期間的減速仍保留作為提示
    if (this.windupKind && this.windupKind !== 'lunge') this.drawWindup(ctx, screenX, screenY);

    // 小血條：Boss 有頂部專屬 HUD 不畫；精英受傷就常駐；雜兵只在最近被打的 HP_BAR_SHOW 秒內顯示
    if (this.showHpBar) {
      ctx.save();
      ctx.translate(screenX, screenY);
      this.drawMiniHpBar(ctx);
      ctx.restore();
    }

    // Boss 進入狂暴階段的瞬間紅環，讓玩家知道「它變兇了」而不是莫名其妙被打死
    if (this._enrageFlash > 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.globalAlpha = Math.min(1, this._enrageFlash);
      ctx.strokeStyle = '#ff0055';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, this.drawRadius * (1.3 + (1 - this._enrageFlash) * 1.6), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // 首領二階段超載護盾（需踩破周圍靈脈陣眼解除）
    if (this.phaseShieldTimer > 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      const pulse = 0.5 + 0.5 * Math.sin(this.animTimer * 6);
      const sr = this.drawRadius + 16 + pulse * 4;
      ctx.fillStyle = `rgba(0, 245, 212, ${(0.12 + 0.08 * pulse).toFixed(2)})`;
      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.lineDashOffset = -this.animTimer * 18;
      ctx.beginPath();
      ctx.arc(0, 0, sr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 冰凍中：冰藍結晶包覆 + 外圈實線
    if (this.freezeTimer > 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.fillStyle = 'rgba(140, 220, 255, 0.32)';
      ctx.beginPath();
      // 冰凍／眩暈／減速／精英的圈圈都用 drawRadius：守塔把怪物放大之後，
      // 這些提示圈如果還用原始 radius 就會縮進身體裡（看起來像破圖）。
      ctx.arc(0, 0, this.drawRadius + 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(200, 245, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const r1 = this.drawRadius + 2;
        const r2 = this.drawRadius + 9;
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a + 0.35) * r2, Math.sin(a + 0.35) * r2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 眩暈中：黃色電弧 (與冰凍的冰晶區隔開來，玩家才分得出「定身」與「麻痺」)
    if (this.stunTimer > 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      const t = this.animTimer * 9;
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = t + (i / 3) * Math.PI * 2;
        const r1 = this.drawRadius * 0.4;
        const r2 = this.drawRadius + 7;
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a + 0.5) * r2 * 0.7, Math.sin(a + 0.5) * r2 * 0.7);
        ctx.lineTo(Math.cos(a + 0.9) * r2, Math.sin(a + 0.9) * r2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 被極寒塔減速中：冰藍虛線光圈提示
    if (this.slowTimer > 0) {
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.strokeStyle = 'rgba(127, 216, 255, 0.8)';
      ctx.globalAlpha = 0.45 + Math.sin(this.animTimer * 5) * 0.2;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(0, 0, this.drawRadius + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 精英光環 (呼吸燈標示詞綴怪) + 詞綴名稱
    if (this.isElite && this.eliteColor) {
      const pulse = 0.4 + Math.sin(this.animTimer * 2.2) * 0.18;
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.strokeStyle = this.eliteColor;
      ctx.globalAlpha = Math.max(0.15, pulse);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(18, this.drawRadius + 8), 0, Math.PI * 2);
      ctx.stroke();
      // 詞綴名稱：疾風/裝甲/巨獸/劇毒 —— 精英是「哪一種」比「是精英」更重要
      if (this.affixName) {
        ctx.globalAlpha = 0.9;
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        const ty = -this.drawRadius - (this.showHpBar ? 18 : 10);
        ctx.fillText(this.affixName, 0, ty + 1);
        ctx.fillStyle = this.eliteColor;
        ctx.fillText(this.affixName, 0, ty);
      }
      ctx.restore();
    }

    // Boss 專屬技能前搖警示 (Soulstone 風格：旋轉虛線外環 + 內縮實圈 + 角標輻條)
    if (this.isBoss && this.behaviors && this.behaviors.length > 0 &&
        this.skillTimer > 0 && this.skillTimer < 1.5) {
      const warn = 1 - this.skillTimer / 1.5; // 0→1 越接近施放
      const R = this.radius * 7 * (1 - warn * 0.28);
      ctx.save();
      ctx.translate(screenX, screenY);

      // 內縮實圈 (主警示)
      ctx.strokeStyle = '#ff3860';
      ctx.globalAlpha = 0.35 + warn * 0.55;
      ctx.lineWidth = 3 + warn * 2;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.stroke();

      // 旋轉虛線外環 (方向感)
      ctx.setLineDash([12, 10]);
      ctx.lineDashOffset = -this.animTimer * 24;
      ctx.strokeStyle = '#ff0055';
      ctx.globalAlpha = 0.4 + warn * 0.4;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, R + 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // 12 支輻條角標 (越接近越明顯)
      ctx.globalAlpha = 0.2 + warn * 0.5;
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ff3860';
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + this.animTimer * 0.15;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        ctx.moveTo(ca * (R + 18), sa * (R + 18));
        ctx.lineTo(ca * (R + 24 + warn * 6), sa * (R + 24 + warn * 6));
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // 預警前搖的視覺：踏地畫範圍圈、射擊畫瞄準線 (撲擊扇形已移除)，畫在「動作之前」。
  // 這是敵人可讀性的核心 —— 玩家必須能預判，撲擊才閃得掉、踏地才躲得開。
  drawWindup(ctx, screenX, screenY) {
    const prog = this.windupMax > 0 ? Math.max(0, Math.min(1, 1 - this.windupTimer / this.windupMax)) : 0.5;
    ctx.save();
    ctx.translate(screenX, screenY);

    if (this.windupKind === 'slam') {
      // 踏地：範圍圈由大收縮到定值，圈內填色越來越實
      const target = (this.ai.slam && this.ai.slam.radius) || 130;
      const R = target * (1.35 - prog * 0.35);
      ctx.globalAlpha = 0.10 + prog * 0.22;
      ctx.fillStyle = '#ff9500';
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.45 + prog * 0.5;
      ctx.strokeStyle = '#ffb703';
      ctx.lineWidth = 3 + prog * 2;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + this.animTimer * 0.4;
        ctx.moveTo(Math.cos(a) * R * 0.86, Math.sin(a) * R * 0.86);
        ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
      }
      ctx.stroke();
    } else if (this.windupKind === 'shoot') {
      // 射擊：細瞄準線 + 槍口亮點
      ctx.globalAlpha = 0.25 + prog * 0.5;
      ctx.strokeStyle = this.eliteColor || this.ranged.color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 6]);
      ctx.beginPath();
      // 槍口要貼在「畫出來的」身體邊緣（射程線本身仍是戰鬥數值，不動）
      const muzzle = this.drawRadius;
      ctx.moveTo(this.facingX * (muzzle + 4), this.facingY * (muzzle + 4));
      ctx.lineTo(this.facingX * this.ranged.range, this.facingY * this.ranged.range);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = this.eliteColor || this.ranged.color;
      ctx.beginPath();
      ctx.arc(this.facingX * (muzzle + 6), this.facingY * (muzzle + 6), 2.5 + prog * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawMiniHpBar(ctx) {
    // 見檔頭 hpBarSheet：整條血條（底框＋三種顏色）預烘成一張小圖，
    // 這裡只做兩次 drawImage —— 底框全寬、填色依血量比例取前段。
    const barW = Math.max(10, this.drawRadius * 1.7);
    const barH = 4;
    const sheet = hpBarSheet(Math.round(barW), barH);
    const sx = -sheet.w / 2 - sheet.pad;
    const sy = -this.drawRadius - 10 - sheet.pad;

    ctx.drawImage(sheet.cv, 0, 0, sheet.sw, sheet.sh, sx, sy, sheet.sw, sheet.sh);

    const pct = Math.max(0, this.hp / this.maxHp);
    if (pct <= 0) return;
    const row = pct > 0.35 ? 0 : pct > 0.12 ? 1 : 2;
    const fillW = Math.max(1.5, sheet.w * pct);
    // 只取該列「填色」那一段（跳過左側 pad），縮放到當前血量寬度
    ctx.drawImage(sheet.cv,
      sheet.pad, row * sheet.sh + sheet.pad, fillW, sheet.h,
      sx + sheet.pad, sy + sheet.pad, fillW, sheet.h);

    // 怪物屬性標記：在小血條左側微型呈現 (🔥 / ❄️ / ⚡ / ☠️)
    if (this.element && this.element !== 'physical') {
      const elemDef = ELEMENTS[this.element];
      if (elemDef && elemDef.icon) {
        ctx.save();
        ctx.font = '8px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(elemDef.icon, sx - 6, sy + 3);
        ctx.restore();
      }
    }
  }
}
