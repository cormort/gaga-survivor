// 呱呱特工 (Gaga Survivor) - 遊戲核心主循環與遊戲狀態機

import {
  GAME_CONFIG,
  ENEMY_TYPES,
  WEAPONS,
  ELITE_AFFIXES,
  FX,
  CHARGE,
  CONSUMABLE_ITEMS,
  WEAPON_ASPECTS,
  BOMB_TUNING,
  worldBounds,
  isWorldBounded,
  setWorldBounded,
  VIEW,
  TD_CHAR_SCALE,
  PASSIVES,
  PIERCE_ALL,
  getElementReaction,
} from './config.js';
import { Player, MP_PER_KILL, POCKET_STACK } from './entities/Player.js';
import { updateSkills } from './systems/Skills.js';
import { updateSwordFormation, drawSwordFormation, clearSwordFormation } from './systems/SwordFormation.js';
import { updateSignatureFX, drawSignatureFX, clearSignatureFX } from './systems/SignatureFX.js';
import { Enemy } from './entities/Enemy.js';
import { EnemyProjectile } from './entities/EnemyProjectile.js';
import { DropItem } from './entities/DropItem.js';
import { MERC } from './entities/Mercenary.js';
import { drawSocket, drawPlacementGhost, drawTurretRange, drawTurretStars } from './entities/Turret.js';
import './tdlevels.js';   // 守塔專屬關卡併入 LEVELS（side effect）
import { TowerDefense, TD_LIVES, TD_START_GOLD, LEAK, bounty, tdStarsFor } from './systems/TowerDefense.js';
import { heroMoveVector, updateHeroRespawn, keepHeroOnRoad } from './systems/TDHero.js';
import { COLLAPSE_FRAME } from './entities/Core.js';

// 守塔關的鏡頭縮放範圍：放大顯示比例以清晰呈現塔樓、小兵與戰術地基細節（允許玩家自由滑動地圖）
export const TD_MIN_ZOOM = 0.50;  // 縮小極限（方便拉遠總覽全戰局）
export const TD_MAX_ZOOM = 1.75;  // 放大極限（清晰特寫）
const TD_BASE_VIEW_SPAN = 430;    // 基準視野短邊跨度（世界座標單位），使短邊顯示約 430px 的細緻戰場特寫
const ENEMY_NAMES = Object.fromEntries(Object.entries(ENEMY_TYPES).map(([k, v]) => [k, v.name]));   // 守塔下一波預告用
// 頂部 HUD 佔的螢幕高度：資訊列＋任務提示＋下一波預告（實測底部約 118px）。地圖排在它下面，
// 貼著上緣的入口（三門要塞北門）才不會被蓋住。生命改放進資訊列，就是為了不讓這塊再往下長。
const TD_HUD_PAD = 128;

// ── 量子足球／量子星雲球：兩段球的參數 ──
// 球命中第一隻敵人後結算一半的爆發傷害，彈向附近最近的敵人，命中第二隻結清剩下的並消失。
//   SOCCER_BURST_PER_STAGE：整顆球的總傷害倍率 = 1 + 每多一段彈跳 +k（用 tools/weapon-dps.mjs
//     的群聚／散開／貼身三欄對舊版彈射制校正，三欄差距 ≤ 10%）。
//   SOCCER_HIT_SHARE：每一段結算的份額（兩段各 0.5；第一段找不到第二個目標就一次結清）。
//   SOCCER_MAX_HITS：一顆球最多命中幾隻敵人（2 = 命中第二隻後消失，不會在場上累積）。
//   SOCCER_CHAIN_RANGE：第一段命中後，最多再飛多遠去找下一個目標（找不到就原地結束）。
//   SOCCER_CHILD_LIFE：超武子球的存活時間；一般球的存活時間 SOCCER_LIFE 在
//     WeaponManager.fireSoccer（舊版 8 秒 → 畫面上會同時累積十幾顆空彈的球）。
const SOCCER_BURST_PER_STAGE = 1.2;
const SOCCER_HIT_SHARE = 0.5;
const SOCCER_MAX_HITS = 2;
const SOCCER_CHAIN_RANGE = 320;
const SOCCER_LAST_BLAST = 34;   // 最後一段命中時的收尾衝擊波半徑（純視覺）
const SOCCER_CHILD_LIFE = 1.2;


import { InputController } from './input.js';
import { WeaponManager } from './weapons/WeaponManager.js';
import { Spawner, MAX_ENEMIES, LOW_END_MAX_ENEMIES } from './systems/Spawner.js';
import { ParticleSystem, MAX_PARTICLES } from './systems/ParticleSystem.js';
import { UIManager } from './systems/UI.js';
import { sound } from './audio.js';
import { CHARACTERS } from './characters.js';
import {
  LEVELS,
  currentWave,
  pickEnemy,
  enemyScale,
  hazardDmgScale,
  mergeRules,
  getDailyChallenge,
  DIFFICULTIES,
  MECH_INFO,
} from './levels.js';
import { save } from './save.js';
import { drawDecor } from './systems/Decor.js';
import { GroundRenderer } from './systems/Ground.js';
import { initTwist, updateTwist, drawTwist } from './systems/Twists.js';
import { initAltar, updateAltar, drawAltar } from './systems/Altar.js';
import { initBounty, updateBounty, drawBounty } from './systems/Bounty.js';
import { showHint } from './systems/Hints.js';
import { ZODIAC_ACTS, ZODIAC_ACT_NAMES } from './systems/ZodiacSkills.js';
import {
  initExplodableProps,
  initDestructibles,
  spawnSingleDestructible,
  recycleScenery,
  sceneryRespawnDist,
  dropCrateLoot,
  updateHazards,
  drawExplodableProps,
  drawHazards,
  triggerPropExplosion,
  placeHazard,
} from './systems/Hazards.js';
import {
  checkMilestones,
  tickBlessingEffects,
  endMiniEvent,
  checkSynergies,
  checkAchievements,
  objectiveText,
  shuffleInPlace,
  buildEventSchedule,
} from './systems/Progression.js';
import {
  getFacilityCost,
  updateFacilityHUD,
  grantStarterTurret,
  updateTurrets,
  tryUpgradeNearestTurret,
  updateMercenaries,
  updateAlliedUnits,
  facilityGoldMul,
} from './systems/Facilities.js';
import {
  checkMerchantSchedule,
  updateMerchant,
  dismissMerchant,
  drawMerchant,
} from './systems/Merchant.js';
import { bindEvents, returnToMenu } from './systems/Menu.js';
import { BossCutscene, getProfile } from './systems/BossCutscene.js';
import { metaBonuses, upgradeKeyOf, isBanishable, charLevelBonuses } from './meta.js';
import { SHOP_BOOSTERS } from './shop.js';
import {
  rollItem,
  rollRarity,
  itemLevelFor,
  itemName,
  setGearTheme,
  gearBonuses,
  salvageValue,
  salvageGold,
  RARITIES,
} from './items.js';
import { MODES, getMode } from './modes.js';
import { JEWELS, JEWEL_DROP, rollJewel } from './jewels.js';
import { RUN_CARDS } from './runcards.js';
import { Core } from './entities/Core.js';


// 孵化/裂解用的上限：比 Spawner 目前的上限低 10 隻，留給波次生成的餘裕，
// 否則自我增殖的怪會把名額吃光、後續波次的新怪種再也進不來。
// 上限會被自適應效能調整，所以是即時算（hatchCap()），不是常數。
const HATCH_MARGIN = 10;
// 無限地圖（生存者模式）：離玩家超過這個距離的雜兵會被搬到玩家前方重新出現
// （參考吸血鬼倖存者 —— 不然一路往前跑，身後會拖著一大串永遠追不上的怪，場上數量卡滿、前方卻沒怪）。
// 1400 ≈ 畫面對角線的 1.5 倍，確定已經不在畫面上
const FAR_RECYCLE_DIST = 1400;
const FAR_RECYCLE_EVERY = 0.5;   // 每 0.5 秒檢查一次就夠了
// 核心外圈實際擠得下的同時攻擊數 (半徑 46 的六角形一圈約十幾隻)
// 不會過期的掉落物 (裝備/寶箱/消費道具/補給) 在場上的數量上限
const NON_EXPIRING_DROP_CAP = 15;

// 兩次精英擊殺頓格之間的最小間隔 (秒)
const ELITE_HITSTOP_GAP = 0.5;

// 局內待回收裝備的上限，超出的自動分解成金幣 (原本無上限，實測 23 分鐘累積數百件)
const PENDING_GEAR_CAP = 40;


// 道具自動使用的觸發條件 (c = autoUseContext())。說明文字在 config.js 的 CONSUMABLE_ITEMS[].auto
const AUTO_USE = {
  potion:        (c) => c.hp < 0.45,
  elixir:        (c) => c.hp < 0.30,
  shield_potion: (c) => c.hp < 0.60 && (c.near220 >= 8 || c.bossNear),
  stopwatch:     (c) => (c.hp < 0.35 && c.near260 >= 6) || c.bullets >= 6,
  holy_water:    (c) => c.near260 >= 12 || (c.hp < 0.4 && c.near260 >= 5),
  atk_potion:    (c) => c.bossNear || c.near400 >= 25,
  manna_prism:   (c) => c.bossNear || c.near400 >= 25,
  luck_potion:   (c) => c.near500 >= 15,
  magic_ticket:  (c) => c.drops >= 25,
};

// ── 自適應解析度 (DPR) ─────────────────────────────────────────
// 為什麼需要：原本畫布解析度寫死 `Math.min(devicePixelRatio, 1.5)`，而現在的手機
// dpr 普遍是 2.75~3 —— 等於只以 1.5× 算圖再被瀏覽器放大約 2 倍，材質細節全部被
// 抹掉（DOM 的 HUD 卻是銳利的，對比之下更明顯）。這個上限原本是為了舊機／軟體
// 渲染的安全值，但對所有裝置一視同仁。
//
// 改成階梯：起始取裝置 dpr 與 2 之間的最高階（細節看得出來），真的跟不上時
// 自動往下退。判斷用的是「update + render 的實測耗時」而不是幀距 —— 有 vsync 時
// 幀距永遠是 16.7ms，量不出真正的餘裕。
const DPR_STEPS = [1, 1.25, 1.5, 2];
const DPR_MAX = 2;            // 上限（2× 以上的邊際效益低、填充率卻是平方成長）
const DPR_SAMPLE = 30;        // 每 30 幀（約 0.5 秒）結算一次平均
const DPR_DOWN_MS = 12;       // 平均 update+render 超過這個值 → 降一階
const DPR_UP_MS = 7;          // 降階後若長期低於這個值 → 升回一階（滯後避免震盪）
const DPR_UP_STREAK = 4;      // 連續幾次結算都很快才升階

// 掉落物堆積到這個數量後，未進入拾取半徑的也開始緩慢飄向玩家
const DRIFT_THRESHOLD = 40;
const DRIFT_SPEED = 55;        // px/s


const CORE_MAX_ATTACKERS = 16;

// #rrggbb + alpha → rgba() 字串 (地形機制的半透明渲染用)

class Game {
  constructor() {
    this.canvas = document.getElementById('gameCanvas');
    this.ctx = this.canvas.getContext('2d');

    // 狀態機: 'START', 'PLAYING', 'LEVEL_UP', 'PAUSED', 'GAME_OVER', 'CHEST_MODAL', 'BLESSING_MODAL', 'MERCHANT_MODAL'
    this.state = 'START';

    this.input = new InputController();
    save.load();
    this.characterId = CHARACTERS[save.data.character] ? save.data.character : 'duck';
    this.modeId = MODES[save.data.mode] ? save.data.mode : 'survivor';
    this.mode = getMode(this.modeId);
    setWorldBounded(!!this.mode.boundedMap);
    {
      const order = getMode(this.modeId).levelOrder;
      this.levelId = order.includes(save.data.lastLevel) && save.isUnlocked(save.data.lastLevel, this.modeId)
        ? save.data.lastLevel : order[0];
    }
    this.core = null;
    this.player = new Player(0, 0, this.characterId);
    this.player.game = this;
    this.td = null;   // 守塔路線與波次 (start() 依關卡建立)
    this.weaponManager = new WeaponManager(this.player);
    // 武器系統也要能呼叫回遊戲層 (宙斯連鎖閃電 game.chainShock、商人臨時增益
    // 在被動重算後補回)。先前只設了 player.game，WeaponManager 自己讀的
    // this.game 永遠是 null，於是 `this.game?.chainShock(...)` 靜默不執行 ——
    // 宙斯型態的連鎖電弧從來沒有生效過。
    this.weaponManager.game = this;
    this.spawner = new Spawner();
    this.bossCutscene = new BossCutscene(this);
    this.particles = new ParticleSystem();
    this.applyDisplaySettings();
    this.ground = new GroundRenderer();
    this.ui = new UIManager();

    // 實體清單
    this.enemies = [];
    this._pendingSpawns = [];
    this.enemyProjectiles = [];
    this.dropItems = [];
    this.pendingLevelUps = 0;
    this._levelUpHold = 0;
    this.turrets = [];
    this.placement = null;
    this.inspectedTurret = null;
    this.buildMenuSocket = null;   // 建造選單開在哪一個建塔點（Facilities.openBuildMenu 寫入）
    this.buildMenuKeys = null;     // 建造選單目前的 1–4 對應表（Menu.js 數字鍵讀取）
    this.lastPointer = null;

    // 屬性系統戰況統計
    this._elementCounterHits = 0;
    this._elementKills = { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 };
    this._elementFoeKills = { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 };
    this._totalReactions = 0;
    this._reactionCounts = {};
    this._reactionHintShown = false;
    this.selectedFacility = 'turret';
    this.mercenaries = [];
    this.alliedUnits = [];
    this.decals = []; // 地面殘跡 (血漬/焦痕)
    this.destructibles = []; // 街頭可破壞物件 (木箱/補給油桶)
    this.swordFormation = null; // 青霜劍尊的劍陣（萬劍歸宗），Skills.js 施放時建立
    this.signatureFX = [];      // 其餘五脈的技能演出（符火陣/雷劫/丹爐/佛光/血蓮），SignatureFX.js

    // 遊戲性增強系統狀態
    this.hitstopTimer = 0;
    this.redFlash = 0; // Boss 大招紅閃
    this.combo = 0;
    this.comboTimer = 0;
    this.frenzyTimer = 0;
    this.explodableProps = [];
    this.extractionWell = null;
    this.isDaily = false;
    this.dailyConfig = null;

    // 地形機制 (毒霧/地雷/噴發) 與里程碑排程
    this.hazards = [];
    this._mechTimers = {};
    this._shrinkCircle = null;
    this.killMilestoneAt = 100;
    this.timeMilestoneAt = 120;
    this._milestoneIdx = 0; // 里程碑輪播計數 (偶數=舊獎勵, 奇數=祝福)

    // ── 新系統狀態 ──
    this.blessings = [];           // 本局已獲得的祝福 [{id, name, icon}]
    this._pendingBlessings = [];   // 因彈窗衝突而延後的祝福 (回到 PLAYING 再補發)
    this.activeEvent = null;       // 當前進行中的局內事件
    this._eventSchedule = [];      // 預排的事件觸發時間
    this._eventBag = [];           // 事件洗牌袋 (抽完一輪才重置)
    this._recycleTally = 0;        // 累積待提示的回收金幣
    this._lastEliteHitstop = -99;  // 上次精英擊殺頓格的遊戲時間 (未觸發過)
    this._buildHintShown = false;  // 守塔建造引導只提示一次
    this._eventIdx = 0;
    this.activeSynergies = [];     // 當前生效的武器協同 [{id, name, icon}]
    this.merchant = null;          // 當前場上的商人 {x, y, timer, items}
    this._merchantTimer = 0;
    this._merchantBuys = 0;
    this._maxCombo = 0;
    this._damageTaken = 0;
    this._lastHit = null;
    this._dmgBySource = {};
    this._chestsOpened = 0;
    this._evosThisRun = 0;
    this._goldRushTimer = 0;       // 淘金狂潮特殊卡的計時
    this._tempBuffs = [];          // 商人臨時增益 [{id, timer, revert, reapply}]
    this._settled = false;         // 本局是否已結算 (防止重複入帳)
    this._timeStopTimer = 0;       // 時停懷錶：敵方子彈凍結剩餘秒數
    this._settling = false;        // 結算進行中 (防止遞迴)

    // 統計數據
    this.gameTime = 0;
    this.kills = 0;
    this.gold = 0;
    this.boss = null;

    // 局內金幣 reroll：升級三選一花錢重抽；幸運加成天賦放大金幣收入
    this.rerollCost = GAME_CONFIG.REROLL_COST;
    this.metaGoldMul = 1;
    this._shownUpgradeKeys = [];

    // 相機與視差平移
    this.camera = {
      x: 0,
      y: 0,
      shake: 0,
    };

    this.lastTime = performance.now();
    this.perf = this.initPerfHUD();
    this._perfRun = this.newPerfRun();   // 整場效能統計（結算時寫進存檔）

    this.initWindow();
    bindEvents(this);
    this.loop = this.loop.bind(this);

    requestAnimationFrame(this.loop);
  }

  // 整場效能統計（跑一場累積一份，結算時寫進存檔）。
  //
  // 為什麼要做成常駐而不是只掛在 ?perf=1 底下：玩家回報「後期很卡」時，
  // 我們先前只能反問機型與畫質、或請他開 console —— 兩者都拿不到數據。
  // 這份統計讓「卡」變成事後查得到的紀錄：哪一局、第幾秒、幾隻敵人、掉到幾毫秒。
  //
  // 成本控制：每幀只有一次數字比較（見 loop()），刷新紀錄時才多一次
  // performance.now()；寫入 localStorage 只在結算時發生一次。
  newPerfRun() {
    return {
      worstMs: 0, worstUpdateMs: 0, worstRenderMs: 0,
      worstEnemies: 0, worstAt: 0,
      peakEnemies: 0, frames: 0, dpr: 0,
    };
  }

  // 新的一局要從乾淨狀態開始。不清的話，玩家踩過一次例外之後，之後每一局的
  // 效能面板都掛著舊的「✖ 每幀例外 ×N」與舊訊息，紅色告示也一直留在畫面上。
  clearFrameErrors() {
    this.frameError = null;
    this.frameErrorCount = 0;
    this.frameErrorStreak = 0;
    this._fatalEl?.remove();
    this._fatalEl = null;
    // 頓格事件數與最小間隔是「整局」的統計，不跟著新局歸零就會累積到看不懂
    if (this.perf) {
      this.perf.hitstopEvents = 0;
      this.perf.lastHitstopAt = -99;
      this.perf.minHitstopGap = Infinity;
    }
  }

  // 遊戲迴圈連續拋例外時的告示。本身必須絕對安全 —— 它跑在 catch 裡，
  // 若自己再拋一次就會沖出 loop()，連 rAF 鏈都一起弄死。
  showFatalError(err) {
    try {
      if (this._fatalEl) return;
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:auto 0 0 0;z-index:99999;' +
        'background:rgba(30,0,8,0.94);border-top:2px solid #ff0055;color:#ffd9e2;' +
        'font:12px/1.6 ui-monospace,monospace;padding:12px 14px;white-space:pre-wrap;' +
        'word-break:break-all;max-height:45vh;overflow:auto;';
      const where = String(err?.stack || '').split('\n')[1]?.trim() || '';
      box.textContent = '⚠️ 遊戲發生錯誤，畫面已停止更新\n' +
        `${err?.message || err}\n${where}\n`;
      const btn = document.createElement('button');
      btn.textContent = '重新載入';
      btn.style.cssText = 'margin-top:10px;padding:8px 18px;font:inherit;font-size:13px;' +
        'background:#ff0055;color:#fff;border:0;border-radius:6px;';
      btn.onclick = () => location.reload();
      box.appendChild(btn);
      document.body.appendChild(box);
      this._fatalEl = box;
    } catch (_) { /* 告示都掛了就算了，至少別再往上炸 */ }
  }

  // 網址加 ?perf=1 才建立效能面板；沒開就回傳 null，正常遊玩零成本。
  initPerfHUD() {
    if (!new URLSearchParams(location.search).has('perf')) return null;
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;top:0;left:0;z-index:9999;pointer-events:none;' +
      'font:11px/1.45 ui-monospace,monospace;white-space:pre-wrap;color:#00f59b;' +
      'max-width:100vw;box-sizing:border-box;word-break:break-all;' +
      'background:rgba(0,0,0,0.72);padding:6px 9px;border-bottom-right-radius:8px;';
    document.body.appendChild(el);
    return { el, frames: [], update: 0, render: 0, ticks: 0, last: 0,
             hitstopFrames: 0, pausedFrames: 0,
             hitstopEvents: 0, lastHitstopAt: -99, minHitstopGap: Infinity };
  }

  // 效能面板：網址加 ?perf=1 開啟。卡頓時直接截圖就看得出是哪一項爆掉。
  // 每 250ms 才寫一次 DOM，本身的成本可忽略。
  drawPerfHUD(now) {
    const pf = this.perf;
    if (now - pf.last < 250) return;
    pf.last = now;

    const f = pf.frames.sort((a, b) => a - b);
    const med = f.length ? f[f.length >> 1] : 0;
    const worst = f.length ? f[f.length - 1] : 0;
    const ticks = pf.ticks || 1;
    const n = (arr) => arr?.length ?? 0;   // 開始畫面時部分系統尚未建立

    // 這一段窗期內，有多少幀「畫得出來但世界沒在動」
    const total = f.length || 1;
    const frozen = Math.round((pf.hitstopFrames + pf.pausedFrames) / total * 100);

    pf.el.textContent = [
      `${(1000 / (med || 1)).toFixed(0)} fps   幀 ${med.toFixed(1)} / 最差 ${worst.toFixed(0)} ms`,
      `update ${(pf.update / ticks).toFixed(2)}  render ${(pf.render / ticks).toFixed(2)} ms  跑${pf.ticks}幀`,
      `凍結 ${frozen}%  (頓格${pf.hitstopFrames}幀/${pf.hitstopEvents}次 暫停${pf.pausedFrames})`,
      `頓格最小間隔 ${pf.minHitstopGap === Infinity ? '—' : pf.minHitstopGap.toFixed(2) + 's'}  hs ${this.hitstopTimer.toFixed(2)}`,
      `敵 ${n(this.enemies)}  投射 ${n(this.weaponManager?.projectiles)}  敵彈 ${n(this.enemyProjectiles)}`,
      `掉落 ${n(this.dropItems)}  粒子 ${n(this.particles?.particles)}  殘跡 ${n(this.decals)}`,
      `砲塔 ${n(this.turrets)}  傭兵 ${n(this.mercenaries)}  待升級 ${this.pendingLevelUps}`,
      `動態難度 血量 ×${this.spawner.adaptiveHpMul.toFixed(2)}  平均存活 ${this.spawner._lifeAvg.toFixed(1)}s`,
      // 整場統計（與上面「這 250ms 窗期」區分開來）：結算時會寫進存檔
      `本局最差 ${this._perfRun.worstMs.toFixed(0)}ms (u ${this._perfRun.worstUpdateMs.toFixed(1)} / r ${this._perfRun.worstRenderMs.toFixed(1)})`
        + ` 在第 ${this._perfRun.worstAt.toFixed(0)}s、敵 ${this._perfRun.worstEnemies}`,
      `本局峰值敵 ${this._perfRun.peakEnemies}  跑 ${this._perfRun.frames} 幀  dpr ${this._perfRun.dpr}`,
      `狀態 ${this.state}`,
      ...(this.frameErrorCount ? [
        `\n✖ 每幀例外 ×${this.frameErrorCount}`,
        `${this.frameError?.message || this.frameError}`,
        `${String(this.frameError?.stack || '').split('\n')[1]?.trim() || ''}`,
      ] : []),
    ].join('\n');

    pf.frames.length = 0;
    pf.update = 0;
    pf.render = 0;
    pf.ticks = 0;
    pf.hitstopFrames = 0;
    pf.pausedFrames = 0;
    // hitstopEvents / minHitstopGap 刻意不重設 —— 那是整局的統計，
    // 每 250ms 歸零就又變回受幀率影響的量了
  }

  initWindow() {
    const resize = () => this.syncViewportSize();
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);

    // #game-container 有 0.25s 的 width/height 轉場，而且切 orient-* 時**不會**觸發 window.resize。
    // 只讀一次 clientWidth/Height 會拿到「轉場剛開始」的舊尺寸（量到的是上一個狀態），
    // 之後畫面被 CSS 拉成新比例、畫布卻還是舊比例 → 整個畫面拉伸變形。
    // ResizeObserver 會在轉場的每一格回報，最後一定落在真正的尺寸上（裝置轉向、iOS 網址列收合同理）。
    if (typeof ResizeObserver !== 'undefined') {
      const el = document.getElementById('game-container');
      if (el) {
        this._resizeObserver = new ResizeObserver(() => this.syncViewportSize());
        this._resizeObserver.observe(el);
      }
    }

    // 可用階梯 = 裝置 dpr 與 DPR_MAX 之間的所有階（例：dpr 3 → [1, 1.25, 1.5, 2]）。
    // ?dpr=N 可強制指定並鎖定（測試與效能對照用，不會被自動調整）。
    const override = new URLSearchParams(location.search).get('dpr');
    const device = Math.max(1, Math.min(DPR_MAX, window.devicePixelRatio || 1));
    if (override !== null && !Number.isNaN(parseFloat(override))) {
      this._dprSteps = [Math.max(1, Math.min(DPR_MAX, parseFloat(override)))];
      this._dprLocked = true;
    } else {
      this._dprSteps = DPR_STEPS.filter((v) => v <= device);
      if (this._dprSteps.length === 0) this._dprSteps = [1];
    }
    this._dprIdx = this._dprSteps.length - 1;   // 起始取最高階
    this.setOrientation(save.data.settings?.orientation || 'auto');
    resize();
  }

  // 用容器「當下」的實際大小重新同步視野（ResizeObserver 與 resize/orientationchange 都走這裡）。
  // 尺寸沒變就直接離開，避免轉場期間每一格都重算 zoom／重配畫布。
  syncViewportSize() {
    // 裝置實際方向變了、或「窄框擠不擠得下」翻面了（手機轉向、桌面拉視窗、iOS 網址列收合都會），
    // 就重套一次設定：套不套 9:16 窄框與要不要顯示提示，兩件事都得跟著改。
    const physical = this.physicalOrientation();
    if (physical !== this._appliedPhysical
      || this._orientApplied !== this.appliedOrientation(this.orientation, physical)) {
      this.setOrientation(this.orientation || 'auto');
      return true;
    }
    const container = document.getElementById('game-container');
    const sw = container ? container.clientWidth : window.innerWidth;
    const sh = container ? container.clientHeight : window.innerHeight;
    if (sw === this.sw && sh === this.sh) return false;
    this.sw = sw;
    this.sh = sh;
    this.fitView();
    return true;
  }

  // 裝置「實際」的方向，用來判斷設定值有沒有被遵守。優先用 media query：
  // 它看的是 viewport 比例，桌面上把視窗拉成直向也會正確回報。
  physicalOrientation() {
    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(orientation: portrait)');
      if (mq) return mq.matches ? 'portrait' : 'landscape';
    }
    return window.innerHeight > window.innerWidth ? 'portrait' : 'landscape';
  }

  // 真正要套在容器上的方向。設定 16:9 / 9:16 但裝置是另一個方向時，窄框會退化成幾百像素寬的直條
  // （HUD 與右側按鈕全部擠在一起）—— 只有**真的擠不下**（寬度 < 320px）才退回 'auto'（整張畫面）。
  // 桌面上把視窗拉成直向、想看 9:16 版面（寬度仍有 450px 左右）的行為維持不變。
  appliedOrientation(orient, physical = this.physicalOrientation()) {
    if (!orient || orient === 'auto') return 'auto';
    const vw = window.innerWidth || this.sw || 0;
    const vh = window.innerHeight || this.sh || 0;
    const boxW = orient === 'portrait' ? Math.min(vw, (vh * 9) / 16) : vw;
    return orient !== physical && boxW < 320 ? 'auto' : orient;
  }

  // 設定方向與裝置實際方向不符時的提示。文字傳空字串＝隱藏。
  showOrientationHint(text) {
    let el = document.getElementById('orient-hint');
    if (!text) {
      if (el) el.classList.remove('show');
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'orient-hint';
      const icon = document.createElement('span');
      icon.className = 'oi-icon';
      icon.textContent = '📱';
      const msg = document.createElement('span');
      msg.className = 'oi-text';
      el.append(icon, msg);
      document.body.appendChild(el);
    }
    const msg = el.querySelector('.oi-text');
    if (msg) msg.textContent = text;
    el.classList.add('show');
    // 講一次就夠了，別一直擋在畫面下方
    clearTimeout(this._orientHintTimer);
    this._orientHintTimer = setTimeout(() => this.showOrientationHint(''), 10000);
  }

  // 螢幕視野方向設定 (橫屏 / 竪屏 / 自動)
  setOrientation(orient = 'auto') {
    this.orientation = orient;
    const container = document.getElementById('game-container');
    const body = document.body;

    // 設定 16:9 / 9:16 但裝置是另一個方向時，窄框會退化成幾百像素寬的直條（HUD 與右側按鈕全部擠在一起）。
    // 真的擠不下就改用整張畫面（＝自動版面）並顯示提示；裝置轉回設定方向、或視窗變大就自動恢復。
    const physical = this.physicalOrientation();
    const applied = this.appliedOrientation(orient, physical);
    const cramped = orient !== 'auto' && applied !== orient;
    this._appliedPhysical = physical;
    this._orientApplied = applied;

    body.classList.remove('orient-landscape', 'orient-portrait', 'orient-auto');
    container?.classList.remove('orient-landscape', 'orient-portrait', 'orient-auto');

    body.classList.add(`orient-${applied}`);
    container?.classList.add(`orient-${applied}`);

    const label = { landscape: '橫屏', portrait: '竪屏' };
    this.showOrientationHint(cramped
      ? `螢幕現在是${label[physical]}，與設定的「${label[orient]}」不符 —— 先用自動版面，轉回${label[orient]}就恢復`
      : '');

    // 行動全螢幕 / PWA 螢幕方向鎖定 API（鎖成功時裝置會真的轉過去，上面的不符狀態也隨之解除）
    if (window.screen?.orientation?.lock) {
      if (orient === 'landscape') {
        window.screen.orientation.lock('landscape').catch(() => {});
      } else if (orient === 'portrait') {
        window.screen.orientation.lock('portrait').catch(() => {});
      } else {
        window.screen.orientation.unlock?.();
      }
    }

    const c = container || document.body;
    this.sw = c.clientWidth || window.innerWidth;
    this.sh = c.clientHeight || window.innerHeight;
    this.fitView();
  }

  // 主堡倒塌：4 格動畫（每格 COLLAPSE_FRAME 秒），每倒一格再炸一次，最後停在廢墟一下才結算
  updateCoreCollapse(dt) {
    const c = this.core;
    this._coreCollapse += dt;
    c.deathT = this._coreCollapse;
    c.update(dt);
    this.particles.update(dt);
    if (this.camera.shake > 0) this.camera.shake *= 0.9;
    const step = Math.floor(this._coreCollapse / COLLAPSE_FRAME);
    if (step > this._collapseStep && step < 4) {
      this._collapseStep = step;
      const ox = (Math.random() - 0.5) * 90;
      const oy = (Math.random() - 0.5) * 40 - 30;
      this.particles.createExplosion(c.x + ox, c.y + oy, 120);
      sound.playExplosion();
      this.camera.shake = Math.max(this.camera.shake, 14);
    }
    if (this._coreCollapse >= COLLAPSE_FRAME * 4 + 0.8) {
      this._coreCollapse = null;
      this.handleGameOver(false);
    }
  }

  // 守塔的「遊玩視角」縮放：地圖寬度塞滿畫面後再放大一點點。
  // 守塔的「遊玩視角」縮放：大幅放大顯示比例，看清建築、小兵、地基與戰鬥特效細節。
  // 不再強行把整張地圖塞進單一畫面，玩家透過拖曳平移瀏覽全圖戰局。
  tdPlayZoom() {
    const b = worldBounds();
    if (!b) return 1;
    const shortEdge = Math.min(this.sw, Math.max(300, this.sh - TD_HUD_PAD));
    const targetZoom = shortEdge / TD_BASE_VIEW_SPAN;
    return Math.max(0.85, Math.min(1.40, targetZoom));
  }

  // 開場導覽的「全覽」用：兩軸都塞得進畫面（＝舊版的 fit 兩軸）
  tdFitAllZoom() {
    const b = worldBounds();
    if (!b) return 1;
    return Math.max(TD_MIN_ZOOM, Math.min(TD_MAX_ZOOM, this.sw / (b.maxX - b.minX), (this.sh - TD_HUD_PAD) / (b.maxY - b.minY)));
  }

  // 只改縮放（守塔導覽逐格插值用）：vw/vh 與 VIEW 是「畫面看得到的世界寬高」，必須一起重算
  setTdZoom(z) {
    this.zoom = Math.max(TD_MIN_ZOOM, Math.min(TD_MAX_ZOOM, z));
    this.vw = this.sw / this.zoom;
    this.vh = this.sh / this.zoom;
    VIEW.w = this.vw;
    VIEW.h = this.vh;
    this._applyCanvasSize();
  }

  // 鏡頭縮放：守塔關拉遠看整張圖，其他模式 1:1。
  // sw/sh 是螢幕邏輯像素；vw/vh 是「畫面看得到的世界寬高」(= 螢幕 ÷ 縮放)，
  // 所有繪製、剔除、相機置中都用 vw/vh，所以縮放只要在畫布變換矩陣乘一次就好。
  fitView() {
    this.setTdZoom(this.td ? this.tdPlayZoom() : 1);
    if (this.td) this.clampCamera();
  }

  // 守塔：鏡頭不跟主角。地圖比畫面小 → 置中固定；比畫面大 → 夾在地圖內（拖曳平移見 Menu.js）
  clampCamera() {
    const b = worldBounds();
    const fit = (lo, hi, span, v) => (hi - lo <= span ? (lo + hi - span) / 2 : Math.max(lo, Math.min(hi - span, v)));
    this.camera.x = fit(b.minX, b.maxX, this.vw, this.camera.x);
    this.camera.y = fit(b.minY - TD_HUD_PAD / this.zoom, b.maxY, this.vh, this.camera.y);   // 上緣多讓出 HUD 的高度
  }

  // 螢幕座標（clientX/Y）→ 世界座標（考量畫布可能在寬螢幕/直屏下置中偏移）
  screenToWorld(sx, sy) {
    const rect = this.canvas.getBoundingClientRect();
    const cx = sx - rect.left;
    const cy = sy - rect.top;
    return { x: cx / this.zoom + this.camera.x, y: cy / this.zoom + this.camera.y };
  }

  // 依目前階梯套用畫布解析度（sw/sh 是螢幕邏輯像素，畫布乘上 dpr；再乘鏡頭縮放）
  _applyCanvasSize() {
    if (!this.canvas || !this.ctx) return;
    const dpr = (this._dprSteps && this._dprSteps[this._dprIdx]) || 1;
    this.dpr = dpr;
    // 尺寸以畫布自己的 CSS 方框為準：#gameCanvas 是 width/height:100%，它「永遠」等於容器當下的實際大小。
    // 若改用先前記下的 sw/sh，只要曾經量到轉場中途的尺寸，畫布比例就和 CSS 比例不一致 = 畫面被拉伸。
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.round((rect.width || this.sw || window.innerWidth) * dpr);
    const h = Math.round((rect.height || this.sh || window.innerHeight) * dpr);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const z = dpr * (this.zoom || 1);
    this.ctx.setTransform(z, 0, 0, z, 0, 0);
    // 暫停/結算中改變解析度時補畫一幀，避免畫布留白
    if (this.player && this.camera && this.state !== 'PLAYING') this.render();
  }

  // 累積每幀的 update+render 耗時，每 DPR_SAMPLE 幀結算一次
  _trackFrame(ms) {
    this._dprAcc = (this._dprAcc || 0) + ms;
    this._dprN = (this._dprN || 0) + 1;
    if (this._dprN < DPR_SAMPLE) return;
    const avg = this._dprAcc / this._dprN;
    this._dprAcc = 0;
    this._dprN = 0;
    this._adaptDpr(avg);
  }

  // 真的跟不上就降階；降階後長期有餘裕才升回（升階要連續 DPR_UP_STREAK 次）
  // 孵化／裂解的上限：跟著 Spawner 目前的上限走（低階裝置會被調低）
  hatchCap() {
    return (this.spawner ? this.spawner.maxEnemies : MAX_ENEMIES) - HATCH_MARGIN;
  }

  _adaptDpr(avgMs) {
    // 解析度已到底 (或裝置本來就 1×) 仍然太慢 → 先把粒子上限減半，再不行才把敵人上限降到
    // LOW_END_MAX_ENEMIES（只擋新生成，場上已有的不會消失）；有餘裕時反序恢復（先敵人、再粒子）
    const ps = this.particles;
    const sp = this.spawner;
    if (ps && !this._dprLocked && this._dprIdx === 0) {
      if (avgMs > DPR_DOWN_MS && ps.cap === MAX_PARTICLES) {
        ps.cap = MAX_PARTICLES / 2;
        return;
      }
      if (avgMs > DPR_DOWN_MS && sp && sp.maxEnemies === MAX_ENEMIES) {
        sp.maxEnemies = LOW_END_MAX_ENEMIES;
        return;
      }
      if (avgMs < DPR_UP_MS && sp && sp.maxEnemies !== MAX_ENEMIES) {
        sp.maxEnemies = MAX_ENEMIES;
        return;
      }
      if (avgMs < DPR_UP_MS && ps.cap !== MAX_PARTICLES) {
        ps.cap = MAX_PARTICLES;
        return;
      }
    }
    const steps = this._dprSteps;
    if (!steps || this._dprLocked || steps.length <= 1) return;
    if (avgMs > DPR_DOWN_MS && this._dprIdx > 0) {
      this._dprIdx--;
      this._dprFastStreak = 0;
      this._applyCanvasSize();
      return;
    }
    if (avgMs < DPR_UP_MS && this._dprIdx < steps.length - 1) {
      this._dprFastStreak = (this._dprFastStreak || 0) + 1;
      if (this._dprFastStreak >= DPR_UP_STREAK) {
        this._dprFastStreak = 0;
        this._dprIdx++;
        this._applyCanvasSize();
      }
    } else {
      this._dprFastStreak = 0;
    }
  }


  // 戰術閃避翻滾
  triggerDash() {
    if (this.state !== 'PLAYING' || !this.player) return;
    if (this.player.dash(this.input.vector)) {
      this.camera.shake = Math.max(this.camera.shake, 4);
      this.ui.updateDash(this.player.dashMaxTimer ? this.player.dashTimer / this.player.dashMaxTimer : 0);
    }
  }

  // 砲塔專精進化 (消耗 50 金幣)

  // 僱傭傭兵 (局內金幣消耗；最多 MERC.maxCount 名，費用隨人數成長)

  get mercCost() {
    const n = this.mercenaries.length;
    return n >= MERC.maxCount ? null : MERC.baseCost + MERC.costGrowth * n;
  }

  // 傭兵 AI 更新：跟隨/索敵開火 + 被敵人啃食；陣亡清掉

  // 啟動每日挑戰。固定跑生存者模式 —— 每日挑戰的賣點是「同一天所有人條件一致」，
  // 讓它跟著當前選的模式跑就破功了。

  // 實際生效的金幣乘數 (夾在上限內)。metaGoldMul 本身不夾 —— 淘金潮是 ×2 後再 ÷2
  // 還原，先夾住會把還原算錯。

  // 打擊微頓挫 (Hitstop)
  triggerHitstop(duration = 0.05) {
    this.hitstopTimer = Math.max(this.hitstopTimer, duration);
    if (this.perf) {
      // 面板原本只數「頓格幀數」，但一次 0.08 秒的 Boss 頓格在 10fps 下就佔 5 幀，
      // 看起來像五次精英頓格洗版。改為同時記錄事件數與最小間隔 —— 這兩個量與
      // 幀率無關，才分得出「偶爾一次」和「洗版」。
      const gap = this.gameTime - this.perf.lastHitstopAt;
      if (this.perf.hitstopEvents > 0) {
        this.perf.minHitstopGap = Math.min(this.perf.minHitstopGap, gap);
      }
      this.perf.hitstopEvents++;
      this.perf.lastHitstopAt = this.gameTime;
    }
  }

  // 連擊計算與狂潮觸發
  addCombo() {
    this.combo++;
    this.comboTimer = 3.6;
    this._maxCombo = Math.max(this._maxCombo, this.combo);
    if (this.combo === 30 || (this.combo > 30 && (this.combo - 30) % 25 === 0)) {
      this.frenzyTimer = 7.5;
      sound.playEvoFanfare();
      this.particles.createShockwave(this.player.x, this.player.y, 160, '#00e5ff');
      this.ui.say('🔥 連擊狂潮！急速射擊！', '#00e5ff', 2.2);
    }
    this.ui.updateCombo(this.combo, this.frenzyTimer > 0);
  }

  // 初始化全圖可引爆場景物件

  // 引爆場景油桶/載具

  // ── 惡魔城式地圖街頭可破壞物件 (木箱/補給油桶) ──



  // ── 惡魔城式 9 大經典戰術消費道具效果啟動 ──
  activateConsumable(id) {
    if (!this.player || this.player.isDead) return;
    const cDef = CONSUMABLE_ITEMS[id];
    if (!cDef) return;

    switch (id) {
      case 'potion': {
        // 比例回血：固定 80 在後期 (天賦/裝備堆高最大生命) 只剩一小口
        const amt = Math.max(cDef.value, Math.round(this.player.maxHp * 0.35));
        this.player.heal(amt);
        sound.playGem();
        this.particles.createShockwave(this.player.x, this.player.y, 110, '#ff3366');
        this.particles.createDamageText(this.player.x, this.player.y, `+${amt} HP`, false);
        this.ui.say(`🍷 恢復藥水：生命恢復 +${amt}！`, '#ff3366', 2.0);
        break;
      }

      case 'elixir':
        this.player.heal(this.player.maxHp);
        this.player.shield = Math.max(this.player.shield, this.player.maxShield || 100);
        sound.playEvoFanfare();
        this.particles.createShockwave(this.player.x, this.player.y, 160, '#ffd700');
        this.particles.createDamageText(this.player.x, this.player.y, 'FULL RESTORE!', false);
        this.ui.say('✨ 高級萬靈藥：HP 與護盾全滿！', '#ffd700', 3.0);
        break;

      case 'atk_potion':
        this.player.atkPotionTimer = Math.max(this.player.atkPotionTimer, cDef.duration || 15);
        sound.playEvoFanfare();
        this.particles.createShockwave(this.player.x, this.player.y, 130, '#ff4d4d');
        this.ui.say('⚔️ 力量藥水：15 秒內攻擊力 +40%！', '#ff4d4d', 2.5);
        break;

      case 'shield_potion':
        this.player.shieldPotionTimer = Math.max(this.player.shieldPotionTimer, cDef.duration || 15);
        sound.playEvoFanfare();
        this.particles.createShockwave(this.player.x, this.player.y, 130, '#4da6ff');
        this.ui.say('🛡️ 鐵壁藥水：15 秒內受傷減免 50%！', '#4da6ff', 2.5);
        break;

      case 'luck_potion':
        this.player.luckPotionTimer = Math.max(this.player.luckPotionTimer, cDef.duration || 20);
        sound.playEvoFanfare();
        this.particles.createShockwave(this.player.x, this.player.y, 130, '#33ff99');
        this.ui.say('🍀 幸運藥水：20 秒暴擊率 +25% & 金幣加倍！', '#33ff99', 2.5);
        break;

      case 'stopwatch': {
        // 秒數改讀資料表 (原本硬寫 5.0，與表上的 3.5 不符)，並且真的把敵方子彈
        // 一起停住 —— 說明與 README 都寫了「與敵方子彈」，但先前只暈敵人。
        const dur = cDef.duration || 5;
        sound.playExplosion();
        this.camera.shake = Math.max(this.camera.shake, 10);
        this.particles.createShockwave(this.player.x, this.player.y, 280, '#00ffff');
        for (const e of this.enemies) {
          e.applyStun(dur);
        }
        this._timeStopTimer = dur;
        this.ui.say(`⏱️ 時停懷錶：全場時間凍結 ${dur} 秒！`, '#00ffff', 3.0);
        break;
      }

      case 'holy_water': {
        // 傷害跟雜兵血量曲線走：固定 260 在 8 分鐘 (血量 ×8) 之後連一隻步兵都清不掉
        const dmg = Math.round(cDef.value * enemyScale(this.gameTime, this.level, this.rules).hp);
        sound.playExplosion();
        this.camera.shake = Math.max(this.camera.shake, 12);
        this.particles.createExplosion(this.player.x, this.player.y, 240, true);
        this.particles.createShockwave(this.player.x, this.player.y, 250, '#b3ecff');
        for (const e of this.enemies) {
          const d = Math.hypot(e.x - this.player.x, e.y - this.player.y);
          if (d <= 240 + e.radius) {
            e.takeDamage(dmg, 12, this.player.x, this.player.y);
            this.particles.createEnemyDamageText(e, dmg, true);
          }
        }
        this.ui.say('🍶 聖水淨化：惡靈全數退散！', '#b3ecff', 2.5);
        break;
      }

      case 'manna_prism':
        sound.playEvoFanfare();
        this.particles.createShockwave(this.player.x, this.player.y, 200, '#d966ff');
        // 冷卻是存在每把武器自己的 cooldownTimer 上，WeaponManager 沒有 cooldowns
        // 這個 Map —— 原本的 cooldowns.clear() 必定拋 TypeError，而這裡跑在
        // update() 的 try/catch 內，一炸就整局凍結 (畫面停住、音效照常)。
        for (const w of this.weaponManager.weapons.values()) w.cooldownTimer = 0;
        this.player.dashTimer = 0;
        this.ui.say('💎 曼納稜晶：全武裝冷卻歸零，立即重置！', '#d966ff', 2.5);
        break;

      case 'magic_ticket': {
        sound.playGem();
        sound.playEvoFanfare();
        for (const d of this.dropItems) {
          d.isAttracted = true;
        }
        const gold = Math.round((cDef.value + (this.gameTime / 60) * 25) * facilityGoldMul(this)); // 每分鐘 +25
        this.gold += gold;
        this.particles.createShockwave(this.player.x, this.player.y, 220, '#ffcc00');
        this.particles.createDamageText(this.player.x, this.player.y, `+${gold} 🪙`, false);
        this.ui.say(`🎫 魔法門票：全圖寶石磁吸 + ${gold} 🪙！`, '#ffcc00', 2.5);
        break;
      }
    }
  }

  // 道具自動使用：每 0.25 秒檢查一次口袋道具的觸發條件 (條件說明寫在 CONSUMABLE_ITEMS[].auto)。
  // 用過之後冷卻 1.5 秒，避免同款兩瓶在同一個危機裡連灌。
  updateAutoPocket(dt) {
    const p = this.player;
    if (!p.pockets.some(Boolean) || save.data.settings.autoPocket === false) return;
    this._autoPocketTimer = (this._autoPocketTimer || 0) - dt;
    if (this._autoPocketTimer > 0) return;
    this._autoPocketTimer = 0.25;
    const ctx = this.autoUseContext();
    // 兩格都符合時先用第 1 格；一次只用一個，下一個等冷卻結束再判斷
    const slot = p.pockets.findIndex((s) => s && AUTO_USE[s.id]?.(ctx));
    if (slot >= 0) {
      this.usePocketItem(slot);
      this._autoPocketTimer = 1.5;
    }
  }

  // ponytail: 每次檢查掃一遍全場敵人 (0.25 秒一次、最多 250 隻)，不必動用碰撞網格
  autoUseContext() {
    const p = this.player;
    let near220 = 0, near260 = 0, near400 = 0, near500 = 0, bossNear = false;
    for (const e of this.enemies) {
      if (e.isDead) continue;
      const d2 = (e.x - p.x) ** 2 + (e.y - p.y) ** 2;
      if (e.isBoss && d2 < 600 * 600) bossNear = true;
      if (d2 < 500 * 500) near500++; else continue;
      if (d2 < 400 * 400) near400++;
      if (d2 < 260 * 260) near260++;
      if (d2 < 220 * 220) near220++;
    }
    let bullets = 0;
    for (const b of this.enemyProjectiles) if ((b.x - p.x) ** 2 + (b.y - p.y) ** 2 < 200 * 200) bullets++;
    return { hp: p.hp / p.maxHp, near220, near260, near400, near500, bossNear, bullets, drops: this.dropItems.length };
  }

  usePocketItem(slot = 0) {
    if (this.state !== 'PLAYING' || !this.player || this.player.isDead) return;
    const pockets = this.player.pockets;
    const s = pockets[slot];
    if (!s) return;

    this.activateConsumable(s.id);
    s.count--;
    if (s.count <= 0) pockets[slot] = null;
    this.ui.updatePockets(pockets);
  }

  // 拾取幸運補給箱抽獎
  openLuckyChest() {
    this._chestsOpened++;
    this.state = 'CHEST_MODAL';
    sound.pauseBGM();
    sound.playEvoFanfare();

    const roll = Math.random();
    const count = roll < 0.2 ? 1 : roll < 0.85 ? 3 : 5;

    const rewardPool = [
      { name: '金幣大獎', desc: '+120 🪙 戰備金', icon: '🪙', isGold: true, apply: () => { this.gold += Math.round(120 * facilityGoldMul(this)); } },
      { name: '急救補給包', desc: '+45 HP 治療', icon: '🩹', apply: () => { this.player.heal(45); } },
      { name: '超導磁石', desc: '瞬間吸收全圖寶石', icon: '🧲', apply: () => { for (const d of this.dropItems) d.isAttracted = true; } },
      { name: '基因碎片', desc: '+35 🧬 密鑰', icon: '🧬', apply: () => { save.data.dna += 35; save.flush(); } },
      { name: '全頻震盪波', desc: '全螢幕重創（非首領 60% 當前生命）', icon: '💣', apply: () => {
        // 與掉落物／核彈卡／里程碑共用 BOMB_TUNING，不再是一擊抹除
        for (const e of this.enemies) {
          if (!e.isBoss) {
            const dmg = Math.max(BOMB_TUNING.fieldDamageMin, e.hp * BOMB_TUNING.fieldDamageRatio);
            e.takeDamage(dmg, BOMB_TUNING.knockback, this.player.x, this.player.y);
          } else {
            e.takeDamage(BOMB_TUNING.bossDamage, BOMB_TUNING.knockback, this.player.x, this.player.y);
          }
        }
      }},
    ];

    // 可升級的既有武器 (不含超武；level 已滿的也排除)
    const hasUpgradeable = () => {
      for (const [id, item] of this.weaponManager.weapons) {
        const def = WEAPONS[id];
        if (def && !item.isEvo && item.level < def.maxLevel) return true;
      }
      return false;
    };
    if (hasUpgradeable()) {
      rewardPool.push({
        name: '武器突變',
        desc: '隨機在場武器立即升級 +1',
        icon: '⚡',
        apply: () => {
          const list = [];
          for (const [id, item] of this.weaponManager.weapons) {
            const def = WEAPONS[id];
            if (def && !item.isEvo && item.level < def.maxLevel) list.push(id);
          }
          if (list.length > 0) {
            const wid = list[Math.floor(Math.random() * list.length)];
            this.weaponManager.upgradeWeapon(wid);
            this.ui.updateSkillSlots(this.weaponManager);
          } else {
            this.gold += Math.round(120 * facilityGoldMul(this));
          }
        }
      });
    }

    const pickedRewards = [];
    for (let i = 0; i < count; i++) {
      const rw = rewardPool[Math.floor(Math.random() * rewardPool.length)];
      pickedRewards.push(rw);
    }

    this.ui.showLuckyChest(count, pickedRewards, () => {
      for (const r of pickedRewards) {
        r.apply();
      }
      sound.resumeBGM();
      this.ui.updateHUD(this.player, this.gameTime, this.kills, this.gold);
      this.ui.updateBuildBtn(this.gold, this.turretCost);
      this.particles.createShockwave(this.player.x, this.player.y, 160, '#ffd60a');
      this.continueAfterLevelUp();
    });
  }

  // 主選單特工卡 (含 DNA 解鎖與武器流派型態選擇)

  // 切模式：解鎖清單與最佳紀錄都依模式而分，所以要連帶重繪關卡卡片




  // 結算畫面 → 回主選單：清掉戰局殘留並重繪選單 (DNA 等資料已由 recordRun 更新)

  // 把局外天賦＋裝備加成套進這一局的玩家身上。
  //
  // 為什麼拆成「meta（跨局，每局唯一一次）」與「run（單局，每次被動重算都要重套）」：
  // 舊寫法把局外加成直接寫進 p.damageMultiplier / p.speedMultiplier / p.magnetMultiplier，
  // 6 行之後 applyPassives() 又把這幾個欄位從頭重算 —— 只因為 applyPassives 剛好記得
  // 讀回 metaDmg / baseSpeedMul / baseMagnet 才活著。這種「靠對方記得補回來」的耦合，
  // 每加一個欄位就會靜默失效一次。現在有了唯一的套用點 WeaponManager.applyPassives()：
  //   damageMultiplier = 1 + meta.dmg + 被動
  //   speedMultiplier  = 角色基礎 + meta.speed（再乘單局加成）
  //   cdrMultiplier    = 被動 × (1 - meta.cdr)…
  applyMetaTalents() {
    const t = metaBonuses(save.data.talents);
    const g = gearBonuses(save.data.stash, save.data.equipped);
    const c = charLevelBonuses(save.charLevel(this.characterId)); // 特工等級 (每位特工各自)
    // 角色的基礎移速／磁力先存成獨立欄位：applyPassives 每次都用它重算，
    // 所以 meta 加成不會在每次升級時被疊第二次。
    const p = this.player;
    p.runMuls = { speed: 1, magnet: 1 };
    p.meta = {
      dmg: t.dmg + g.dmg + c.dmg,
      hp: t.hp + g.hp + c.hp,
      speed: t.speed + g.speed,
      magnet: t.magnet + g.magnet,
      gold: t.gold + g.gold,
      cdr: g.cdr,
      crit: g.crit,
      critdmg: g.critdmg,
      armor: g.armor + c.armor,
      exp: g.exp,
    };
    // 傳奇特效的屬性加成（音速突進／引力漩渦／極限超頻）走另一桶：
    // 它們在引擎裡是加到最終倍率，不是加在角色基礎值上。收進 p.legendary 之後，
    // applyPassives 每次都能重算出相同結果 —— 舊寫法是直接改 speedMultiplier，
    // 然後被同一輪的 applyPassives 蓋掉（實測 speedMul 一直是 1.0）。
    p.legendary = { cdr: 0, speed: 0, magnet: 0, ...(g.legendary || {}) };
    this.gearEffects = g.effects || [];
    // 金幣乘數分兩層：metaGoldMul 是「局外＋模式」的常駐倍率，runGoldMul 放單局興奮劑。
    // 為什麼要分開：舊寫法把興奮劑直接乘進 metaGoldMul，而 applyMetaTalents 開局會用
    // 天賦重算這個欄位 —— 等於同一劑興奮劑乘了兩次，而且每次重算都會再乘一次。
    this.metaGoldMul = (1 + (p.meta.gold || 0)) * (this.mode ? this.mode.goldMul : 1);
    this.runGoldMul = 1;
    // 緊急復甦天賦：每局 1 次；Lv2 回滿並震退周圍
    p.revivesLeft = t.revive > 0 ? 1 : 0;
    p.reviveFull = t.revive >= 2;
    this.weaponManager.applyPassives();
  }

  // 緊急復甦觸發（Player.takeDamage 在致死時呼叫）：特效、提示；Lv2 把附近的雜兵與子彈清開
  onPlayerRevive(full) {
    const p = this.player;
    this.camera.shake = Math.max(this.camera.shake, 14);
    this.particles.createShockwave(p.x, p.y, full ? 300 : 160, '#ffd166');
    this.ui.say(full ? '💫 緊急復甦！生命全滿並震退周圍敵人！' : '💫 緊急復甦！回復 50% 生命！', '#ffd166', 3);
    if (!full) return;
    for (const e of this.enemies) {
      if (e.isDead || e.isBoss) continue;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < 260) {
        e.x += (dx / d) * (260 - d + 40);
        e.y += (dy / d) * (260 - d + 40);
      }
    }
    this.enemyProjectiles = this.enemyProjectiles.filter((b) => Math.hypot(b.x - p.x, b.y - p.y) > 300);
  }

  // 出擊規則卡的屬性效果（封印／跳過／刷新費用在本局狀態重置時處理）。
  // 每一項都寫進「會被 applyPassives 重算時保留」的欄位：modeDmgMul、baseDamageTaken、
  // runMuls、blessing.exp、runCardCdrMul —— 直接改最終倍率會在第一次升級時被洗掉。
  applyRunCard() {
    const eff = this.runCard && this.runCard.effect;
    if (!eff) return;
    const p = this.player;
    if (eff.dmgMul) p.modeDmgMul = (p.modeDmgMul || 1) * eff.dmgMul;
    if (eff.damageTaken) p.baseDamageTaken = (p.baseDamageTaken || 1) * eff.damageTaken;
    if (eff.pierce) p.bonusPierce = (p.bonusPierce || 0) + eff.pierce;
    if (eff.cdMul) p.runCardCdrMul = eff.cdMul;
    if (eff.gold) this.runGoldMul = (this.runGoldMul || 1) * eff.gold;
    if (eff.exp) p.blessing.exp += eff.exp;
    if (eff.magnet) this.applyRunMul('magnet', eff.magnet);
    if (eff.speed) this.applyRunMul('speed', eff.speed);
    if (eff.maxHp) p.charMaxHp = Math.max(20, Math.round(p.charMaxHp * eff.maxHp));
  }

  // 單局加成（興奮劑、每日詞綴）：一律乘在這個倍率上，不直接改 baseSpeedMul，
  // 才不會在「升級 → applyPassives 重算」時被重置掉。
  applyRunMul(stat, mul) {
    const p = this.player;
    if (!p.runMuls) p.runMuls = { speed: 1, magnet: 1 };
    p.runMuls[stat] = (p.runMuls[stat] || 1) * mul;
  }

  start(isDaily = false) {
    this.isDaily = isDaily;
    this.dailyConfig = isDaily ? (this.dailyConfig || getDailyChallenge()) : null;
    // 出擊規則卡：每日挑戰不套用（比的是同一套規則）
    this.runCard = (!isDaily && RUN_CARDS[save.data.runCard]) || null;

    sound.ensureContext();
    const activeLevelId = this.modeId === 'towerDefense' ? 'td' : (this.isDaily ? this.dailyConfig.levelKey : this.levelId);
    sound.startBGM(activeLevelId);

    this.level = LEVELS[activeLevelId] || LEVELS.street;
    // 關卡常駐規則 × 每日挑戰詞綴 → 合併成單一份係數，Spawner 與各注入點共用
    // 全域難度疊在關卡規則上；每日挑戰固定標準難度，成績才可比
    // 難度是「每個模式各自一份」（v91，見 save.js 的 DIFF_KEYS）：守塔有自己的難度與解鎖進度，
    // 不會被生存者的選擇左右 —— 生存者選地獄不該讓守塔第一關也吃地獄倍率。
    // 選到尚未解鎖的難度（例如舊設定）時退回最簡單的難度
    const diffMode = this.modeId;
    const wantDiff = save.difficultyOf(diffMode);
    const diffKey = this.isDaily ? 'normal'
      : (save.difficultyUnlocked(wantDiff, diffMode) ? wantDiff : 'easy');
    this.diffKey = diffKey;
    this.difficulty = (!this.isDaily && DIFFICULTIES[diffKey]) || DIFFICULTIES.normal;
    this.rules = mergeRules(this.level.rules, this.difficulty, ...(this.isDaily ? this.dailyConfig.modifiers : []),
      this.runCard && this.runCard.rules);   // 規則卡的生成密度／雜兵血量（屍潮）
    this.spawner.setLevel(activeLevelId, this.rules);
    this._eliteHeal = 0; // 每日「吸血盛宴」用，開局先清掉上一局的殘留

    // 模式：守塔在場中央生出基地核心，玩家開場站在核心下方讓出位置
    this.mode = getMode(this.modeId);
    setWorldBounded(!!this.mode.boundedMap, this.level.bounds);   // 生存者：無限地圖；守塔：關卡自己的地圖矩形
    this._recycleTimer = 0;
    this._recycleFrom = null;
    // 守塔關卡的核心血量就是命數（漏一隻扣 LEAK 條，見核心區塊）
    this.core = this.mode.core ? new Core({ ...this.mode.core, hp: this.level.td ? (this.level.lives || TD_LIVES) : this.mode.core.hp }) : null;
    const spawnY = this.core ? this.core.y + this.core.radius + 90 : 0;
    this.player = new Player(this.core ? this.core.x : 0, spawnY, this.characterId);
    setGearTheme(this.characterId);
    this.player.game = this;
    this.td = this.level.td && this.core ? new TowerDefense(this) : null;   // 守塔：路線＋分波
    initTwist(this);   // 關卡玩法規則（隧道／濃霧／沙暴），要在 td 決定之後
    initAltar(this);   // 挑戰祭壇（生存者模式）
    initBounty(this);  // 動態戰術懸賞（生存者模式）
    if (this.td) {
      setWorldBounded(!!this.mode.boundedMap, this.level.bounds);   // 配合橫屏/竪屏動態 bounds 重新綁定世界邊界
      this.core.isLives = true;   // HUD 改顯示成命數膠囊（UI.updateCoreHUD）
      this.core.spriteKey = this.level.base || 'base_keep';   // 主堡貼圖（Core.drawSprite）
    }
    this.fitView();   // 守塔拉遠看整張圖；其他模式還原 1:1
    this.weaponManager = new WeaponManager(this.player);
    // 武器系統也要能呼叫回遊戲層 (宙斯連鎖閃電 game.chainShock、商人臨時增益
    // 在被動重算後補回)。先前只設了 player.game，WeaponManager 自己讀的
    // this.game 永遠是 null，於是 `this.game?.chainShock(...)` 靜默不執行 ——
    // 宙斯型態的連鎖電弧從來沒有生效過。
    this.weaponManager.game = this;
    // 升級卡「新武器」只從已解鎖的武器抽（通關關卡解鎖）；每日挑戰大家條件一致，開放全部
    this.weaponManager.weaponPool = this.isDaily ? null : save.unlockedWeapons();
    // 特工專屬武器（WEAPONS[id].exclusiveTo）不靠通關解鎖，選了那位特工就開放
    if (this.weaponManager.weaponPool) {
      for (const [id, def] of Object.entries(WEAPONS)) if (def.exclusiveTo === this.characterId) this.weaponManager.weaponPool.add(id);
    }
    this.applyMetaTalents();
    this.player.modeDmgMul = this.mode.weaponMul;
    this.weaponManager.applyPassives();

    // 戰術興奮劑 (單局戰備加成) 注入套用
    // 只讀不消耗：真正扣除留到 handleGameOver，開局秒退/放棄才不會白白吃掉戰備
    const activeBoosters = [...(save.data.boosters || [])];
    if (activeBoosters.length > 0) {
      // 一律照 SHOP_BOOSTERS[id].effect 套用：先前這裡把 0.15 / 1.3 / 0.10 / 100 等數字
      // 各寫一份，黑市說明改了程式沒改就會變成「說明與實際不符」。
      // 同一種多劑時清單裡就有多筆，逐筆套用即為疊加（護盾也因此改成累加，不是覆寫）。
      const names = new Map();
      for (const bId of activeBoosters) {
        const booster = SHOP_BOOSTERS[bId];
        const eff = booster && booster.effect;
        if (!eff) continue;
        // 走 applyRunMul 而不是直接改 speedMultiplier / magnetMultiplier：
        // 那兩個欄位每次 applyPassives 都會從 base × runMuls 重算，直接改會在
        // 下一次升級時被抹掉（同一劑興奮劑只生效到第一次升級為止）。
        if (eff.speed) this.applyRunMul('speed', 1 + eff.speed);
        if (eff.pierce) this.player.bonusPierce = (this.player.bonusPierce || 0) + eff.pierce;
        if (eff.magnet) this.applyRunMul('magnet', 1 + eff.magnet);
        if (eff.gold) this.runGoldMul = (this.runGoldMul || 1) * eff.gold;
        // 也走局內層：metaCrit / metaCritDmg 是「永久層＋局內層」的總和，
        // 直接寫進總和會在升級重算時被歸零（與祝福同一類問題）。
        if (eff.crit) this.player.blessing.crit += eff.crit;
        if (eff.critDmg) this.player.blessing.critDmg += eff.critDmg;
        // 注意：這裡刻意「不」寫 speedMultiplier / magnetMultiplier / metaGoldMul。
        // 那三個欄位在開局時已經由 applyMetaTalents 依天賦重算過一次，直接在這裡
        // 累加會變成乘兩次；移速／磁力改走 applyRunMul（見上），金幣走 runGoldMul。
        if (eff.shield) {
          this.player.shield = (this.player.shield || 0) + eff.shield;
          this.player.maxShield = Math.max(this.player.maxShield || 0, this.player.shield);
        }
        names.set(booster.name, (names.get(booster.name) || 0) + 1);
      }
      const list = [...names].map(([n, c]) => (c > 1 ? `${n}×${c}` : n)).join('、');
      this.ui.sayStatus(`💉 戰術興奮劑已生效！${list}`);
      // 興奮劑的移速／磁力都進了 runMuls，要在這裡重算一次才會生效
      this.weaponManager.applyPassives();
    }

    // 每日挑戰中規則層處理不了的兩項 (玩家速度與血量上限是加法/覆寫語意)
    // 移速走單局乘數，不直接改 baseSpeedMul —— 後者每次 applyPassives 都會重算。
    if (this.isDaily && this.dailyConfig) {
      for (const mod of this.dailyConfig.modifiers) {
        if (mod.playerSpeedMul) this.applyRunMul('speed', mod.playerSpeedMul);
        if (mod.playerHpMul) {
          this.player.charMaxHp = Math.round(this.player.charMaxHp * mod.playerHpMul);
        }
        if (mod.maxHpOffset) {
          this.player.charMaxHp = Math.max(20, this.player.charMaxHp + mod.maxHpOffset);
        }
        if (mod.eliteHeal) this._eliteHeal = mod.eliteHeal;
      }
    }

    // 規則層注入：輸出、受傷、金幣三個乘數。
    // 受傷拆成兩層：baseDamageTaken 是「角色特質 × 每日詞綴 × 關卡／難度規則」，
    // damageTakenMul 再乘上「祝福的風險懲罰」。分開的理由是祝福懲罰必須可重算 ——
    // 直接寫進 damageTakenMul 的話，任何重新指派這條公式的地方都會把它沖掉
    // （裝備的 meta 加成就是這樣踩過的）。baseDamageTaken 由 applyPassives() 負責套用。
    this.player.baseDamageTaken = this.player.damageTakenMul * this.rules.damageTakenMul;
    this.player.modeDmgMul = (this.player.modeDmgMul || 1) * this.rules.playerDmgMul;
    // rules.goldMul 不在這裡烘進 metaGoldMul：rules 會被局內事件暫時改寫
    // （Progression 的 spawnMul/goldMul 事件），烘進去會在事件結束後留下殘留值。
    // 它由 facilityGoldMul() 每次即時相乘。
    this.applyRunCard();
    // 以上全部就緒後才做最後一次套用：生命上限／移速／傷害都在這裡一次算完
    this.weaponManager.applyPassives();
    this.player.hp = this.player.maxHp;

    this.lowHpWarned = false;
    this.particles.clear();
    this.enemies = [];
    this._pendingSpawns = [];
    this.enemyProjectiles = [];
    this.dropItems = [];
    this.pendingLevelUps = 0;
    this._levelUpHold = 0;
    this.turrets = [];
    this.placement = null;
    this.inspectedTurret = null;
    this.ui.showPlacementHUD(false);
    this.ui.showFacilityInspector(false);
    this.buildMenuSocket = null;
    // 建造選單目前提供的選項（Facilities.openBuildMenu 寫入，Menu.js 的數字鍵 1–4 讀取）。
    // 「選了要做什麼」的回呼留在 Facilities.js 的模組層，不放這裡。
    this.buildMenuKeys = null;
    this.ui.showBuildMenu(false);
    // 守塔關的手指要拿來點建塔點、拖曳地圖：關掉「按哪裡搖桿就跳到哪裡」，只留角落搖桿
    this.input.floatingJoystick = !this.td;
    document.body.classList.toggle('td-mode', !!this.td);   // CSS：守塔遊玩中把更新橫幅移到左上角（不蓋上緣入口）
    this.heroTarget = null;
    this.heroRoute = null;
    this._heroRespawn = null;
    this._coreCollapse = null;
    this.player.heroLevel = 1;
    this.player.heroHpMul = 1;
    // 守塔鏡頭拉得遠，英雄只有 40px 高 —— 純視覺放大（碰撞半徑仍是 18，見 config.js）
    this.player.drawScale = this.td ? TD_CHAR_SCALE : 1;
    // 注意：modeDmgMul 這裡不能歸 1 —— 上面 1003/1065 才剛把 mode.weaponMul 與 rules.playerDmgMul
    // 乘進去。王國升級「英雄訓練」是用「倍率差」乘上去的（TowerDefense.applyKingdom），
    // 每次新建 TowerDefense 時 _heroKingdomMul 就是 1，所以不需要在這裡歸零。
    this.ui.showKingdomPanel(false);   // 王國升級面板跟著上一局一起收掉
    document.getElementById('joystick-zone')?.classList.toggle('hidden', !!this.td);   // 守塔：點地移動取代搖桿
    this.tdSpeed = 1;
    document.getElementById('btn-td-kingdom')?.classList.toggle('hidden', !this.td);
    document.getElementById('btn-td-speed')?.classList.toggle('hidden', !this.td);
    const spLabel = document.getElementById('td-speed-label');
    if (spLabel) spLabel.textContent = '1×';
    if (this.level && this.level.sockets) {
      for (const s of this.level.sockets) {
        s.occupied = false;
        s.turret = null;
      }
    }
    this.mercenaries = [];
    this.alliedUnits = [];
    this.decals = [];
    clearSwordFormation(this);   // 上一局的劍陣不能帶進新局
    clearSignatureFX(this);      // 五脈的技能演出同理
    if (this.td) this.explodableProps = [];   // 守塔關：小地圖上的可引爆物只會壓到建塔點與路線
    else initExplodableProps(this);
    this.destructibles = [];
    if (!this.td) initDestructibles(this);   // 守塔關沒有撿寶木箱（金幣只來自賞金與波次獎金）
    this.extractionWell = null;

    this.gameTime = 0;
    this.kills = 0;
    this.gold = (this.player && this.player.startBonusGold) ? this.player.startBonusGold : 0;
    if (this.td) this.gold += this.level.startGold || TD_START_GOLD;   // 守塔：開局金幣取代預置砲台
    // 角色的開局加成要放在「本局狀態重置之後」：turrets 等陣列在上方才被清空，
    // 放在 applyMetaTalents() 旁邊會被緊接著的 this.turrets = [] 清掉（實測踩過，
    // 工兵阿鴨的開局砲台就這樣消失無蹤）。
    this.player.character.startBonus?.(this);
    this.boss = null;
    this.bossPylons = [];
    this.bossCutscene?.reset?.();
    this.hitstopTimer = 0;
    this.redFlash = 0; // Boss 大招紅閃
    this.combo = 0;
    this.comboTimer = 0;
    this.frenzyTimer = 0;
    this.camera.x = this.td ? this.core.x - this.vw / 2 : 0;   // 守塔：地圖比畫面大時先對準核心
    this.camera.y = this.td ? this.core.y - this.vh / 2 : 0;
    if (this.td) this.clampCamera();
    if (this.td) this.td.startTour();   // 開場鏡頭導覽：全覽 → 巢穴 → 核心（地圖放大後才需要）
    this.camera.shake = 0;
    this.hazards = [];
    this._mechTimers = {};       // 每種 mech 各自計時
    this._shrinkCircle = null;   // 深淵縮圈狀態
    this._extractionWindows = new Set(); // 已觸發過的撤離井時段
    this.player.iceFriction = 0; // 重設冰面慣性
    this.killMilestoneAt = 100;
    this.timeMilestoneAt = 120;
    this._milestoneIdx = 0;
    this.pendingGear = [];       // 局內拾獲待回收裝備 (暫存區)
    this.ui.updatePendingGear(0);
    this.runJewels = {};         // 本局撿到的珠寶（撿到當下已入存檔，這裡只給結算畫面列出）
    // 圖鑑／每日任務的本局統計（結算時一次寫入存檔）
    this._killsByType = {};
    this._eliteKills = 0;
    this._bossKills = 0;
    this._weaponsSeen = new Set(this.weaponManager.weapons.keys());
    this._elementCounterHits = 0;
    this._elementKills = { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 };
    this._elementFoeKills = { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 };
    this._totalReactions = 0;
    this._reactionCounts = {};
    this._reactionHintShown = false;

    // 戰術口袋與武器型態重設
    this.player.pockets = [null, null, null, null];
    this._autoPocketTimer = 0;
    this.player.weaponAspects = { ...(save.data.weaponAspects || {}) };
    this.ui.updatePockets(this.player.pockets);

    // 暫停面板與按鈕回到初始狀態（從暫停中直接重開一局也不會殘留）
    document.getElementById('pause-modal')?.classList.add('hidden');
    this.ui.pauseBtn.textContent = '⏸️';
    this.ui.quitBtn?.classList.add('hidden');

    // 升級卡封印／跳過：每局重置次數，封印名單只在本局有效
    // 規則卡「命運編織」加次數、刷新打折
    const cardEff = (this.runCard && this.runCard.effect) || {};
    this.banished = new Set();
    this.banishesLeft = GAME_CONFIG.BANISH_PER_RUN + (cardEff.banish || 0);
    this.skipsLeft = GAME_CONFIG.SKIP_PER_RUN + (cardEff.skip || 0);
    this.rerollCost = Math.round(GAME_CONFIG.REROLL_COST * (cardEff.rerollMul || 1));

    // ── 新系統重設 ──
    this.blessings = [];
    this._pendingBlessings = [];
    this.activeEvent = null;
    // 預排局內事件：90s, 210s, 330s, 420s (閃過 Boss 時段 120/300/480)
    this._eventSchedule = buildEventSchedule();
    this._eventBag = [];
    this._recycleTally = 0;
    this._lastEliteHitstop = -99;
    this._buildHintShown = false;
    this.clearFrameErrors();
    this._perfRun = this.newPerfRun();   // 新的一局重新累積效能統計
    this._eventIdx = 0;
    this.activeSynergies = [];
    this.merchant = null;
    this._merchantTimer = 150; // 首次商人 2.5 分鐘後出現
    this._merchantBuys = 0;
    this._maxCombo = 0;
    this._damageTaken = 0;
    this._lastHit = null;
    this._dmgBySource = {};
    this._chestsOpened = 0;
    this._evosThisRun = 0;
    this._goldRushTimer = 0;
    this._tempBuffs = [];
    this._eventSpawnMul = 1;   // 迷你事件的生成倍率殘留 (原本只有 endMiniEvent 會清)
    this._settled = false;     // 新的一局可以再結算一次
    this._timeStopTimer = 0;   // 時停懷錶的敵方子彈凍結
    this.ui.updateBlessings([]);
    this.ui.updateSynergies([]);
    this.ui.updateEventBanner(null);
    this.ui.onMerchantClose = () => dismissMerchant(this);
    this.input.reset();

    this.ui.updateSkillSlots(this.weaponManager);
    this.ui.updateBossHUD(null);
    this.ui.updateDash(0);
    this.ui.updateCombo(0, false);
    this.ui.showTurretUpgrade(false);

    if (this.isDaily && this.dailyConfig) {
      this.ui.say(`每日挑戰啟動！【${this.dailyConfig.modifiers.map((m) => m.name).join(' | ')}】`, '#00e5ff', 4.5);
    } else {
      this.ui.say(this.player.character.lines.start, this.player.character.accent);
      // 開場台詞講完才提示本關規則 (共用同一個氣泡通道，先講的會被蓋掉)
      if (!this.isDaily && this.level.rules?.label && this.level.id !== 'street') {
        this.weaponManager.schedule(3.4, () =>
          this.ui.say(`⚔️ ${this.level.rules.label}：${this.level.rules.desc}`, '#ffd166', 4.5));
      }
    }

    // 守塔關只能點建塔點蓋塔：收起「走到空地蓋」的建造鈕與設施列
    this.ui.setModeButtons(this.td ? { ...this.mode, turrets: false } : this.mode);
    document.getElementById('exp-bar-container')?.classList.toggle('hidden', !!this.td);   // 守塔沒有經驗值
    this.ui.updateCoreHUD(this.core);
    updateFacilityHUD(this);
    this.ui.updateHireBtn(this.mercCost, this.gold >= (this.mercCost || 1e9));
    grantStarterTurret(this);

    this.state = 'PLAYING';
  }


  get turretCost() {
    return getFacilityCost(this, 'turret');
  }




  // 守塔模式開局免費給一座塔並說明怎麼蓋。模式定位是「靠佈防而不是靠走位輸出」，
  // 但過去沒有任何東西告訴玩家該蓋、蓋哪裡、蓋了有什麼差 —— 實測整場十分鐘
  // 砲塔 0 座，等於整條主線沒被使用。


  // 對外統一的傷害入口 (角色特質、道具都走這裡，才會計入傷害統計與跳字)
  damageEnemy(enemy, damage, knockback, sourceX, sourceY, weaponId = null, element = null) {
    const atkElem = element || (weaponId && WEAPONS[weaponId]?.element) || 'physical';
    enemy.takeDamage(damage, knockback, sourceX, sourceY, atkElem);
    // 顯示與統計都要用「實際扣除」的值：裝甲/盾衛/標記會改變最終傷害，
    // 用傳入值會虛報 (打防暴盾衛時畫面數字是實際的兩倍以上)
    const applied = enemy.lastDamageTaken || damage;
    if (weaponId) this.weaponManager.recordDamage(weaponId, applied);
    if (enemy.lastElementRelation === 'effective') {
      this._elementCounterHits = (this._elementCounterHits || 0) + 1;
    }
    this.particles.createEnemyDamageText(enemy, applied, false, false, enemy.lastElementRelation);
    this.triggerElementReaction(enemy, atkElem, applied, weaponId);
  }

  // 元素反應連鎖：雙元素先後命中同一敵人時消費前置附著並引爆額外效果
  // （一律直接呼叫 target.takeDamage 而非 damageEnemy，防止反應之間遞迴觸發）
  triggerElementReaction(enemy, incomingElem, baseDmg, weaponId = null, grid = null) {
    if (!enemy || enemy.isDead || !incomingElem || incomingElem === 'physical') return null;

    let aura = enemy.elementAura;
    if (!aura) {
      if (enemy.burnTimer > 0) aura = 'fire';
      else if (enemy.freezeTimer > 0) aura = 'frost';
      else if (enemy.poisonTimer > 0) aura = 'toxic';
    }

    if (!aura || aura === incomingElem || enemy._reactionCd > 0) {
      enemy.elementAura = incomingElem;
      enemy.elementAuraTimer = 3.5;
      return null;
    }

    const rx = getElementReaction(aura, incomingElem);
    if (!rx) return null;

    enemy.elementAura = null;
    enemy.elementAuraTimer = 0;
    enemy._reactionCd = rx.cooldown || 0.9;

    this._totalReactions = (this._totalReactions || 0) + 1;
    if (this._reactionCounts) {
      this._reactionCounts[rx.id] = (this._reactionCounts[rx.id] || 0) + 1;
    }
    if (!this._reactionHintShown) {
      this._reactionHintShown = true;
      this.ui?.say?.(`${rx.icon} 元素反應【${rx.name}】觸發！雙屬性配裝可連續引爆連鎖效應`, rx.color, 3.6);
    }

    const dmgBase = Math.max(12, baseDmg || 20);
    const applyRxDmg = (target, rawDmg, kb, sx, sy, elem) => {
      if (!target || target.isDead) return;
      target.takeDamage(rawDmg, kb, sx, sy, elem);
      const dealt = target.lastDamageTaken || rawDmg;
      if (weaponId) this.weaponManager.recordDamage(weaponId, dealt);
      this.particles.createEnemyDamageText(target, dealt, true, false, target.lastElementRelation);
    };
    const forNearby = (cx, cy, radius, fn) => {
      const r2 = radius * radius;
      if (grid) {
        this._forEachNearbyEnemy(grid, cx, cy, radius + grid.maxR, (e) => {
          if (e.isDead) return;
          const dx = e.x - cx;
          const dy = e.y - cy;
          if (dx * dx + dy * dy <= r2) fn(e);
        });
      } else {
        for (const e of this.enemies) {
          if (e.isDead) continue;
          const dx = e.x - cx;
          const dy = e.y - cy;
          if (dx * dx + dy * dy <= r2) fn(e);
        }
      }
    };

    if (rx.id === 'melt') {
      const bonus = Math.max(15, Math.round(dmgBase * 0.85));
      applyRxDmg(enemy, bonus, 4, this.player.x, this.player.y, 'fire');
      const splash = Math.max(8, Math.round(dmgBase * 0.4));
      forNearby(enemy.x, enemy.y, 85, (e) => {
        if (e !== enemy) applyRxDmg(e, splash, 3, enemy.x, enemy.y, 'fire');
      });
      this.particles.createShockwave(enemy.x, enemy.y, 90, rx.color);
    } else if (rx.id === 'detonate') {
      const aoeDmg = Math.max(14, Math.round(dmgBase * 0.65));
      forNearby(enemy.x, enemy.y, 135, (e) => {
        applyRxDmg(e, aoeDmg, 10, enemy.x, enemy.y, 'fire');
        e.applyBurn?.(Math.max(10, Math.round(aoeDmg * 0.35)), 2.5, weaponId || 'molotov');
        e.applyPoison?.(4, weaponId || 'rocket');
      });
      this.particles.createExplosion(enemy.x, enemy.y, 110, false);
      this.particles.createShockwave(enemy.x, enemy.y, 135, rx.color);
      sound.playExplosion(enemy.x);
    } else if (rx.id === 'superconduct') {
      const aoeDmg = Math.max(12, Math.round(dmgBase * 0.45));
      forNearby(enemy.x, enemy.y, 140, (e) => {
        applyRxDmg(e, aoeDmg, 4, enemy.x, enemy.y, 'shock');
        e.applyMark?.(4.5, 0.30);
        e.applyStun?.(0.45);
      });
      this.particles.createShockwave(enemy.x, enemy.y, 140, rx.color);
    } else if (rx.id === 'overload') {
      const aoeDmg = Math.max(14, Math.round(dmgBase * 0.55));
      forNearby(enemy.x, enemy.y, 120, (e) => {
        applyRxDmg(e, aoeDmg, 16, enemy.x, enemy.y, 'fire');
      });
      this.particles.createShockwave(enemy.x, enemy.y, 120, rx.color);
      this.camera.shake = Math.max(this.camera.shake, 5);
    } else if (rx.id === 'blight') {
      const bonus = Math.max(12, Math.round(dmgBase * 0.45));
      enemy.applyFreeze?.(1.2);
      enemy.applyMark?.(4.0, 0.25);
      applyRxDmg(enemy, bonus, 2, this.player.x, this.player.y, 'toxic');
      this.particles.createShockwave(enemy.x, enemy.y, 75, rx.color);
    } else if (rx.id === 'catalyze') {
      const arcDmg = Math.max(12, Math.round(dmgBase * 0.5));
      const r2 = 180 * 180;
      let chained = 0;
      const pushChain = (e) => {
        if (chained >= 2 || e === enemy || e.isDead) return;
        chained++;
        this.particles.createArc(enemy.x, enemy.y, e.x, e.y, rx.color);
        applyRxDmg(e, arcDmg, 2, enemy.x, enemy.y, 'shock');
        e.applyPoison?.(4, weaponId || 'lightning');
      };
      if (grid) {
        this._forEachNearbyEnemy(grid, enemy.x, enemy.y, 180 + grid.maxR, (e) => {
          if (chained >= 2) return true;
          if (!e.isDead && e !== enemy && (e.x - enemy.x) ** 2 + (e.y - enemy.y) ** 2 <= r2) pushChain(e);
        });
      } else {
        for (const e of this.enemies) {
          if (chained >= 2) break;
          if (!e.isDead && e !== enemy && (e.x - enemy.x) ** 2 + (e.y - enemy.y) ** 2 <= r2) pushChain(e);
        }
      }
      this.particles.createShockwave(enemy.x, enemy.y, 75, rx.color);
    }

    this.particles.createDamageText(enemy.x, enemy.y - 18, `${rx.icon} ${rx.name}`, true, false);
    return rx;
  }

  onBossSpawned(boss) {
    this.boss = boss;
    this.camera.shake = 15;
    sound.playAlarm();
    sound.switchToBossTheme();
    if (this.bossCutscene && save.data.settings.bossCutscene !== false) {
      this.bossCutscene.start(boss, this.level);
    }
    this.ui.say(
      boss.isFinal ? '終極首領降臨！擊敗它即可完成任務！' : this.player.character.lines.boss,
      '#ff0055',
      boss.isFinal ? 5 : 3.2
    );
  }

  // 測試或預覽首領過場畫面 (傳入首領名稱或首領定義)
  triggerBossCutscene(bossNameOrDef) {
    let boss = bossNameOrDef;
    if (typeof bossNameOrDef === 'string') {
      const p = getProfile(bossNameOrDef);
      boss = { name: bossNameOrDef, hp: 50000, skin: p?.skin || 'boss' };
    }
    if (!boss) boss = { name: '狂暴推土喪屍', hp: 4000, skin: 'boss_street' };
    if (this.bossCutscene) {
      this.bossCutscene.start(boss, this.level);
    }
  }

  // 封印精英：靠近特工時鎖住一把武器，死亡（或被回收）就解封。至少留一把能用的武器。
  updateSeals() {
    const wm = this.weaponManager;
    const p = this.player;
    if (!wm || !p) return;
    let changed = false;
    for (const [id, item] of wm.weapons.entries()) {
      const e = item.sealedBy;
      if (e && (e.isDead || !this.enemies.includes(e))) {
        item.sealedBy = null;
        changed = true;
        this.particles.createShockwave(p.x, p.y, 90, '#9d4edd');
        this.ui.say(`🔓 ${WEAPONS[id].name} 解除封印！`, '#c77dff', 1.8);
      }
    }
    for (const e of this.enemies) {
      if (e.isDead || e.affixKey !== 'sealer' || e.sealedWeapon) continue;
      const seal = ELITE_AFFIXES.sealer.seal;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      if (dx * dx + dy * dy > seal.range * seal.range) continue;
      const free = [...wm.weapons.entries()].filter(([, it]) => !it.sealedBy);
      if (free.length < 2) break;   // 永遠留一把能用
      const [id, item] = free[Math.floor(Math.random() * free.length)];
      item.sealedBy = e;
      e.sealedWeapon = id;
      changed = true;
      sound.playHurt();
      this.particles.createShockwave(e.x, e.y, 80, '#9d4edd');
      this.ui.say(`🔒 ${WEAPONS[id].name} 被封印！擊殺紫色【封印】精英解封`, '#c77dff', 2.4);
    }
    if (changed) this.ui.updateSkillSlots(wm);
  }

  // 封印鎖鏈：從封印者連到特工的紫色鏈條
  drawSealChains(cam) {
    const p = this.player;
    if (!p) return;
    const ctx = this.ctx;
    for (const item of this.weaponManager.weapons.values()) {
      const e = item.sealedBy;
      if (!e || e.isDead) continue;
      const ax = e.x - cam.x, ay = e.y - cam.y, bx = p.x - cam.x, by = p.y - cam.y;
      ctx.save();
      ctx.strokeStyle = 'rgba(157,78,221,0.8)';
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -this.gameTime * 30;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Boss 專屬技能效果 (由 Enemy.updateBoss 依冷卻觸發)
  handleBossSkill(boss, act) {
    // Boss 大招紅閃 (Soulstone 風格：施法瞬間畫面邊緣泛紅；召喚較輕)
    this.redFlash = Math.max(this.redFlash, act === 'summon' ? 0.3 : 0.55);
    if (ZODIAC_ACTS[act]) {   // 魔化十二生肖的招牌技（js/systems/ZodiacSkills.js）
      boss._zodiacSkill = ZODIAC_ACT_NAMES[act];
      this.ui.say(`${boss.name}・${boss._zodiacSkill}！`, '#ff4d6d', 1.6);
      ZODIAC_ACTS[act](this, boss);
      return;
    }
    if (act === 'nova') {
      // 範圍震波：光圈內受傷 + 震屏
      const R = boss.radius * 7;
      this.particles.createShockwave(boss.x, boss.y, R, '#ff0055');
      sound.playExplosion();
      this.camera.shake = Math.max(this.camera.shake, 10);
      const d = Math.hypot(this.player.x - boss.x, this.player.y - boss.y);
      if (d < R + this.player.radius) {
        this.player.takeDamage(14, `${boss.name}・震波`, boss.element, boss.elementPotency);
        this.particles.createHurtText(this.player.x, this.player.y, 14);
      }
    } else if (act === 'summon') {
      // 召喚 3 隻當前波次的小怪 (數量逼近上限就不召)
      if (this.enemies.length < 230 && this.td) {
        // 守塔關卡的波次是 groups 結構、沒有 pool：從當前波的怪種挑，並沿路線出發
        const cur = this.td.waves[Math.max(0, this.td.waveIdx - 1)];
        const types = cur ? cur.groups.map(g => g.type) : [];
        const paths = this.td.paths;   // 從巢穴洞口出發（不是地圖邊）
        if (types.length) {
          for (let i = 0; i < 3; i++) {
            this.td.spawn({
              type: types[Math.floor(Math.random() * types.length)],
              path: paths[Math.floor(Math.random() * paths.length)],
            });
          }
        }
      } else if (this.enemies.length < 230) {
        const pool = currentWave(this.level || LEVELS.street, this.gameTime).pool;
        const scale = enemyScale(this.gameTime, this.level, this.rules);
        scale.hp = (1 + this.gameTime / 90) * (this.level ? this.level.hpScale : 1) * 0.6; // 召喚怪刻意壓低
        scale.hp *= this.spawner.adaptiveHpMul;   // 動態難度同樣套用在召喚小怪
        for (let i = 0; i < 3; i++) {
          const ang = Math.random() * Math.PI * 2;
          this.enemies.push(new Enemy(
            pickEnemy(pool),
            boss.x + Math.cos(ang) * 120,
            boss.y + Math.sin(ang) * 120,
            scale
          ));
        }
      }
      this.particles.createShockwave(boss.x, boss.y, 130, '#b5179e');
    } else if (act === 'barrage') {
      // 扇形散彈幕 (7 發)
      const count = 7;
      const spread = Math.PI * 0.55;
      const baseAngle = Math.atan2(this.player.y - boss.y, this.player.x - boss.x);
      sound.playShoot();
      for (let i = 0; i < count; i++) {
        const angle = baseAngle - spread / 2 + (spread / (count - 1)) * i;
        const spd = 260;
        this.spawnEnemyProjectile(boss, {
          x: boss.x + Math.cos(angle) * (boss.radius + 12),
          y: boss.y + Math.sin(angle) * (boss.radius + 12),
          vx: Math.cos(angle) * spd,
          vy: Math.sin(angle) * spd,
          damage: 16,
          radius: 8,
          life: 4.5,
          color: '#ff0055',
          glow: '#ff5400',
        });
      }
      this.particles.createShockwave(boss.x, boss.y, boss.radius * 2, '#ff0055');
    } else if (act === 'vortex') {
      // 引力漩渦：短暫強烈吸引玩家往 Boss 靠近
      boss.vortexTimer = 2.2;
      this.particles.createShockwave(boss.x, boss.y, 220, '#7209b7');
      sound.playExplosion();
      this.camera.shake = Math.max(this.camera.shake, 8);
    } else if (act === 'ground') {
      // 地面預警雷區：在特工附近召喚定時爆破地雷 (與關卡 mech 地雷同 schema：kind/r/t)
      const offsetAng = Math.random() * Math.PI * 2;
      const offsetDist = Math.random() * 80 + 35;
      const b = worldBounds();
      const mx = Math.max(b.minX + 60, Math.min(b.maxX - 60, this.player.x + Math.cos(offsetAng) * offsetDist));
      const my = Math.max(b.minY + 60, Math.min(b.maxY - 60, this.player.y + Math.sin(offsetAng) * offsetDist));
      this.hazards.push({
        kind: 'mine',
        x: mx,
        y: my,
        r: 110,
        color: '#ff0055',
        t: 0,
        tick: 0.5,
        fuse: 1.6,
        dur: 0,
        dmg: 18,
        dmgEnemy: 450,
        // 直接 push 的地面區域也要帶屬性與時間倍率，否則首領的雷區
        // 會是全場唯一「不會隨時間變痛、也不會附著屬性」的地形（見 Hazards.js 的 hurtByHazard）。
        element: boss.element || 'fire',
        scale: hazardDmgScale(this.gameTime),
        source: `${boss.name}・地面爆破`,
      });
      this.particles.createShockwave(boss.x, boss.y, 90, '#ff0055');
    } else if (act === 'rockfall') {
      // 山魈投石：特工周圍一圈 + 腳下一顆落石，全部先亮預警圈 —— 往圈與圈的縫隙鑽
      const b = worldBounds();
      const drop = (x, y, fuse) => this.hazards.push({
        kind: 'mine', x: Math.max(b.minX + 60, Math.min(b.maxX - 60, x)), y: Math.max(b.minY + 60, Math.min(b.maxY - 60, y)),
        r: 72, color: '#8a7a66', t: 0, tick: 0.5, fuse, dur: 0, dmg: 20, dmgEnemy: 0,
        element: 'physical', scale: hazardDmgScale(this.gameTime), source: `${boss.name}・投石`,
      });
      const n = boss.skin && boss.skin.endsWith('_final') ? 8 : 6;
      const rot = Math.random() * Math.PI * 2;
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * Math.PI * 2;
        drop(this.player.x + Math.cos(a) * 150, this.player.y + Math.sin(a) * 150, 1.3 + (i % 2) * 0.25);
      }
      drop(this.player.x, this.player.y, 1.1);
      this.camera.shake = Math.max(this.camera.shake, 8);
      this.ui.say(`🪨 ${boss.name}：巨石從天而降！`, '#c9443a', 1.6);
    } else if (act === 'foxfire') {
      // 九尾狐火陣：兩圈錯開的狐火向外螺旋擴散 —— 看準縫隙穿過去
      sound.playShoot();
      const rings = 2;
      const per = 9;
      for (let k = 0; k < rings; k++) {
        for (let i = 0; i < per; i++) {
          const a = (i / per) * Math.PI * 2 + k * (Math.PI / per) + this.gameTime;
          const spd = 150 + k * 60;
          this.spawnEnemyProjectile(boss, {
            x: boss.x + Math.cos(a) * (boss.radius + 10),
            y: boss.y + Math.sin(a) * (boss.radius + 10),
            vx: Math.cos(a) * spd,
            vy: Math.sin(a) * spd,
            damage: 14,
            radius: 9,
            life: 5,
            color: '#ff9a3c',
            glow: '#ffd166',
          });
        }
      }
      this.particles.createShockwave(boss.x, boss.y, boss.radius * 3, '#ff9a3c');
      this.ui.say(`🦊 ${boss.name}：九尾狐火陣！`, '#ff9a3c', 1.6);
    } else if (act === 'tribulation') {
      // 天劫三重雷：三道天雷依序鎖定特工「當下位置」落下，停下來就會被劈中
      const b = worldBounds();
      const strikes = boss.skin && boss.skin.endsWith('_final') ? 4 : 3;
      for (let i = 0; i < strikes; i++) {
        this.hazards.push({
          kind: 'mine',
          x: Math.max(b.minX + 60, Math.min(b.maxX - 60, this.player.x + (Math.random() - 0.5) * 40)),
          y: Math.max(b.minY + 60, Math.min(b.maxY - 60, this.player.y + (Math.random() - 0.5) * 40)),
          r: 95, color: '#9fd8ff', t: -i * 0.7, tick: 0.5, fuse: 1.0, dur: 0, dmg: 22, dmgEnemy: 0,
          source: `${boss.name}・天劫`,
          follow: i > 0,   // 後續的雷在預警開始前持續追蹤特工
        });
      }
      this.camera.shake = Math.max(this.camera.shake, 10);
      this.ui.say(`⚡ ${boss.name}：天劫降臨！別停下腳步！`, '#9fd8ff', 1.8);
    }
  }

  // 自爆蟲引爆統一處理（撞擊特工、引信期滿、或被武器射殺）
  triggerBoomerExplosion(boomer, isKilledByWeapon = false) {
    if (!boomer || boomer._exploded) return;
    boomer._exploded = true;
    boomer.isDead = true;

    const explosionRadius = 85;
    const elem = boomer.element || 'toxic';
    // 1. 震撼視覺：劇毒衝擊波、噴射酸液濺滴與毒煙
    if (this.particles.createToxicExplosion) {
      this.particles.createToxicExplosion(boomer.x, boomer.y, explosionRadius, elem);
    } else {
      this.particles.createExplosion(boomer.x, boomer.y, explosionRadius);
    }

    // 2. 地面劇毒腐蝕印漬
    this.addDecal(boomer.x, boomer.y, boomer.radius * 2.2, '45,170,35', 0.85);

    // 3. 殘留毒池 (2.2 秒危險區域)
    placeHazard(this, {
      type: 'pool',
      radius: 46,
      dur: 2.2,
      dmg: 7,
      color: '#38b000',
      source: `${boomer.name}・毒池`,
      element: 'toxic',
    }, boomer.x, boomer.y);

    // 4. 音效與鏡頭震動
    sound.playExplosion(boomer.x);
    this.camera.shake = Math.max(this.camera.shake, 9);

    // 5. 對玩家的傷害結算
    const distToPlayer = Math.hypot(this.player.x - boomer.x, this.player.y - boomer.y);
    if (distToPlayer <= explosionRadius + this.player.radius) {
      const dmgToPlayer = isKilledByWeapon ? Math.max(8, Math.round(boomer.damage * 0.6)) : boomer.damage;
      this.player.takeDamage(dmgToPlayer, `${boomer.name}・自爆`, elem, boomer.elementPotency || 1);
      this.particles.createHurtText(this.player.x, this.player.y, dmgToPlayer);
    }

    // 6. 友軍連鎖傷害 (Chain Reaction Friendly Fire)
    const friendlyFireRadius = explosionRadius * 1.15;
    const friendlyFireDmg = 45 + (boomer.damage || 22) * 1.6;
    for (const other of this.enemies) {
      if (other === boomer || other.isDead) continue;
      const d = Math.hypot(other.x - boomer.x, other.y - boomer.y);
      if (d <= friendlyFireRadius + other.radius) {
        other.takeDamage(friendlyFireDmg, 16, boomer.x, boomer.y, elem);
        this.particles.createEnemyDamageText(other, Math.round(friendlyFireDmg), true, false, 'effective');
        // 波及其他自爆蟲引發殉爆
        if (other.explodes && !other._exploded) {
          other.fuseTimer = Math.max(other.fuseTimer, other.fuseMax * 0.9);
        }
      }
    }
  }

  // 失敗結算的「為什麼死」：最後一擊 + 本局承受最多的來源
  deathRecap() {
    if (this.core && this.core.isDead) return '💥 基地核心被摧毀';
    const hit = this._lastHit;
    if (!hit) return null;
    const [topSrc, topDmg] = Object.entries(this._dmgBySource || {}).sort((a, b) => b[1] - a[1])[0];
    return `💀 最後傷害：${hit.source} ${hit.dmg}　·　承受最多：${topSrc} ${topDmg}（共 ${this._damageTaken}）`;
  }

  spawnEnemyProjectile(shooter, projData) {
    if (this.enemyProjectiles.length < 150) {
      // 沒指定屬性時繼承射手（Boss 彈幕、召喚物都走這條），所以 12 隻 Boss 與
      // 所有遠程怪不必逐一補 element 欄位。
      if (projData.element === undefined && shooter && shooter.element) {
        projData.element = shooter.element;
        projData.potency = shooter.elementPotency || 1;
      }
      const ep = new EnemyProjectile(projData);
      ep.sourceName = shooter?.name;
      this.enemyProjectiles.push(ep);
    }
  }

  updateEnemyProjectiles(dt) {
    // 時停懷錶：敵方子彈原地凍結 (說明承諾的效果)
    if (this._timeStopTimer > 0) return;
    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
      const ep = this.enemyProjectiles[i];
      ep.update(dt);
      // 無限地圖沒有世界邊界可以撞：離玩家太遠（遠超出畫面）就回收
      if (!ep.isDead && !isWorldBounded() && Math.abs(ep.x - this.player.x) + Math.abs(ep.y - this.player.y) > FAR_RECYCLE_DIST * 1.4) {
        ep.isDead = true;
      }
      if (ep.isDead) {
        this.enemyProjectiles.splice(i, 1);
      }
    }
  }

  checkEnemyProjectileHits() {
    const p = this.player;
    if (p.isDead) return;

    for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
      const ep = this.enemyProjectiles[i];
      if (ep.isDead) continue;

      // 聖盾/偏轉護刃 (Aegis Shield 型態) 旋轉刀刃擊碎/偏轉敵方子彈
      let deflected = false;
      for (const proj of this.weaponManager.projectiles) {
        if (proj.isDead || !proj.reflectBullets) continue;
        const dProj = Math.hypot(proj.x - ep.x, proj.y - ep.y);
        if (dProj < proj.radius + ep.radius + 6) {
          deflected = true;
          this.particles.createShockwave(ep.x, ep.y, 20, '#00e5ff');
          sound.playHit();
          break;
        }
      }
      if (deflected) {
        ep.isDead = true;
        this.enemyProjectiles.splice(i, 1);
        continue;
      }

      const dist = Math.hypot(p.x - ep.x, p.y - ep.y);
      let consumed = false;
      // 優先判定玩家 (含無敵幀擋彈)
      if (dist < p.radius + ep.radius) {
        consumed = true;
        if (p.takeDamage(ep.damage, ep.sourceName ? `${ep.sourceName}・子彈` : '敵方子彈', ep.element, ep.potency)) {
          this.camera.shake = Math.max(this.camera.shake, 6);
          this.particles.createHurtText(p.x, p.y, ep.damage);
          this.particles.createDeathParticles(ep.x, ep.y, ep.color || '#06d6a0', 6);
          p.character.onHit?.(this);
        }
      }
      // 沒打到玩家就檢查傭兵 (酸液/彈幕會打傭兵)
      if (!consumed) {
        for (const m of this.mercenaries) {
          if (m.isDead) continue;
          const dm = Math.hypot(m.x - ep.x, m.y - ep.y);
          if (dm < 11 + ep.radius) {
            consumed = true;
            m.takeDamage(ep.damage);
            this.particles.createDeathParticles(ep.x, ep.y, ep.color || '#06d6a0', 3);
            break;
          }
        }
      }
      if (consumed) {
        ep.isDead = true;
        this.enemyProjectiles.splice(i, 1);
      }
    }
  }

  // 關卡地形機制更新 (levels.mechs 陣列)：毒霧、地雷、噴發 + 冰面/安全高台/縮圈


  // 地雷/噴發引爆：敵我皆傷 (噴發對敵傷害高，幫清場但要閃)


  // 里程碑獎勵：每 100 殺交替 [舊獎勵 / 祝福二選一]，每 2 分鐘一次後勤補給


  // ── 方向 1：局內隨機祝福 ──


  // 祝福的逐幀效果 (相位護盾、狂戰士 — 在 updatePlayer 裡呼叫)

  // ── 方向 2：隨機局內事件 ──



  // ── 方向 4：武器協同效果 ──

  // ── 方向 5：局內商人 ──



  // 「離開商店」：關閉面板並讓商人立刻收攤，避免玩家還站在原地時面板又跳出來




  // ── 方向 6：成就系統 ──


  // 任務目標提示：下一波 Boss 倒數 / 終極首領通關條件 (無盡 = 生存挑戰)

  loop(currentTime) {
    const dt = Math.min(0.1, (currentTime - this.lastTime) / 1000);
    this.lastTime = currentTime;

    if (this.perf) {
      this.perf.frames.push(dt * 1000);
      if (this.state !== 'PLAYING') this.perf.pausedFrames++;
    }

    // ponytail: 只在遊戲進行中重繪。覆蓋層有全螢幕 backdrop-filter: blur，
    // 畫布每幀變動會逼瀏覽器每幀重做全螢幕模糊 → 死亡/升級時直接卡死。
    // 停止重繪後畫布保留最後一幀，視覺上完全一樣。
    // ponytail: 單幀例外不能弄死整條 rAF 鏈 —— 以前一次丟出就永久卡住畫面
    try {
      if (this.state === 'PLAYING') {
        if (this.bossCutscene && this.bossCutscene.active) {
          this.bossCutscene.update(dt);
          this.render();
          // 過場是螢幕座標的版面：暫時拿掉鏡頭縮放，否則守塔關拉遠時字會跟著縮小
          this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
          this.bossCutscene.draw(this.ctx, this.sw, this.sh);
          this.ctx.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, 0, 0);
        } else if (this.hitstopTimer > 0) {
          this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
          this.render();
          if (this.perf) this.perf.hitstopFrames++;
        } else {
          // 一律量測 update/render（三次 performance.now 成本可忽略）：效能面板要用，
          // 自適應解析度也要用它判斷餘裕 —— 幀距有 vsync 夾住，量不出真正剩多少。
          const t0 = performance.now();
          this.update(dt);
          // 守塔 2× 速度：同一幀多跑一步模擬（比把 dt 加倍穩定，快速怪不會穿過路寬夾制或砲塔射程）
          if (this.td && this.tdSpeed === 2 && this.state === 'PLAYING') this.update(dt);
          const t1 = performance.now();
          this.render();
          const t2 = performance.now();
          if (this.perf) {
            this.perf.update += t1 - t0;
            this.perf.render += t2 - t1;
            this.perf.ticks++;
          }
          const frameMs = t2 - t0;
          this._trackFrame(frameMs);
          // 整場統計：正常遊玩也要有，否則玩家回報「很卡」時我們兩手空空。
          // 成本是每幀一個數字比較（只在刷新紀錄時才多一次 performance.now）。
          if (frameMs > this._perfRun.worstMs) {
            this._perfRun.worstMs = frameMs;
            this._perfRun.worstUpdateMs = t1 - t0;
            this._perfRun.worstRenderMs = t2 - t1;
            this._perfRun.worstEnemies = this.enemies.length;
            this._perfRun.worstAt = this.gameTime;
          }
        }
      }
      this.frameErrorStreak = 0;
    } catch (err) {
      // 例外只要是必然重現的，這裡每幀都會接到 —— rAF 還在跑、畫布留著最後
      // 一幀、音訊照常，但遊戲世界從此不再前進，看起來就是「畫面卡住」。
      // 記下來讓效能面板顯示，否則只能靠接主機看 console 才發現。
      console.error('[frame error]', err);
      this.frameError = err;
      this.frameErrorCount = (this.frameErrorCount || 0) + 1;
      this.frameErrorStreak = (this.frameErrorStreak || 0) + 1;
      // 兩種都要抓：連續半秒都在拋 = 畫面已經回不來了；累計三次 = 反覆出現的
      // 真 bug (例如結算流程拋錯後只會拋幾次就停在 GAME_OVER，連續計數永遠到不了
      // 門檻，玩家卻已經卡死沒有出口)。
      if (this.frameErrorStreak === 30 || this.frameErrorCount === 3) this.showFatalError(err);
    }

    if (this.perf) this.drawPerfHUD(currentTime);

    requestAnimationFrame(this.loop);
  }

  update(dt) {
    // 守塔主堡倒塌中：戰場凍結，只播倒塌動畫與爆炸，播完才結算（放在計時之前，倒塌不算存活時間）
    if (this._coreCollapse != null) {
      this.updateCoreCollapse(dt);
      return;
    }
    this.gameTime += dt;
    if (this._timeStopTimer > 0) this._timeStopTimer -= dt;

    // 整場效能統計：峰值敵人數與幀數。兩者都只是現成資料的比較與累加，
    // 不需要額外掃描；寫入存檔留到結算時一次處理。
    const pr = this._perfRun;
    if (this.enemies.length > pr.peakEnemies) pr.peakEnemies = this.enemies.length;
    pr.frames++;
    pr.dpr = this.dpr;

    // 1. 更新特工玩家
    this.player.update(dt, this.td ? heroMoveVector(this) : this.input.vector);   // 守塔：點地移動的英雄
    if (this.td && !this.player.isDead) keepHeroOnRoad(this);   // 守塔：英雄只能走在路上
    updateSkills(this, dt);
    updateSwordFormation(this, dt);
    updateSignatureFX(this, dt);
    tickBlessingEffects(this, dt);
    updateMerchant(this, dt);
    this.updateBossPylons(dt);

    // 檢查特工是否身亡（守塔的英雄會復活，不結束遊戲）
    if (this.player.isDead) {
      if (this.td) {
        updateHeroRespawn(this, dt);
      } else {
        this.handleGameOver(false);
        return;
      }
    }

    // 2. 更新相機追隨（守塔關不跟主角：整張圖固定在畫面上，只夾邊界）
    if (this.td) {
      this.clampCamera();
    } else {
      const camLerp = 1 - Math.pow(0.88, dt * 60);
      const targetCamX = this.player.x - this.vw / 2;
      const targetCamY = this.player.y - this.vh / 2;
      this.camera.x += (targetCamX - this.camera.x) * camLerp;
      this.camera.y += (targetCamY - this.camera.y) * camLerp;
    }

    // 螢幕震動衰減（依 dt*60 指數補償，避免高刷新率瞬間衰減完畢）
    if (this.camera.shake > 0) {
      this.camera.shake *= Math.pow(0.9, dt * 60);
      if (this.camera.shake < 0.1) this.camera.shake = 0;
    }

    // 3. 怪物波次生成
    this.spawner.update(dt, this.gameTime, this.player, this.enemies, (boss) => this.onBossSpawned(boss));
    if (this.td) this.td.update(dt);
    if (this.td) this.ui.updateWavePreview(this.td.nextWaveInfo(), ENEMY_NAMES);
    const showNext = !!(this.td && this.td.phase === 'break');
    if (showNext !== this._nextWaveShown) {
      this._nextWaveShown = showNext;
      document.getElementById('btn-next-wave')?.classList.toggle('hidden', !showNext);
    }

    // 4. 更新怪物行動、遠程射擊與自爆回呼（回呼表重用，避免每幀 × 250 隻怪配置數千個閉包）
    const enemyCbs = this._enemyCallbacks || (this._enemyCallbacks = {
      onExplode: (boomer) => {
        this.triggerBoomerExplosion(boomer, false);
      },
      onBossSkill: (boss, act) => this.handleBossSkill(boss, act),
      onBossPhase2: (boss) => this.spawnBossPhasePylons(boss),
      onShoot: (shooter, projData) => this.spawnEnemyProjectile(shooter, projData),
      onHatch: (e) => this.spawnHatchling(e),
      onHeal: (e) => {
        // ponytail: O(n) 掃全場，巫醫數量少可接受；變多再改用碰撞網格
        const r2 = e.healAura.radius ** 2;
        for (const o of this.enemies) {
          if (o.isDead || o.isBoss || o.hp >= o.maxHp) continue;
          if ((o.x - e.x) ** 2 + (o.y - e.y) ** 2 > r2) continue;
          o.hp = Math.min(o.maxHp, o.hp + o.maxHp * e.healAura.pct);
        }
        this.particles.createDeathParticles(e.x, e.y, '#9d4edd', 10);
      },
      onBlink: (e) => this.particles.createDeathParticles(e.x, e.y, '#2ec4b6', 8),
      onMortar: (e) => {
        // 瞄準特工「此刻」的位置；落點用既有的地雷預警圈畫法，fuse 秒後才爆
        const m = e.mortar;
        const p = this.player;
        if ((p.x - e.x) ** 2 + (p.y - e.y) ** 2 > m.range ** 2) return;
        placeHazard(this, { type: 'mine', radius: m.radius, fuse: m.fuse, dmg: m.dmg, color: m.color, source: `${e.name}・砲擊` }, p.x, p.y);
        this.particles.createDeathParticles(e.x, e.y, m.color, 6);
      },
      onTrail: (e) => {
        const t = e.trail;
        placeHazard(this, { type: 'tar', radius: t.radius, dur: t.dur, color: t.color }, e.x, e.y);
      },
      onSlam: (e, slam) => {
        // 攻城巨像踏地：範圍震波對特工造成傷害，也把周圍雜兵震開
        this.particles.createShockwave(e.x, e.y, slam.radius, '#ffb703');
        this.particles.createExplosion(e.x, e.y, slam.radius * 0.6);
        this.camera.shake = Math.max(this.camera.shake, 10);
        const sdx = this.player.x - e.x;
        const sdy = this.player.y - e.y;
        const slamR = slam.radius + this.player.radius;
        if (sdx * sdx + sdy * sdy <= slamR * slamR) {
          if (this.player.takeDamage(slam.dmg, `${e.name}・重擊`, e.element, e.elementPotency)) {
            this.particles.createHurtText(this.player.x, this.player.y, slam.dmg);
          }
        }
        for (const other of this.enemies) {
          if (other === e || other.isDead || other.isBoss) continue;
          const odx = other.x - e.x;
          const ody = other.y - e.y;
          if (odx * odx + ody * ody <= slam.radius * slam.radius) {
            other.takeDamage(0, 5, e.x, e.y);
          }
        }
      },
      onBurn: (e, dmg, src) => this.weaponManager.recordDamage(src, dmg),
    });

    // 守塔模式：雜兵朝基地核心進攻；Boss 仍鎖玩家 (技能全以玩家為原點，且核心撐不住 Boss)
    const mobTarget = this.core && this.mode.enemyTarget === 'core' ? this.core : this.player;
    for (const enemy of this.enemies) {
      if (enemy.isDead) continue;
      const tdTarget = this.td && enemy.path ? this.td.targetFor(enemy, mobTarget, dt) : null;
      // 守塔關的首領也沿路線走（tdTarget）；其餘模式的首領照舊追玩家
      enemy.update(dt, tdTarget || (enemy.isBoss ? this.player : mobTarget), enemyCbs);

      // Boss 引力漩渦吸附判定
      if (enemy.isBoss && enemy.vortexTimer > 0) {
        enemy.vortexTimer -= dt;
        const vdx = enemy.x - this.player.x;
        const vdy = enemy.y - this.player.y;
        const vdist = Math.hypot(vdx, vdy);
        if (vdist > 15) {
          const pullSpeed = 165 * dt;
          this.player.x += (vdx / vdist) * pullSpeed;
          this.player.y += (vdy / vdist) * pullSpeed;
        }
        if (Math.random() < 0.4) {
          this.particles.createDeathParticles(
            enemy.x + (Math.random() - 0.5) * 160,
            enemy.y + (Math.random() - 0.5) * 160,
            '#b5179e',
            2
          );
        }
      }

      // 怪物撞擊特工實體層判定 (軟碰撞分離 Soft Separation & 衝刺撞散 & 傷害檢測)
      const dist = Math.hypot(this.player.x - enemy.x, this.player.y - enemy.y);
      const minDist = this.player.radius + enemy.radius;
      if (dist < minDist) {
        if (dist > 0.001) {
          const overlap = minDist - dist;
          const nx = (this.player.x - enemy.x) / dist;
          const ny = (this.player.y - enemy.y) / dist;

          if (this.player.isDashing) {
            // 衝刺撞散：特工擁有霸體突圍狀態，如重型裝甲車強行撞開雜兵，突圍不被卡死！
            const scatterForce = enemy.isBoss ? 0.35 : 2.2;
            enemy.x -= nx * overlap * scatterForce;
            enemy.y -= ny * overlap * scatterForce;
            if (!enemy.isBoss) {
              enemy.kbX -= nx * 120;
              enemy.kbY -= ny * 120;
            }
            if (Math.random() < 0.25) {
              this.particles.createHitSpark(enemy.x, enemy.y, '#00e5ff');
            }
          } else {
            // 軟碰撞分離：阻止怪物直接穿模穿透特工身體中心
            const enemyPushWeight = enemy.isBoss ? 0.25 : 0.82;
            const playerPushWeight = 1 - enemyPushWeight;
            enemy.x -= nx * overlap * enemyPushWeight;
            enemy.y -= ny * overlap * enemyPushWeight;
            this.player.x += nx * overlap * playerPushWeight;
            this.player.y += ny * overlap * playerPushWeight;
          }
        }

        // 自爆蟲碰觸特工：立即引爆（不再像普通雜兵一樣黏著啃咬）
        if (enemy.explodes && !enemy._exploded) {
          this.triggerBoomerExplosion(enemy, false);
        } else {
          // 普通怪物近戰攻擊傷害檢測
          if (this.player.takeDamage(enemy.damage, enemy.name, enemy.element, enemy.elementPotency)) {
            this.camera.shake = 6;
            this.particles.createDeathParticles(this.player.x, this.player.y, '#ff0055', 6);
            this.player.character.onHit?.(this);
          }
        }
      }
    }

    // 4.1 怪物互相推擠 (分離力)。沒有這一步的話，全部敵人會收斂到同一個座標上
    // 變成一坨在移動 —— 這是「敵人看起來很單調」最強的單一來源，比美術更關鍵。
    this.applyEnemySeparation(dt);
    this.recycleFarEnemies(dt);

    // 4.2 更新敵方投射物與判定
    this.updateEnemyProjectiles(dt);
    this.checkEnemyProjectileHits();

    // 4.5 砲塔開火與被啃
    updateTurrets(this, dt);

    // 4.55 基地核心 (守塔模式)：雜兵貼上來就啃，破了即任務失敗。
    // 推擠對所有貼上來的怪都生效 (物理阻擋)，但「打得到核心」的只有最外圈的
    // CORE_MAX_ATTACKERS 隻 —— 否則傷害會隨怪數無上限累加 (實測不防守時會衝到
    // 2,972 DPS、249 隻同時啃)，核心開多少血都是幾十秒內被秒。
    // 守塔：沿路線走的怪被夾在路寬內（路兩側視為牆）
    if (this.td) for (const e of this.enemies) if (!e.isDead) this.td.clamp(e);

    if (this.core) {
      this.core.update(dt);
      let attackers = 0;
      for (const e of this.enemies) {
        if (e.isDead) continue;
        const dx = e.x - this.core.x;
        const dy = e.y - this.core.y;
        const minD = this.core.radius + e.radius;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD || d2 === 0) continue;
        if (this.td) {
          // 守塔：走到核心＝漏怪，扣命數後直接消失（cleanupDeadEnemies 看 _leaked 不給獎勵）
          e.isDead = true;
          e._leaked = true;
          this.core.takeDamage(LEAK(e));
          this.camera.shake = Math.max(this.camera.shake, e.isBoss ? 16 : 5);
          // 打擊感 (E 項)：漏怪是「真的有代價發生」，用 Boss 大招同一條邊緣紅暈管線給一次
          // 短促的紅閃（redFlash 每秒衰減 1.6，所以 0.3 只閃約 0.2 秒，不刺眼但看得到）。
          this.redFlash = Math.max(this.redFlash, e.isBoss ? 0.8 : 0.3);
          sound.playHurt();
          continue;
        }
        const d = Math.sqrt(d2);
        // 推開，讓怪圍在核心外圈啃 (比照砲塔被啃的處理)
        e.x = this.core.x + (dx / d) * minD;
        e.y = this.core.y + (dy / d) * minD;
        if (attackers < CORE_MAX_ATTACKERS) {
          attackers++;
          this.core.takeDamage(e.damage * dt * 1.5);
        }
      }
      if (this.core.isDead) {
        this.particles.createExplosion(this.core.x, this.core.y, 220);
        this.particles.createShockwave(this.core.x, this.core.y, 420, '#ff0055');
        sound.playExplosion();
        this.camera.shake = 24;
        this.ui.say(this.td ? '💥 防線失守！生命耗盡' : '💥 基地核心被摧毀！任務失敗', '#ff0055', 3);
        if (this.core.spriteKey) {   // 守塔主堡：先播倒塌（updateCoreCollapse），播完才結算
          this._coreCollapse = 0;
          this._collapseStep = 0;
          return;
        }
        this.handleGameOver(false);
        return;
      }
      this.ui.updateCoreHUD(this.core);
    }

    // 迴圈中孵化的新怪統一在這裡入場 (下一幀才開始行動)
    if (this._pendingSpawns.length > 0) {
      this.enemies.push(...this._pendingSpawns);
      this._pendingSpawns.length = 0;
    }

    // 4.6 傭兵 AI (跟隨/索敵/被啃)
    updateMercenaries(this, dt);
    // 4.65 星界軍盟軍部隊 (步兵、戰車)
    updateAlliedUnits(this, dt);
    this.updateSeals();

    // 開局送的那一座之外，玩家還是不知道自己「可以再蓋」。金幣第一次夠的時候
    // 提示一次就好 —— 實測整場只蓋一座 (就是預置的那座)，主線仍然沒被使用。
    if (this.core && this.mode.turrets && !this._buildHintShown
        && this.gold >= getFacilityCost(this, 'turret')) {
      this._buildHintShown = true;
      this.ui.say(this.td ? '🔨 點擊路邊的建塔點蓋塔 — 點已蓋好的塔可升級、賣出或改瞄準目標'
        : '🪙 金幣足夠了 — 走到空地按建造鈕，多一座砲台就多一道防線', '#ffb703', 4);
    }

    // 檢測是否在標準砲塔附近 (顯示進化按鈕；需同時確認 facilityType === 'turret')
    let nearStandardTurret = false;
    if (!this.td && this.gold >= 50 && this.turrets.length > 0) {   // 守塔關改點擊塔來升級
      const r2 = 125 * 125;
      for (const t of this.turrets) {
        if (t.facilityType === 'turret' && t.variant === 'standard') {
          const dx = t.x - this.player.x;
          const dy = t.y - this.player.y;
          if (dx * dx + dy * dy <= r2) { nearStandardTurret = true; break; }
        }
      }
    }
    if (nearStandardTurret) {
      // 第二參數才是點擊回呼 (UI 簽名 showTurretUpgrade(show, onUpgrade)) — 別把砲塔物件當回呼傳
      this.ui.showTurretUpgrade(true, this._turretUpgradeCb || (this._turretUpgradeCb = () => tryUpgradeNearestTurret(this)));
    } else {
      this.ui.showTurretUpgrade(false);
    }

    // 4.6 關卡地形機制 (毒霧/地雷/噴發/空投)
    updateHazards(this, dt);
    updateTwist(this, dt);
    updateAltar(this, dt);
    updateBounty(this, dt);
    this.updateAutoPocket(dt);

    // 4.7 可引爆物件受傷閃白更新
    for (const prop of this.explodableProps) {
      if (prop.flashTimer > 0) prop.flashTimer -= dt;
    }

    // 4.7b 可破壞街頭木箱/油桶更新與地圖動態補充
    for (let i = this.destructibles.length - 1; i >= 0; i--) {
      const c = this.destructibles[i];
      c.update(dt);
      if (c.isDead) this.destructibles.splice(i, 1);
    }
    recycleScenery(this);   // 無限地圖：太遠的場景物件回收、可引爆物補回
    if (!this.td && this.destructibles.length < 12) {   // 守塔關沒有撿寶木箱
      spawnSingleDestructible(this, sceneryRespawnDist());
    }

    // 地面殘跡生命週期
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const dc = this.decals[i];
      dc.life -= dt;
      if (dc.life <= 0) this.decals.splice(i, 1);
    }

    // 4.8 撤離井刷新與倒數 (生成位置 clamp 在世界邊界內，避免貼牆時開在界外)
    // 守塔模式不開這口井（v94）：它是生存者的「帶著戰利品提前離場」機制（把 pendingGear 全部
    // 安全入庫、給 180 DNA／150 金幣、再半徑 500 清場），但守塔沒有待回收裝備、也沒有離開戰場
    // 這回事，擺一口井只會讓玩家白跑一趟。兩個條件都掛上 !this.td，井就不會在守塔誕生。
    const extWin = (this.gameTime >= 150 && this.gameTime < 155) ? 150 : ((this.gameTime >= 330 && this.gameTime < 335) ? 330 : 0);
    if (!this.td && !this.extractionWell && extWin && !(this._extractionWindows && this._extractionWindows.has(extWin))) {
      if (this._extractionWindows) this._extractionWindows.add(extWin);
      const ang = Math.random() * Math.PI * 2;
      const d = 360 + Math.random() * 120;
      const b = worldBounds();
      this.extractionWell = {
        x: Math.max(b.minX + 90, Math.min(b.maxX - 90, this.player.x + Math.cos(ang) * d)),
        y: Math.max(b.minY + 90, Math.min(b.maxY - 90, this.player.y + Math.sin(ang) * d)),
        radius: 75,
        holdTime: 0,
        requiredTime: 4.0,
        life: 25, // 25 秒沒人進去就關閉，讓 5:30 的第二窗口能再開
        active: true,
      };
      sound.playEvoFanfare();
      this.ui.say('🚨 戰術撤離井已開啟！前往光環完成撤離獲取巨額獎勵！', '#00e5ff', 4.5);
    }

    if (!this.td && this.extractionWell && this.extractionWell.active) {
      this.extractionWell.life -= dt;
      if (this.extractionWell.life <= 0) {
        // 錯過窗口：關閉並清掉，下一窗口才能再開
        this.extractionWell = null;
        this.ui.say('🚁 戰術撤離井已關閉', '#8a9bb0', 2);
      } else {
        const dist = Math.hypot(this.player.x - this.extractionWell.x, this.player.y - this.extractionWell.y);
        if (dist <= this.extractionWell.radius) {
          this.extractionWell.holdTime += dt;
          if (Math.random() < 0.4) {
            this.particles.createShockwave(this.extractionWell.x, this.extractionWell.y, this.extractionWell.radius, '#00e5ff');
          }
          if (this.extractionWell.holdTime >= this.extractionWell.requiredTime) {
            this.extractionWell.active = false;
            sound.playEvoFanfare();
            this.particles.createShockwave(this.extractionWell.x, this.extractionWell.y, 600, '#00e5ff');
            const rewardDna = 180;
            save.data.dna += rewardDna;

            // 撤離井成功：目前背包內的所有待回收裝備直接安全入庫！
            // (只保住此刻手上的，之後再撿的照樣吃陣亡懲罰 —— 這才是「回收風險」)
            let securedCount = 0;
            if (this.pendingGear && this.pendingGear.length > 0) {
              securedCount = this.pendingGear.length;
              for (const it of this.pendingGear) {
                if (!save.addItem(it)) {
                  save.data.dna += salvageValue(it);
                  save.data.gold = (save.data.gold || 0) + salvageGold(it);
                }
              }
              this.pendingGear = [];
              this.ui.updatePendingGear(0);
            }
            save.flush();

            this.gold += 150;
            const secMsg = securedCount > 0 ? `，安全運回 ${securedCount} 件裝備！` : '！';
            this.ui.say(`🚁 戰術撤離成功！+${rewardDna} 🧬 DNA, +150 🪙${secMsg}`, '#ffd60a', 4);
            for (const e of this.enemies) {
              if (!e.isBoss && Math.hypot(e.x - this.player.x, e.y - this.player.y) < 500) {
                e.takeDamage(9999, 10, this.player.x, this.player.y);
              }
            }
            // 撤離成功後清掉，讓 5:30 的第二窗口能再開一次
            this.extractionWell = null;
          }
        } else {
          this.extractionWell.holdTime = Math.max(0, this.extractionWell.holdTime - dt * 0.8);
        }
      }
    }

    // 5. 武器庫冷卻與攻擊 (連擊狂潮下攻速加速 35%)
    const weaponDt = this.frenzyTimer > 0 ? dt * 1.35 : dt;
    if (!this.player.isDead) this.weaponManager.update(weaponDt, this.enemies, this.particles);

    // 6. 投射物與怪物/環境碰撞檢測
    this.checkProjectileCollisions();

    // 7. 清除死亡怪物並產出掉落物
    this.cleanupDeadEnemies();

    // 8. 更新掉落物與拾取
    this.updateDropItems(dt);

    // 9. 更新粒子與跳字
    this.particles.update(dt);

    // 10. 角色專屬特質的逐幀效果
    this.player.character.tick?.(dt, this);

    // 11. 血量低於 20% 的一次性告急台詞
    if (!this.lowHpWarned && this.player.hp / this.player.maxHp < 0.2) {
      this.lowHpWarned = true;
      this.ui.say(this.player.character.lines.lowhp, '#ff0055');
    }

    // 12. 翻滾冷卻與連擊倒數更新
    this.ui.updateDash(this.player.dashMaxTimer ? this.player.dashTimer / this.player.dashMaxTimer : 0);
    if (this.combo > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 0;
        this.comboTimer = 0;
      }
      this.ui.updateCombo(this.combo, this.frenzyTimer > 0);
    }
    if (this.redFlash > 0) this.redFlash = Math.max(0, this.redFlash - dt * 1.6);
    if (this.frenzyTimer > 0) {
      this.frenzyTimer -= dt;
      if (Math.random() < 0.25) {
        this.particles.createShockwave(this.player.x, this.player.y, 25, '#00e5ff');
      }
    }

    // 音訊：把畫面中心當成聽者 (音效左右定位)，並依戰況餵入音樂張力。
    // 張力高時 BGM 會疊上 16 分音符琶音層、lead 變密、ghost hat 出現。
    sound.setListener(this.camera.x + this.vw / 2, this.vw);
    {
      const bossAlive = this.boss && !this.boss.isDead ? 0.4 : 0;
      const lowHp = this.player.hp / this.player.maxHp < 0.35 ? 0.35 : 0;
      const frenzy = this.frenzyTimer > 0 ? 0.3 : 0;
      sound.setIntensity(Math.min(1, bossAlive + lowHp + frenzy));
    }

    // 13. 更新 UI
    this.ui.updateHUD(this.player, this.gameTime, this.kills, this.gold);
    this.ui.updateBuildBtn(this.gold, this.turretCost);
    // 四種設施按鈕一起刷新 (內部有值快取，每幀呼叫不會產生多餘的 DOM 寫入)
    this.ui.updateFacilityButtons(this.gold, (type) => getFacilityCost(this, type));
    this.ui.updateHireBtn(this.mercCost, this.gold >= (this.mercCost || 1e9));
    this.ui.updateBossHUD(this.boss);
    this.ui.setObjective(objectiveText(this));

    // 14. 里程碑獎勵 (擊殺數 / 存活時間)：守塔關不跑 —— 祝福彈窗、天降水晶、隨機事件都是生存者的節奏
    if (!this.td) checkMilestones(this, dt);
  }

  // 敵人互相推擠 (separation)。
  //
  // 為什麼需要：所有近戰怪的移動程式碼只有「朝目標點直線前進」一行，沒有任何
  // 鄰居排斥，於是 250 隻上限下整群怪會塌成同一個座標、像一坨在移動。這是視覺上
  // 最強的單調來源，也讓「包夾」「繞背」這類戰術完全不存在。
  //
  // 成本控制：用空間雜湊 (44 單位一格) 把鄰居查詢從 O(n²) 壓成 O(n)；格子用
  // 平鋪的鏈結串列 (head/next + frame stamp)，暖機後每幀零配置 —— 原本若用
  // Map<cell, array> 每幀會重建數百個小陣列，反而製造 GC 壓力。
  // 無限地圖：被甩在後面太遠的雜兵搬到玩家「前進方向」的前方（畫面外），首領不動。
  // 前進方向用這段時間內玩家的位移估；站著不動時隨機方向。回傳這次搬了幾隻（測試用）
  recycleFarEnemies(dt) {
    if (isWorldBounded()) return 0;
    this._recycleTimer = (this._recycleTimer || 0) + dt;
    if (this._recycleTimer < FAR_RECYCLE_EVERY) return 0;
    this._recycleTimer = 0;
    const p = this.player;
    const from = this._recycleFrom || { x: p.x, y: p.y };
    this._recycleFrom = { x: p.x, y: p.y };
    const mx = p.x - from.x;
    const my = p.y - from.y;
    const moving = mx * mx + my * my > 20 * 20;
    const heading = moving ? Math.atan2(my, mx) : 0;
    const far2 = FAR_RECYCLE_DIST * FAR_RECYCLE_DIST;
    let moved = 0;
    for (const e of this.enemies) {
      if (e.isDead || e.isBoss) continue;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      if (dx * dx + dy * dy <= far2) continue;
      // 前方 ±60° 扇形、距離 560~700（與一般生成距離相同，剛好在畫面外）
      const a = moving ? heading + (Math.random() - 0.5) * (Math.PI * 2 / 3) : Math.random() * Math.PI * 2;
      const d = 560 + Math.random() * 140;
      e.x = p.x + Math.cos(a) * d;
      e.y = p.y + Math.sin(a) * d;
      moved++;
    }
    return moved;
  }

  applyEnemySeparation(dt) {
    const list = this.enemies;
    const n = list.length;
    if (n < 2) return;

    const CELL = 44;
    const CW = 96;                       // 96 × 44 ≈ 4200 世界單位見方
    // 網格以玩家為中心（無限地圖沒有固定原點；被甩太遠的雜兵會被搬回來，見 recycleFarEnemies，
    // 所以場上的敵人都在這個範圍內 —— 範圍外的只會被夾進邊緣格，不會出錯）
    const B = { minX: this.player.x - (CW * CELL) / 2, minY: this.player.y - (CW * CELL) / 2 };
    const WB = worldBounds();
    if (!this._sep) {
      this._sep = {
        head: new Int32Array(CW * CW),
        stamp: new Int32Array(CW * CW),
        next: new Int32Array(512),
        frame: 0,
      };
    }
    const sep = this._sep;
    if (sep.next.length < n) sep.next = new Int32Array(Math.max(256, n * 2));
    sep.frame++;
    if (sep.frame > 2000000000) {        // 極端長局才需要，整批重置
      sep.stamp.fill(0);
      sep.frame = 1;
    }

    const cellI = (v, min) => {
      const c = Math.floor((v - min) / CELL);
      return c < 0 ? 0 : (c >= CW ? CW - 1 : c);
    };

    // 建立雜湊格
    for (let i = 0; i < n; i++) {
      const e = list[i];
      if (e.isDead || e.isBoss) continue;
      const ai = e.ai;
      if (!ai || !(ai.sepMul > 0)) continue;
      const cell = cellI(e.x, B.minX) * CW + cellI(e.y, B.minY);
      if (sep.stamp[cell] !== sep.frame) {
        sep.stamp[cell] = sep.frame;
        sep.head[cell] = -1;
      }
      sep.next[i] = sep.head[cell];
      sep.head[cell] = i;
    }

    const STRENGTH = 90;                 // 最大推擠速度 (px/s)：必須大於雜兵的逼近速度，
                                         // 否則推力永遠打不贏「全部朝同一點收斂」
    const cxMin = cellI(B.minX, B.minX);
    const cyMin = cellI(B.minY, B.minY);

    for (let i = 0; i < n; i++) {
      const e = list[i];
      if (e.isDead || e.isBoss) continue;
      const ai = e.ai;
      if (!ai || !(ai.sepMul > 0)) continue;

      const ecx = cellI(e.x, B.minX);
      const ecy = cellI(e.y, B.minY);
      let px = 0;
      let py = 0;

      for (let ox = -1; ox <= 1; ox++) {
        const gx = ecx + ox;
        if (gx < cxMin || gx >= CW) continue;
        for (let oy = -1; oy <= 1; oy++) {
          const gy = ecy + oy;
          if (gy < cyMin || gy >= CW) continue;
          const cell = gx * CW + gy;
          if (sep.stamp[cell] !== sep.frame) continue;
          for (let j = sep.head[cell]; j !== -1; j = sep.next[j]) {
            if (j === i) continue;
            const o = list[j];
            const dx = e.x - o.x;
            const dy = e.y - o.y;
            const minD = (e.radius + o.radius) * 0.92;
            const d2 = dx * dx + dy * dy;
            if (d2 >= minD * minD) continue;
            const d = Math.sqrt(d2) || 0.01;
            const w = (minD - d) / minD;   // 0..1：重疊越深推得越用力
            px += (dx / d) * w;
            py += (dy / d) * w;
          }
        }
      }

      const mag = Math.sqrt(px * px + py * py);
      if (mag < 0.001) continue;
      const push = Math.min(1, mag) * STRENGTH * ai.sepMul * dt;
      const nx = (px / mag) * push;
      const ny = (py / mag) * push;
      e.x = Math.max(WB.minX, Math.min(WB.maxX, e.x + nx));
      e.y = Math.max(WB.minY, Math.min(WB.maxY, e.y + ny));
    }
  }

  // 木箱掉寶：WeaponManager 的爆炸波及木箱時呼叫 game.dropCrateLoot(...)，
  // 保留同名薄包裝，外部呼叫端不必知道它搬去 Hazards 模組了
  // 商人排程：Progression 的擊殺里程碑會呼叫 game.checkMerchantSchedule(dt)，
  // 保留同名薄包裝（同時避免 Progression ↔ Merchant 互相 import 形成循環）
  checkMerchantSchedule(dt) {
    return checkMerchantSchedule(this, dt);
  }

  // 金幣乘數：Progression 的里程碑獎勵與回歸測試都呼叫 game.goldMul()，
  // 保留同名薄包裝，呼叫端不必知道它搬去 Facilities 模組了
  goldMul() {
    return facilityGoldMul(this);
  }

  dropCrateLoot(x, y, kind = 'crate') {
    return dropCrateLoot(this, x, y, kind);
  }

  // 地面殘跡的薄包裝：把陣列交給 GroundRenderer（呼叫點不必知道它搬去哪裡了）
  addDecal(x, y, r, fill, alpha = 0.5, accent = null, life = FX.decalLife) {
    this.ground.addDecal(this.decals, x, y, r, fill, alpha, accent, life);
  }

  // 敵人空間網格：把「投射物 × 全部敵人」的 O(P·E) 降成「投射物 × 附近幾格」。
  // 滿級彈幕（上百發投射物）× 250 隻怪原本是每幀數萬次距離計算，現在只檢查
  // 投射物周圍與其半徑相符的格子。每幀重建一次（O(E) 很便宜），格子陣列重用，
  // 不每幀配置數百個小陣列。
  _buildEnemyGrid() {
    const cell = 96;
    const g = this._enemyGrid || (this._enemyGrid = { cell, map: new Map(), pool: [], used: 0, maxR: 0 });
    g.used = 0;
    g.map.clear();
    let maxR = 0;
    for (const e of this.enemies) {
      if (e.isDead) continue;
      if (e.radius > maxR) maxR = e.radius;
      const k = (Math.floor(e.x / cell) + 4096) * 8192 + (Math.floor(e.y / cell) + 4096);
      let arr = g.map.get(k);
      if (!arr) {
        arr = g.pool[g.used];
        if (!arr) arr = g.pool[g.used] = [];
        arr.length = 0;
        g.used++;
        g.map.set(k, arr);
      }
      arr.push(e);
    }
    g.maxR = maxR;
    return g;
  }

  // 走訪 (x, y) 半徑 r 內所有格子裡的敵人。回呼回傳 true 代表要求提前停止
  // （取代原本的 break），會直接結束整個走訪。
  _forEachNearbyEnemy(grid, x, y, r, fn) {
    const cell = grid.cell;
    const x0 = Math.floor((x - r) / cell);
    const x1 = Math.floor((x + r) / cell);
    const y0 = Math.floor((y - r) / cell);
    const y1 = Math.floor((y + r) / cell);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = grid.map.get((cx + 4096) * 8192 + (cy + 4096));
        if (!arr) continue;
        for (const e of arr) {
          if (fn(e) === true) return true;
        }
      }
    }
    return false;
  }

  checkProjectileCollisions() {
    // 沒有投射物就直接跳過，別為了幾隻怪白建一張網格（開局與空場時最常見）
    if (this.weaponManager.projectiles.length === 0) return;
    // 每幀只建一次網格；本次呼叫內的所有查詢（含暴擊衝擊波、塔納托斯引爆）共用
    const grid = this._buildEnemyGrid();
    for (const p of this.weaponManager.projectiles) {
      if (p.isDead || p.type === 'rocket') continue; // 火箭走自帶到達爆炸
      if (p.noCollide) continue;                        // 純視覺實體（飛行中的燃燒瓶）

      const hitR = p.radius;

      // 投射物與可引爆物判定
      for (let i = this.explodableProps.length - 1; i >= 0; i--) {
        const prop = this.explodableProps[i];
        const dx = prop.x - p.x;
        const dy = prop.y - p.y;
        const rr = hitR + prop.radius;
        if (dx * dx + dy * dy < rr * rr) {
          prop.hp -= p.damage;
          prop.flashTimer = 0.12;
          this.particles.createDamageText(prop.x, prop.y, p.damage, false);
          sound.playHit(prop.x);
          p.pierce--;
          if (p.pierce <= 0) {
            p.isDead = true;
          }
          if (prop.hp <= 0) {
            triggerPropExplosion(this, prop);
            this.explodableProps.splice(i, 1);
          }
          break;
        }
      }

      // 投射物與可破壞街頭物件 (木箱/補給油桶) 判定
      for (let i = this.destructibles.length - 1; i >= 0; i--) {
        if (p.isDead) break;
        const crate = this.destructibles[i];
        if (crate.isDead) continue;
        const dx = crate.x - p.x;
        const dy = crate.y - p.y;
        const rr = hitR + crate.radius;
        if (dx * dx + dy * dy < rr * rr) {
          const destroyed = crate.takeDamage(p.damage);
          this.particles.createDamageText(crate.x, crate.y, Math.round(p.damage), false);
          sound.playHit(crate.x);
          if (p.pierce > 0) {
            p.pierce--;
            if (p.pierce <= 0) {
              p.isDead = true;
            }
          }
          if (destroyed) {
            crate.splinter(this.particles);
            dropCrateLoot(this, crate.x, crate.y, crate.kind);
            this.destructibles.splice(i, 1);
          }
          break;
        }
      }

      // 只掃投射物附近的敵人（取代原本逐一走訪全部敵人）
      this._forEachNearbyEnemy(grid, p.x, p.y, hitR + grid.maxR, (enemy) => {
        if (p.isDead) return true; // 投射物已撞爆可引爆物件身亡，不再繼續掃怪
        if (enemy.isDead || p.hitEnemies.has(enemy)) return;

        // 平方距離比較：省掉每組碰撞一次的開根號 (滿級彈幕×兩百隻怪是每幀幾萬次運算)
        const dx = enemy.x - p.x;
        const dy = enemy.y - p.y;
        const rr = hitR + enemy.radius;
        if (dx * dx + dy * dy >= rr * rr) return;

        p.hitEnemies.add(enemy);

        // 給予傷害與擊退
        let actualDmg = p.damage;
        // 騎士長矛：每多貫穿一隻，傷害 +pierceRamp（hitEnemies 已含這一隻）
        if (p.pierceRamp) actualDmg = Math.round(actualDmg * (1 + p.pierceRamp * (p.hitEnemies.size - 1)));
        // 處刑人祝福：對低血量 (<30%) 敵人傷害 +60%
        if (this.player.blessingExecute && (enemy.hp / enemy.maxHp) < 0.3) {
          actualDmg = Math.round(actualDmg * 1.6);
        }
        // 協同：蒸汽爆破（冰凍/減速敵人被火焰/烈火海命中傷害 x2）
        if (this.player.synergies?.frozenFireMul && (enemy.freezeTimer > 0 || enemy.slowTimer > 0) &&
            (p.weaponId === 'molotov' || p.weaponId === 'napalm_sea' || p.charge === 'burn')) {
          actualDmg = Math.round(actualDmg * this.player.synergies.frozenFireMul);
        }
        // 商人火魔藥附魔
        if (this.player._fireEnchant) {
          enemy.applyBurn(CHARGE.burn.dps, CHARGE.burn.duration, p.weaponId);
        }
        // 武器自帶的點燃（雙刃風暴 / 湮滅射線）
        if (p.burnOnHit > 0) {
          enemy.applyBurn(p.burnOnHit, 2.5, p.weaponId);
        }
        // 協同：導電刀鋒 (苦無 20% 機率觸發落雷)
        if (this.player.synergies?.kunaiThunderChance &&
            (p.weaponId === 'kunai' || p.weaponId === 'ghost_shuriken') &&
            Math.random() < this.player.synergies.kunaiThunderChance) {
          this.chainShock(enemy, Math.round(actualDmg * 0.8), 'lightning');
        }

        // 基隆型態的追蹤印記：記在敵人身上，受傷 +25% (原本 markOnHit 只被
        // 存進投射物就沒有人讀，_markedTimer 只會被扣、永遠不會被設)
        if (p.markOnHit) enemy.applyMark(p.markDur, p.markBonus);
        if (p.shred) enemy.applyMark(p.shred.dur, p.shred.bonus);   // 爆彈槍破甲：沿用印記的「受傷 +X%」
        const atkElem = p.element || (p.weaponId && WEAPONS[p.weaponId]?.element) || 'physical';
        // 火海每 0.25 秒對範圍內每隻怪跳一次傷害：每跳都閃白、都跳字的話，站在火裡的怪
        // 會一直是白色剪影，畫面疊滿「40 40 40」。火海的每跳比照灼燒／中毒不閃白，
        // 跳字則把同一隻怪一秒內的傷害加總成一個數字（死掉時把剩下的一起跳出來）。
        const poolTick = p.type === 'fire_pool';
        const flashBefore = enemy.flashTimer;
        const died = enemy.takeDamage(actualDmg, p.knockback, p.x, p.y, atkElem);
        if (poolTick) enemy.flashTimer = flashBefore;
        if (died && p.mercOwner) p.mercOwner.gainKill(enemy); // 傭兵擊殺 → 全額經驗
        const appliedDmg = enemy.lastDamageTaken || actualDmg;
        this.weaponManager.recordDamage(p.weaponId, appliedDmg);
        if (enemy.lastElementRelation === 'effective') {
          this._elementCounterHits = (this._elementCounterHits || 0) + 1;
        }
        this.triggerElementReaction(enemy, atkElem, appliedDmg, p.weaponId, grid);
        if (!poolTick) {
          this.particles.createEnemyDamageText(enemy, appliedDmg, p.isCrit || p.isEvo, p.isCrit, enemy.lastElementRelation);
        } else {
          enemy._poolDmg = (enemy._poolDmg || 0) + appliedDmg;
          if (died || !(this.gameTime - enemy._poolDmgAt < 1)) {
            this.particles.createEnemyDamageText(enemy, enemy._poolDmg, p.isCrit || p.isEvo, p.isCrit, enemy.lastElementRelation);
            enemy._poolDmg = 0;
            enemy._poolDmgAt = this.gameTime;
          }
        }
        sound.playHit(enemy.x);

        // 塔納托斯（足球型態）：舊版是「每顆球每次命中傷害 +bounceDmgGrowth，第
        // implosionAt 次命中引爆」。改成命中即爆之後，一顆球只有一次命中，這段
        // 累積與引爆移到 _soccerBurst() 裡一次結算（傷害成長逐段套用、引爆照舊）。
        // 阿基里斯：每次命中為特工充能跑速 (步進值/上限/秒數都來自型態資料)
        if (p.aspect === 'achilles' && this.player) {
          const ach = (WEAPON_ASPECTS.soccer || []).find((a) => a.id === 'achilles');
          const st = (ach && ach.stats) || {};
          const step = st.speedBoostPerHit || 0.06;
          const maxStacks = Math.max(1, Math.round((st.maxSpeedBoost || 0.42) / step));
          this.player.achillesSpeedStacks = Math.min(maxStacks, (this.player.achillesSpeedStacks || 0) + 1);
          this.player.achillesSpeedTimer = st.boostDur || 4.0;
        }

        // 蓄能彈效果 (火箭的毒氣走爆炸，不在這裡)
        if (p.charge === 'burn') {
          enemy.applyBurn(CHARGE.burn.dps, CHARGE.burn.duration, p.weaponId);
        } else if (p.charge === 'chain') {
          this.chainShock(enemy, p.damage, p.weaponId);
        } else if (p.charge === 'freeze') {
          enemy.applyFreeze(p.freezeDur || CHARGE.freeze.duration);
        } else if (p.charge === 'poison') {
          enemy.applyPoison(CHARGE.poison.duration, p.weaponId);
          if (this.player?.poisonDmgMul) enemy.poisonMul = Math.max(enemy.poisonMul || 1, this.player.poisonDmgMul);
        }

        // 傳奇特效：暴擊衝擊波
        if (p.isCrit && this.player.legendaryEffects?.includes('crit_blast')) {
          this.particles.createShockwave(enemy.x, enemy.y, 45, '#ffb703');
          // 判定條件與原本完全相同（中心距離 < 55，不看半徑）；查詢半徑放大到
          // 55 + maxR 只會多掃幾格，不會改變誰受傷。
          this._forEachNearbyEnemy(grid, enemy.x, enemy.y, 55 + grid.maxR, (nearE) => {
            if (nearE !== enemy && !nearE.isDead) {
              const bdx = nearE.x - enemy.x;
              const bdy = nearE.y - enemy.y;
              if (bdx * bdx + bdy * bdy < 55 * 55) {
                nearE.takeDamage(Math.round(p.damage * 0.4), 3, enemy.x, enemy.y, atkElem);
                const blastDealt = nearE.lastDamageTaken || Math.round(p.damage * 0.4);
                this.weaponManager.recordDamage(p.weaponId, blastDealt);
                this.particles.createEnemyDamageText(nearE, blastDealt, false, false, nearE.lastElementRelation);
              }
            }
          });
        }

        // 量子足球／量子星雲球：兩段球（見 _soccerHit：命中第二隻後結清並消失）
        if (p.type === 'soccer') this._soccerHit(p, enemy, grid);
        // 幽靈手裏劍：追到第一個目標後改直線穿透（不然會繞回怪群把穿透全部用完）
        if (p.type === 'shuriken') { p.homing = 0; p.target = null; }

        // 爆彈槍 / 神聖風暴爆彈槍 / 坦克加農砲：命中引爆破片濺射
        if (p.explosionRadius > 0 && (p.type === 'bolter' || p.type === 'storm_bolter' || p.type === 'tank_shell')) {
          this.particles.createExplosion(p.x, p.y, p.explosionRadius);
          if (p.type === 'storm_bolter') {
            this.particles.createShockwave(p.x, p.y, p.explosionRadius, '#ffd166');
          }
          const splashDmg = Math.round(actualDmg * 0.65);
          this._forEachNearbyEnemy(grid, p.x, p.y, p.explosionRadius + grid.maxR, (nearE) => {
            if (nearE !== enemy && !nearE.isDead) {
              const ndx = nearE.x - p.x;
              const ndy = nearE.y - p.y;
              if (ndx * ndx + ndy * ndy <= (p.explosionRadius + nearE.radius) ** 2) {
                nearE.takeDamage(splashDmg, 8, p.x, p.y, atkElem);
                const splashDealt = nearE.lastDamageTaken || splashDmg;
                this.weaponManager.recordDamage(p.weaponId, splashDealt);
                this.particles.createEnemyDamageText(nearE, splashDealt, false, false, nearE.lastElementRelation);
              }
            }
          });
        }

        p.pierce--;
        if (p.pierce <= 0) {
          if (p.pinStun) enemy.applyStun(p.pinStun);   // 騎士長矛：最後一隻被釘在原地
          p.isDead = true;
          return true;   // 穿透耗盡 → 結束走訪（等同原本的 break）
        }
        // 相位飛刃：還有穿透就相位跳躍到下一個敵人（位置變了，這一幀不再往下掃）
        if (p.phaseJump && p.phaseJumps > 0 && this._phaseJump(p, grid)) return true;
      });
    }
  }

  // 找 (x, y) 附近 range 內最近、且不在 exclude 裡的活敵人
  _nearestEnemy(grid, x, y, range, exclude) {
    let best = null;
    let bestD = range * range;
    this._forEachNearbyEnemy(grid, x, y, range + grid.maxR, (e) => {
      if (e.isDead || (exclude && exclude.has(e))) return;
      const d = (e.x - x) ** 2 + (e.y - y) ** 2;
      if (d < bestD) { bestD = d; best = e; }
    });
    return best;
  }

  // 量子足球／量子星雲球：兩段球（命中兩隻敵人後消失）。
  //
  // 使用者回報「後來到處都是足球」：舊版球命中後只消耗一次彈跳、再彈向下一隻敵人，
  // 還能在畫面框裡來回彈，最久活到 life = 8 秒；滿級（4 顆／1.8 秒）實測同一時間場上
  // 有 12~14 顆球，而且大半是「一次都沒打中、只在畫面上彈來彈去」的空彈。
  // 第一版（v113）改成「命中即爆」把球一次結清後立刻消失，彈射手感整個不見；
  // 現在折衷成兩段：命中第一隻先結一半，球彈向附近最近的敵人，命中第二隻結清剩下的
  // 另一半後消失 —— 畫面上看得到「彈一下」，但一顆球最多只存在兩次命中。
  //
  // 傷害怎麼算（保住原本的 DPS，別讓球變成抓癢）：舊版一顆球一生可以打出「彈跳段數」
  // 次傷害（群聚時打不同隻、散開時靠 rehit 打同一隻），這裡把那些段數換算成一個總倍率
  // （SOCCER_PAYLOAD_*，用 tools/weapon-dps.mjs 的群聚／散開／貼身三欄對舊版校正），
  // 兩段各結一半；第一段找不到第二個目標時就一次結清（等於 v113 的行為）。
  // 塔納托斯：舊版是「每命中一次傷害 +bounceDmgGrowth（最多 implosionAt 次）」，
  // 這裡把同樣的累積算進總倍率，並在球的**最後一段**引發虛空引爆（半徑／傷害照型態資料）。
  //
  // 超武版本另外在最後一段裂變出一顆子球（世代上限 maxSplitGen，場上子球數有上限）。
  _soccerHit(p, enemy, grid) {
    const stages = Math.max(1, Math.round(p.soccerStages || p.bounces || 1));  // 這一發的爆發段數
    const atkElem = p.element || (p.weaponId && WEAPONS[p.weaponId]?.element) || 'physical';

    // 總倍率：整顆球一生（含兩段）該打出的傷害 = 傷害 × mult
    let mult = 1;
    if (p.implosionAt > 0) {
      const cap = Math.min(stages, p.implosionAt);
      for (let i = 1; i < cap; i++) mult += (1 + (p.bounceGrowth || 0)) ** i;
    } else {
      mult += SOCCER_BURST_PER_STAGE * (stages - 1);
    }

    // 下一段要彈去哪：附近還沒打過的活敵人（找不到就把剩下的份額在同一次結清）
    const next = (p.soccerHits || 0) + 1 < SOCCER_MAX_HITS
      ? this._nearestEnemy(grid, p.x, p.y, SOCCER_CHAIN_RANGE, p.hitEnemies)
      : null;
    const paid = p.soccerPaid || 0;                                   // 已經結算掉的份額（0~1，佔整顆球的比例）
    const share = next ? SOCCER_HIT_SHARE : Math.max(0, 1 - paid);    // 兩段各一半；沒下一隻就把剩下的結清
    const isLast = !next;
    // 這一段該打出的總傷害 = 傷害 × 總倍率 × 份額；扣掉命中流程已經給過的基本傷害，就是額外的爆發
    const bonus = Math.round(p.damage * mult * share) - Math.round(p.damage);

    if (bonus > 0 && !enemy.isDead) {
      enemy.takeDamage(bonus, p.knockback, p.x, p.y, atkElem);
      const dealtBonus = enemy.lastDamageTaken || bonus;
      this.weaponManager.recordDamage(p.weaponId, dealtBonus);
      this.particles.createEnemyDamageText(enemy, dealtBonus, true, p.isCrit, enemy.lastElementRelation);
    }
    p.soccerPaid = Math.min(1, paid + share);
    p.soccerHits = (p.soccerHits || 0) + 1;

    // 還有下一段：把球重新瞄向下一個目標（速度不變），不消失
    if (next && !isLast) {
      const sp = Math.hypot(p.vx, p.vy) || 500;
      const d = Math.hypot(next.x - p.x, next.y - p.y) || 1;
      p.vx = ((next.x - p.x) / d) * sp;
      p.vy = ((next.y - p.y) / d) * sp;
      return;
    }

    // 最後一段：消失（球不會再留在場上）
    p.isDead = true;
    const sp = Math.hypot(p.vx, p.vy) || 500;

    // 塔納托斯：最後一段引爆（舊版的第 implosionAt 次命中）
    if (p.implosionAt > 0) {
      this.camera.shake = Math.max(this.camera.shake, 12);
      this.particles.createExplosion(p.x, p.y, p.implosionRadius);
      this.particles.createShockwave(p.x, p.y, p.implosionRadius, '#b388ff');
      sound.playExplosion();
      this._forEachNearbyEnemy(grid, p.x, p.y, p.implosionRadius + grid.maxR, (nearE) => {
        if (nearE.isDead) return;
        const ndx = nearE.x - p.x;
        const ndy = nearE.y - p.y;
        if (ndx * ndx + ndy * ndy <= (p.implosionRadius + nearE.radius) ** 2) {
          nearE.takeDamage(p.implosionDamage, 8, p.x, p.y);
          this.weaponManager.recordDamage(p.weaponId, nearE.lastDamageTaken || p.implosionDamage);
          this.particles.createEnemyDamageText(nearE, nearE.lastDamageTaken || p.implosionDamage, true, true);
        }
      });
    }

    let kidsSpawned = false;
    if (p.splitGen < p.maxSplitGen) {
      const W = this.weaponManager;
      let kids = 0;
      for (const q of W.projectiles) if (q.type === 'soccer' && q.splitGen > 0 && !q.isDead) kids++;
      if (kids < 10) {
        const a = Math.atan2(p.vy, p.vx) + (Math.random() < 0.5 ? 1 : -1) * (0.6 + Math.random() * 0.6);
        const child = W.mkProjectile({
          type: 'soccer', weaponId: p.weaponId, x: p.x, y: p.y,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          damage: Math.round(p.damage * 0.6), radius: p.radius * 0.7,
          bounces: Math.max(2, Math.ceil(stages / 2)), pierce: PIERCE_ALL, life: SOCCER_CHILD_LIFE,
          soccerStages: Math.max(2, Math.ceil(stages / 2)),
          isEvo: p.isEvo, knockback: p.knockback, rehit: p.rehit, charge: p.charge,
          splitGen: p.splitGen + 1, maxSplitGen: p.maxSplitGen, afterimage: true,
        }, p.isCrit);
        child.hitEnemies.add(enemy);
        W.projectiles.push(child);
        kidsSpawned = true;
      }
    }
    // 沒有裂變的球（以及子球本身）留下最後一圈衝擊波，讓玩家看得出這一顆已經打完收工
    if (!kidsSpawned) this.particles.createShockwave(p.x, p.y, SOCCER_LAST_BLAST, p.isEvo ? '#00f59b' : '#00e5ff');
  }

  // 相位飛刃：從命中點「相位跳躍」到 phaseJump 範圍內下一個沒打過的敵人面前，
  // 並把方向對準它。回傳 true 表示有跳（呼叫端結束這一幀的掃描）。
  _phaseJump(p, grid) {
    const next = this._nearestEnemy(grid, p.x, p.y, p.phaseJump, p.hitEnemies);
    if (!next) return false;
    p.phaseJumps--;
    const dx = next.x - p.x;
    const dy = next.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    const back = next.radius + p.radius + 6;
    const ox = p.x;
    const oy = p.y;
    p.x = next.x - (dx / d) * back;
    p.y = next.y - (dy / d) * back;
    const sp = Math.hypot(p.vx, p.vy) || 560;
    p.vx = (dx / d) * sp;
    p.vy = (dy / d) * sp;
    this.particles.createArc(ox, oy, p.x, p.y, p.isEvo ? '#e0aaff' : '#7df8ff');
    return true;
  }

  cleanupDeadEnemies() {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (enemy._leaked) {   // 守塔漏怪：不算擊殺、不給任何獎勵
        if (enemy.isBoss) sound.restoreLevelTheme();
        this.enemies.splice(i, 1);
        continue;
      }
      if (enemy.isDead) {
        this.kills++;
        this.addCombo();
        // 屬性系統擊殺統計
        const atkElem = enemy.lastElementHit || 'physical';
        const foeElem = enemy.element || 'physical';
        if (this._elementKills) {
          this._elementKills[atkElem] = (this._elementKills[atkElem] || 0) + 1;
        }
        if (this._elementFoeKills) {
          this._elementFoeKills[foeElem] = (this._elementFoeKills[foeElem] || 0) + 1;
        }
        if (this.player.maxMp) this.player.mp = Math.min(this.player.maxMp, this.player.mp + MP_PER_KILL);
        // 傳奇特效：擊殺汲取生命
        if (this.player.legendaryEffects?.includes('kill_heal')) {
          this.player.heal(3);
        }
        // 祝福：嗜血契約擊殺回血
        if (this.player.blessingKillHeal) {
          this.player.heal(this.player.blessingKillHeal);
        }
        // 每日詞綴「吸血盛宴」：擊殺精英/Boss 回血
        if ((enemy.isElite || enemy.isBoss) && this._eliteHeal) {
          this.player.heal(this._eliteHeal);
        }
        // 寶藏哥布林擊殺獎勵
        if (enemy._isGoblin) {
          for (let g = 0; g < 12; g++) {
            this.dropItems.push(new DropItem(
              enemy.x + (Math.random() - 0.5) * 120,
              enemy.y + (Math.random() - 0.5) * 120, 'GOLD_COIN'));
          }
          this.dropItems.push(new DropItem(enemy.x, enemy.y, 'CHEST'));
          this.ui.say('🎁 寶藏哥布林被擊殺！金幣爆裂！', '#ffd700', 2.5);
        }
        if (enemy.isBoss) {
          this.triggerHitstop(0.08);
        } else if (enemy.isElite && this.gameTime - this._lastEliteHitstop >= ELITE_HITSTOP_GAP) {
          // 精英機率提高後，密集擊殺會讓頓格幀佔比衝到一成以上 (實測 endless 局
          // 面板出現「凍結 33–50%」)。頓格是打擊感，不是節流閥，加最小間隔。
          this._lastEliteHitstop = this.gameTime;
          this.triggerHitstop(0.035);
        }
        this.player.character.onKill?.(enemy, this);
        this.spawner.reportDeath(enemy, this.gameTime);   // 動態難度：量雜兵存活時間
        // 自爆蟲死亡殉爆：若被玩家武器擊殺且尚未引爆，原地爆裂並造成友軍連鎖傷害
        if (enemy.explodes && !enemy._exploded) {
          this.triggerBoomerExplosion(enemy, true);
        } else {
          this.particles.createDeathParticles(enemy.x, enemy.y, enemy.color, enemy.isBoss ? 28 : 8);
        }

        // 地面殘跡：雜兵死亡留血漬 (Soulstone 風格視覺回饋)
        if (!enemy.isBoss && Math.random() < FX.bloodChance) {
          const [rr, gg, bb] = this._hexRgb(enemy.color);
          this.addDecal(enemy.x, enemy.y, enemy.radius * FX.splatScale,
            `${Math.round(rr * 0.55)},${Math.round(gg * 0.5)},${Math.round(bb * 0.55)}`, 0.5);
        }

        // 掉落經驗寶石或稀有道具
        this.spawnDropItem(enemy);

        // 腐屍氣囊：死亡原地炸出毒池
        if (enemy.deathZone) {
          const z = enemy.deathZone;
          placeHazard(this, { type: 'pool', radius: z.radius, dur: z.dur, dmg: z.dmg, color: z.color, source: `${enemy.name}・毒池` }, enemy.x, enemy.y);
        }

        // 孢子母體死亡裂解成幼體 (沿用母體的血量成長係數)
        if (enemy.splitInto && this.enemies.length < this.hatchCap()) {
          // 沿用母體的血量成長，傷害與移速用目前時間/規則重算
          const scale = enemyScale(this.gameTime, this.level, this.rules);
          scale.hp = enemy.maxHp / ENEMY_TYPES[enemy.typeKey].hp;
          for (let n = 0; n < enemy.splitCount; n++) {
            const ang = (n / enemy.splitCount) * Math.PI * 2 + Math.random();
            this.enemies.push(new Enemy(
              enemy.splitInto,
              enemy.x + Math.cos(ang) * 26,
              enemy.y + Math.sin(ang) * 26,
              scale
            ));
          }
        }

        // 若 Boss 死亡，判定勝利或給予超級大寶箱
        if (enemy.isBoss) {
          this.camera.shake = 18;
          sound.playEvoFanfare();
          sound.restoreLevelTheme();

          // Boss 級焦痕
          const [rr, gg, bb] = this._hexRgb(enemy.color);
          this.addDecal(enemy.x, enemy.y, enemy.radius * FX.bossSplatScale,
            `${Math.round(rr * 0.4)},${Math.round(gg * 0.38)},${Math.round(bb * 0.42)}`, 0.62, null, FX.bossDecalLife);

          // 擊敗 15:00 的終極首領 = 任務達成
          if (enemy.isFinal) {
            this.enemies.splice(i, 1);
            this.handleGameOver(true);
            return;
          }
          // Boss 掉落大炸彈與全場磁鐵（守塔關沒有掉落物，賞金已在 spawnDropItem 入帳）
          if (!this.td) {
            this.dropItems.push(new DropItem(enemy.x - 20, enemy.y, 'MAGNET'));
            this.dropItems.push(new DropItem(enemy.x + 20, enemy.y, 'BOMB'));
          }
        }

        this.enemies.splice(i, 1);
      }
    }

    // Boss 血條跟著場上仍存活的 Boss (可能同時有階段 Boss 與終極首領)
    if (this.boss && this.boss.isDead) {
      this.boss = this.enemies.find((e) => e.isBoss && !e.isDead) || null;
    }
  }

  // 蓄能電擊：從命中的敵人往外連跳，每跳傷害衰減
  chainShock(origin, damage, weaponId, jumpsOverride = 0) {
    const { range, falloff, color } = CHARGE.chain;
    // 跳躍數可由武器型態指定 (宙斯：chainTargets 4)。先前呼叫端傳了第 4 個
    // 參數但這裡沒有收，宣告的 4 名敵人永遠只跳 3 次。
    const jumps = jumpsOverride > 0 ? jumpsOverride : CHARGE.chain.jumps;
    const hit = new Set([origin]);
    let from = origin;
    let dmg = damage;

    for (let j = 0; j < jumps; j++) {
      let next = null;
      let bestD = range * range;
      for (const e of this.enemies) {
        if (e.isDead || hit.has(e)) continue;
        const d = (e.x - from.x) ** 2 + (e.y - from.y) ** 2;
        if (d < bestD) {
          bestD = d;
          next = e;
        }
      }
      if (!next) break;

      dmg = Math.round(dmg * falloff);
      if (dmg < 1) break;
      this.particles.createArc(from.x, from.y, next.x, next.y, color);
      next.takeDamage(dmg, 1, from.x, from.y, 'shock');
      const dealt = next.lastDamageTaken || dmg;
      this.weaponManager.recordDamage(weaponId, dealt);
      this.particles.createEnemyDamageText(next, dealt, true, false, next.lastElementRelation);
      hit.add(next);
      from = next;
    }
  }

  // 增殖胞囊孵化：吐出雜兵 (沿用目前關卡的雜兵血量成長係數)
  spawnHatchling(hatcher) {
    if (this.enemies.length + this._pendingSpawns.length >= this.hatchCap()) return;
    const scale = enemyScale(this.gameTime, this.level, this.rules);
    scale.hp *= this.spawner.adaptiveHpMul;   // 動態難度同樣套用在孵化小怪
    for (let i = 0; i < (hatcher.hatchCount || 1); i++) {
      const ang = Math.random() * Math.PI * 2;
      // 不能直接 push 進 this.enemies：孵化是在敵人 update 迴圈裡觸發的，
      // 當場加入會讓新生怪在同一幀被 update + 撞擊判定 (玩家還沒看到就吃傷害)
      this._pendingSpawns.push(new Enemy(
        hatcher.hatchMinion,
        hatcher.x + Math.cos(ang) * (hatcher.radius + 10),
        hatcher.y + Math.sin(ang) * (hatcher.radius + 10),
        scale
      ));
    }
    this.particles.createExplosion(hatcher.x, hatcher.y, 46);
    sound.playExplosion();
  }

  spawnDropItem(enemy) {
    // 每一隻死掉的敵人都會走這裡：順手記圖鑑擊殺與任務用的精英／首領數
    if (this._killsByType) {
      this._killsByType[enemy.typeKey] = (this._killsByType[enemy.typeKey] || 0) + 1;
      if (enemy.isBoss) this._bossKills++;
      else if (enemy.isElite) this._eliteKills++;
    }
    // 守塔：擊殺賞金直接入帳，不掉經驗寶石／金幣／消耗品（所以也沒有升級卡）。
    // 裝備與珠寶是跨局收穫，照常掉落
    if (this.td) {
      this.gold += bounty(enemy);
      this.rollGearDrop(enemy);
      this.rollJewelDrop(enemy);
      return;
    }
    const rand = Math.random();
    let kind = 'EXP_GREEN';

    if (enemy.isBoss) {
      kind = 'EXP_GOLD';
      // Boss 必掉幸運輪盤補給箱與高階戰術道具 (終極首領打完直接勝利，箱子撿不到，略過)
      if (!enemy.isFinal) {
        this.dropItems.push(new DropItem(enemy.x + 24, enemy.y + 24, 'CHEST', 'boss'));   // 首領寶藏箱：多次升級
        const bossConsumables = ['ELIXIR', 'MANNA_PRISM', 'STOPWATCH', 'HOLY_WATER'];
        const pickBossC = bossConsumables[Math.floor(Math.random() * bossConsumables.length)];
        this.dropItems.push(new DropItem(enemy.x - 24, enemy.y + 24, pickBossC));
      }
    } else if (enemy.exp >= 3) {
      kind = 'EXP_PURPLE';
    } else if (rand < 0.008) {
      kind = 'UNBAN_TICKET'; // 0.8% 解除封鎖券
    } else if (rand < 0.008 + 0.015) {
      kind = 'MAGNET'; // 1.5% 磁鐵
    } else if (rand < 0.008 + 0.015 + BOMB_TUNING.dropChance) {
      // 全場重創炸彈：掉落率由 BOMB_TUNING 控制（原 1.5%，現 1.0%）
      kind = 'BOMB';
    } else if (rand < 0.058) {
      kind = 'ROAST_CHICKEN'; // 2% 烤雞回血
    } else if (rand < 0.128) {
      kind = 'GOLD_COIN'; // 7% 金幣
    } else if (rand < 0.35) {
      kind = 'EXP_BLUE'; // 藍色水晶
    }

    // 精英怪掉得更好：保底紫水晶，22% 機率掉幸運補給箱，35% 機率掉落戰術消費道具 (惡魔城風格)，另有機率改噴金幣
    if (enemy.isElite && !enemy.isBoss) {
      if (enemy.affixKey === 'sealer') {
        // 封印精英：必掉解除封鎖券！破除詛咒的戰略獎勵
        this.dropItems.push(new DropItem(enemy.x - 18, enemy.y, 'UNBAN_TICKET'));
      } else if (Math.random() < 0.12) {
        // 其他精英怪：12% 機率掉落解除封鎖券
        this.dropItems.push(new DropItem(enemy.x - 18, enemy.y, 'UNBAN_TICKET'));
      }

      if (Math.random() < 0.22) {
        this.dropItems.push(new DropItem(enemy.x + 18, enemy.y, 'CHEST'));
      } else if (Math.random() < 0.17) {   // 原 0.35：道具太多，v125 減半（見 Hazards.js dropCrateLoot）
        const cKeys = ['POTION', 'ATK_POTION', 'SHIELD_POTION', 'LUCK_POTION', 'STOPWATCH', 'HOLY_WATER', 'MANNA_PRISM', 'MAGIC_TICKET', 'ELIXIR'];
        const pick = cKeys[Math.floor(Math.random() * cKeys.length)];
        this.dropItems.push(new DropItem(enemy.x + 18, enemy.y, pick));
      } else if (Math.random() < 0.25) {
        kind = 'GOLD_COIN';
      } else if (kind === 'EXP_GREEN' || kind === 'EXP_BLUE') {
        kind = 'EXP_PURPLE';
      }
    }

    this.dropItems.push(new DropItem(enemy.x, enemy.y, kind));
    this.rollGearDrop(enemy);
    this.rollJewelDrop(enemy);
  }

  // 珠寶掉落：Boss 必掉（稀有度偏高），精英 20%、雜兵 0.4%
  rollJewelDrop(enemy) {
    let n = 0;
    let boost = 0;
    if (enemy.isFinal) { n = JEWEL_DROP.finalBoss; boost = 1.5; }
    else if (enemy.isBoss) { n = JEWEL_DROP.boss; boost = 1.0; }
    else if (enemy.isElite) { n = Math.random() < JEWEL_DROP.elite ? 1 : 0; boost = 0.3; }
    else n = Math.random() < JEWEL_DROP.normal ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const id = rollJewel(boost);
      // 終極首領一倒就直接勝利結算、地上的東西撿不到 —— 直接收進珠寶袋
      if (enemy.isFinal) {
        save.addJewel(id);
        this.runJewels[id] = (this.runJewels[id] || 0) + 1;
        continue;
      }
      const a = Math.random() * Math.PI * 2;
      this.dropItems.push(new DropItem(enemy.x + Math.cos(a) * 30, enemy.y + Math.sin(a) * 30, 'JEWEL', id));
    }
  }

  // 打寶掉落：只有精英與 Boss 會噴裝備 (雜兵噴裝會讓倉庫瞬間爆掉且毫無驚喜感)
  rollGearDrop(enemy) {
    let chance = 0;
    let rarityBoost = 0;

    if (enemy.isFinal) {
      chance = 1;
      rarityBoost = 3;          // 終極首領保底一件，且大幅偏向高稀有度
    } else if (enemy.isBoss) {
      chance = 1;
      rarityBoost = 1.2;
    } else if (enemy.isElite) {
      chance = 0.22;
      rarityBoost = 0;
    }
    if (chance === 0 || Math.random() >= chance) return;

    const ilvl = itemLevelFor(this.level ? this.level.difficulty : 1, this.gameTime);
    const item = rollItem({ rarity: rollRarity(rarityBoost), ilvl });
    const offset = enemy.isBoss ? 34 : 0;
    this.dropItems.push(new DropItem(enemy.x + offset, enemy.y, 'GEAR', item));
  }

  updateDropItems(dt) {
    // 場上堆太多時給未進入拾取半徑的掉落物一點被動牽引。超過門檻才啟動，
    // 平常撿取手感不變；牽引很慢，遠處的水晶仍然要花時間才會過來。
    const drift = this.dropItems.length > DRIFT_THRESHOLD ? DRIFT_SPEED : 0;

    let inFlight = 0;
    for (let i = this.dropItems.length - 1; i >= 0; i--) {
      const item = this.dropItems[i];
      item.update(dt, this.player, drift);
      if (item.isAttracted && !item.collected) inFlight++;

      // 逾時未撿的雜物折算成金幣再移除。直接蒸發等於「打了怪卻什麼都沒拿到」，
      // 玩家既沒成長也看不到回收回饋；折算金幣至少讓擊殺不白費。
      if (item.expired) {
        this.recycleDrop(item);
        this.dropItems.splice(i, 1);
        continue;
      }

      if (item.collected) {
        this.handleItemPickup(item);
        this.dropItems.splice(i, 1);
        // 開箱/升級會切換狀態機 (CHEST_MODAL/LEVEL_UP)：剩餘掉落物等恢復後再撿，
        // 避免同幀疊加 (雙箱互蓋、升級卡被箱子蓋掉)
        if (this.state !== 'PLAYING') break;
      }
    }

    // 等這一波全部落袋才彈升級卡。逐顆立刻彈窗的話，磁鐵一次灌進大量經驗會變成
    // 「彈窗 → 回 PLAYING 撿下一顆 → 再彈窗」反覆數十次；而非 PLAYING 狀態
    // 不重繪畫布 (見 loop())，玩家看到的就是畫面凍結、升級卡狂跳，音效卻正常。
    this.capNonExpiringDrops();

    // 但不能無限等 —— 密集刷怪時場上可能永遠有水晶在飛，所以最多壓 0.6 秒。
    if (this.pendingLevelUps > 0 && this.state === 'PLAYING') {
      this._levelUpHold += dt;
      if (inFlight === 0 || this._levelUpHold >= 0.6) {
        this._levelUpHold = 0;
        this.triggerLevelUp();
      }
    } else {
      this._levelUpHold = 0;
    }
  }

  // 過期或被上限擠掉的掉落物折算金幣。累積到一定量才提示一次，
  // 否則長局會被回收訊息洗版。
  recycleDrop(item) {
    const worth = item.type === 'gold'
      ? Math.round(item.value * facilityGoldMul(this))
      : Math.max(1, Math.round((item.value || 1) * 0.5));
    this.gold += worth;
    this._recycleTally = (this._recycleTally || 0) + worth;
    if (this._recycleTally >= 25) {
      this.ui.say(`♻️ 回收未拾取的戰利品 +${this._recycleTally} 🪙`, '#ffb703', 1.8);
      this._recycleTally = 0;
    }
  }

  // 裝備/寶箱/消費道具/補給不會過期，長局或掛機時會無上限堆在地上，
  // 每幀照樣 update + draw。超過上限就把最舊的折算掉。
  capNonExpiringDrops() {
    let over = 0;
    for (const d of this.dropItems) if (d.life === Infinity) over++;
    over -= NON_EXPIRING_DROP_CAP;
    if (over <= 0) return;
    for (let i = 0; i < this.dropItems.length && over > 0; i++) {
      if (this.dropItems[i].life !== Infinity) continue;
      this.recycleDrop(this.dropItems[i]);
      this.dropItems.splice(i, 1);
      i--;
      over--;
    }
  }

  handleItemPickup(item) {
    if (item.type === 'exp') {
      sound.playGem(item.x);
      // 裝備「領悟」詞條放大經驗水晶 (每顆至少 1)
      const val = Math.max(1, Math.round(item.value * (1 + (this.player.metaExp || 0)) * this.rules.expMul));
      // 只累積待處理的升級數，彈窗留到整批掉落物都吸完才觸發 (見 updateDropItems)
      this.pendingLevelUps += this.player.gainExp(val);
      if (this.player.pigPickupHeal && Math.random() < 0.20) this.player.heal(3);
    } else if (item.type === 'magnet') {
      sound.playPowerup();
      // 全場經驗水晶瞬間全部吸向玩家
      for (const d of this.dropItems) {
        d.isAttracted = true;
      }
    } else if (item.type === 'bomb') {
      sound.playExplosion(item.x);
      this.camera.shake = 20;
      // 全場重創（不是一鍵抹除）：非 Boss 吃「當前生命 × 比例」，Boss 吃固定傷害。
      // 9999 會讓清場沒有代價，也讓後期難度設計失去意義（見 BOMB_TUNING 的說明）。
      for (const e of this.enemies) {
        if (!e.isBoss) {
          const dmg = Math.max(BOMB_TUNING.fieldDamageMin, e.hp * BOMB_TUNING.fieldDamageRatio);
          e.takeDamage(dmg, BOMB_TUNING.knockback, this.player.x, this.player.y);
        } else {
          e.takeDamage(BOMB_TUNING.bossDamage, BOMB_TUNING.knockback, this.player.x, this.player.y);
        }
      }
    } else if (item.type === 'heal') {
      sound.playHeal();
      this.player.heal(item.heal);
      this.particles.createDamageText(this.player.x, this.player.y, `+${item.heal} HP`, false);
    } else if (item.type === 'gold') {
      sound.playCoin(item.x);
      this.gold += Math.round(item.value * facilityGoldMul(this));
      if (this.player.pigPickupHeal && Math.random() < 0.20) this.player.heal(3);
    } else if (item.type === 'chest') {
      if (item.item === 'boss') this.openBossChest();
      else this.openLuckyChest();
    } else if (item.type === 'jewel') {
      // 撿到當下就寫進存檔：陣亡、放棄任務、甚至直接關掉網頁都不會丟
      const j = JEWELS[item.item];
      if (!j) return;
      save.addJewel(j.id);
      this.runJewels[j.id] = (this.runJewels[j.id] || 0) + 1;
      sound.playPowerup();
      this.particles.createShockwave(this.player.x, this.player.y, 70, j.color);
      this.particles.createDamageText(this.player.x, this.player.y - 20, `${j.icon} ${j.name}`, false);
      this.ui.say(`${j.icon} 撿到${j.name}！已收進珠寶袋（陣亡也會保留）`, j.color, 1.8);
    } else if (item.type === 'gear') {
      const gear = item.item;
      if (!gear) return;
      if (!this.pendingGear) this.pendingGear = [];
      this.pendingGear.push(gear);
      // 超出上限就把最舊的自動分解 —— 原本無上限，長局會累積到數百上千件，
      // 而回收時本來就多半是分解掉的
      let autoSalvaged = 0;
      while (this.pendingGear.length > PENDING_GEAR_CAP) {
        const old = this.pendingGear.shift();
        this.gold += salvageGold(old);
        autoSalvaged++;
      }
      if (autoSalvaged > 0) {
        this.ui.say(`♻️ 暫存已滿，自動分解 ${autoSalvaged} 件舊裝備`, '#9fb0c8', 1.6);
      }
      this.ui.updatePendingGear(this.pendingGear.length);
      const color = RARITIES[gear.rarity].color;
      sound.playEvoFanfare();
      this.particles.createShockwave(this.player.x, this.player.y, 130, color);
      this.ui.say(`拾獲 ${itemName(gear)}！(暫存待回收)`, color, 2.6);
    } else if (item.type === 'supply') {
      // 街頭空投物資箱：金幣 + 回血 + 金色衝擊波
      const gold = Math.round(30 * facilityGoldMul(this));
      this.gold += gold;
      this.player.heal(25);
      sound.playPowerup();
      this.particles.createShockwave(this.player.x, this.player.y, 150, '#ffb703');
      this.particles.createDamageText(this.player.x, this.player.y, `+${gold} 🪙 +25 HP`, false);
    } else if (item.type === 'consumable') {
      const cDef = CONSUMABLE_ITEMS[item.subType];
      if (!cDef) return;
      sound.playPickup();

      // 先疊到同款的格子，再放進空格；兩格都被別款占滿才即拾即用
      const pockets = this.player.pockets;
      const same = pockets.findIndex((s) => s && s.id === item.subType && s.count < POCKET_STACK);
      const empty = pockets.indexOf(null);
      if (same >= 0) {
        pockets[same].count++;
        this.ui.updatePockets(pockets);
        this.ui.say(`道具【${cDef.name}】堆疊 (${pockets[same].count}/${POCKET_STACK})！`, cDef.color, 2.0);
      } else if (empty >= 0) {
        pockets[empty] = { id: item.subType, count: 1 };
        this.ui.updatePockets(pockets);
        showHint(this, 'pocket');
        const key = 'EFCV'[empty] || 'E';
        this.ui.say(save.data.settings.autoPocket === false
          ? `獲得道具【${cDef.name}】！[${key}] 鍵使用`
          : `獲得道具【${cDef.name}】！自動使用：${cDef.auto}`, cDef.color, 2.2);
      } else {
        this.activateConsumable(item.subType);
        this.ui.say(`口袋已滿，拾獲並立即使用【${cDef.name}】！`, cDef.color, 2.0);
      }
    } else if (item.type === 'unban_ticket' || item.kind === 'UNBAN_TICKET') {
      sound.playPowerup();
      this.particles.createShockwave(this.player.x, this.player.y, 110, '#ff2a85');
      this.banishesLeft = (this.banishesLeft || 0) + 1;

      // 1. 解除戰場上被「封印精英」鎖住的武器
      let unsealedCount = 0;
      if (this.weaponManager && this.weaponManager.weapons) {
        for (const [, wItem] of this.weaponManager.weapons.entries()) {
          if (wItem.sealedBy) {
            if (wItem.sealedBy.sealedWeapon) wItem.sealedBy.sealedWeapon = null;
            wItem.sealedBy = null;
            unsealedCount++;
          }
        }
        if (unsealedCount > 0) {
          this.ui.updateSkillSlots(this.weaponManager);
          this.particles.createDamageText(this.player.x, this.player.y - 45, `🔓 武器解鎖 x${unsealedCount}`, false);
        }
      }

      // 2. 解除卡池中被封印的項目 (技能/配件)
      let unbannedName = null;
      if (this.banished && this.banished.size > 0) {
        const arr = Array.from(this.banished);
        const unbannedId = arr.pop();
        this.banished.delete(unbannedId);
        unbannedName = WEAPONS[unbannedId]?.name || PASSIVES[unbannedId]?.name || unbannedId;
      }

      this.particles.createDamageText(this.player.x, this.player.y - 20, `🎟️ 封印券 +1 (剩 ${this.banishesLeft} 次)`, false);

      if (unbannedName && unsealedCount > 0) {
        this.ui.say(`🎟️ 戰略解鎖！【${unbannedName}】重返卡池，戰場封印解除（封印剩 ${this.banishesLeft} 次）`, '#ff2a85', 3.0);
      } else if (unbannedName) {
        this.ui.say(`🎟️ 封鎖解除！【${unbannedName}】重返卡池（封印剩 ${this.banishesLeft} 次）`, '#ff2a85', 2.8);
      } else if (unsealedCount > 0) {
        this.ui.say(`🎟️ 獲得解除封鎖券！戰場封印粉碎，封印次數 +1（剩 ${this.banishesLeft} 次）`, '#ff2a85', 2.8);
      } else {
        this.ui.say(`🎟️ 獲得解除封鎖券！封印次數 +1（目前剩 ${this.banishesLeft} 次）`, '#ff2a85', 2.2);
      }
    }
  }

  triggerLevelUp() {
    if (this.pendingLevelUps > 0) this.pendingLevelUps--;
    this.state = 'LEVEL_UP';
    this.ui.say(this.player.character.lines.levelup, this.player.character.accent);

    this.presentUpgradeChoices(null);
  }

  // 生成並顯示三張升級卡；excludeKeys = 上一輪顯示的卡 (reroll 時用)
  presentUpgradeChoices(excludeKeys) {
    const opts = this.ui.generateUpgradeOptions(this.weaponManager, excludeKeys, this.banished);
    this.renderUpgradeChoices(opts, false);
  }

  // 把目前這組卡畫出來（silent = 封印換卡時重畫，不再播一次升級音效）
  renderUpgradeChoices(opts, silent) {
    this._shownUpgradeOpts = opts;
    this._shownUpgradeKeys = opts.map(upgradeKeyOf);
    this.ui.showUpgradeCards(
      opts,
      this.gold,
      this.rerollCost,
      (selectedOption) => this.applyUpgradeOption(selectedOption),
      () => this.tryRerollUpgrade(),
      {
        silent,
        banishesLeft: this.banishesLeft,
        skipsLeft: this.skipsLeft,
        skipGold: GAME_CONFIG.SKIP_GOLD,
        onBanish: (opt) => this.banishUpgrade(opt),
        onSkip: () => this.skipUpgrade(),
      }
    );
  }

  // 封印：這張卡的武器／配件本局不再出現，只把這一張換成新的（其他兩張保留，
  // 否則封印就等於一次免費重抽）。沒有可換的卡就只拿掉這張。
  banishUpgrade(opt) {
    if (this.state !== 'LEVEL_UP' || this.banishesLeft <= 0 || !isBanishable(opt)) return;
    this.banished.add(opt.id);
    this.banishesLeft--;
    const shown = this._shownUpgradeOpts || [];
    const keep = shown.filter((o) => upgradeKeyOf(o) !== upgradeKeyOf(opt));
    const keepKeys = new Set(keep.map(upgradeKeyOf));
    const fresh = this.ui.generateUpgradeOptions(this.weaponManager, [...keepKeys, upgradeKeyOf(opt)], this.banished)
      .find((o) => !keepKeys.has(upgradeKeyOf(o)) && !(o.id && this.banished.has(o.id)));
    const next = shown.map((o) => (o === opt ? fresh : o)).filter(Boolean);
    sound.playHurt();
    this.ui.say(`🚫 已封印【${opt.name}】：本局不再出現`, '#ff6b6b', 1.6);
    // 全部都被封印光了（極端情況）：退回急救包，不讓玩家卡在空白的選卡畫面
    this.renderUpgradeChoices(next.length > 0 ? next : this.ui.generateUpgradeOptions(this.weaponManager, null, this.banished), true);
  }

  // 跳過：這次不選任何升級，換一點本局金幣
  skipUpgrade() {
    if (this.state !== 'LEVEL_UP' || this.skipsLeft <= 0) return;
    this.skipsLeft--;
    this.gold += GAME_CONFIG.SKIP_GOLD;
    this.ui.levelUpModal.classList.add('hidden');
    this.ui.updateHUD(this.player, this.gameTime, this.kills, this.gold);
    this.ui.say(`⏭️ 跳過升級 +${GAME_CONFIG.SKIP_GOLD} 🪙`, '#9fb0c8', 1.4);
    this.continueAfterLevelUp();
  }

  // 選完（或跳過）一張升級卡之後：還有待處理的升級就接著開下一輪，否則回到戰鬥
  // （若剛才選的是「命運轉盤」開啟了 CHEST_MODAL，先留在開箱畫面，等領完才繼續）
  continueAfterLevelUp() {
    if (this.state === 'CHEST_MODAL') return;
    if (this.pendingLevelUps > 0) {
      this.triggerLevelUp();
    } else {
      this.state = 'PLAYING';
    }
  }

  // 金幣 reroll：扣 60 金，重抽不重複的三選一
  tryRerollUpgrade() {
    if (this.state !== 'LEVEL_UP') return;
    if (this._shownUpgradeKeys.length <= 1) {
      this.ui.flashRerollDenied('沒有其他選項了！');
      return;
    }
    if (this.gold < this.rerollCost) {
      this.ui.flashRerollDenied();
      sound.playHurt();
      return;
    }
    this.gold -= this.rerollCost;
    this.ui.updateHUD(this.player, this.gameTime, this.kills, this.gold);
    this.ui.updateBuildBtn(this.gold, this.turretCost);
    sound.playGem();
    this.presentUpgradeChoices(this._shownUpgradeKeys);
  }

  applyUpgradeOption(selectedOption) {
    this.applyUpgradeEffect(selectedOption);
    // 檢查是否還有多餘升級 (連續升級)。改看待處理計數 —— 原本比對銀行內的 exp，
    // 一次跨多級時 gainExp 已把 exp 扣光，條件不成立，多出來的升級卡就被吃掉了。
    this.continueAfterLevelUp();
  }

  // 只套用一張升級卡的效果（不動遊戲狀態）：升級選卡與首領寶藏箱共用
  applyUpgradeEffect(selectedOption) {
    if (selectedOption.type === 'evo') {
      // 圖鑑：進化會把基礎武器（和武器配方件）吃掉，先記下來
      this._weaponsSeen.add(selectedOption.baseId);
      const pair = WEAPONS[selectedOption.baseId]?.pairPassive;
      if (pair && WEAPONS[pair]) this._weaponsSeen.add(pair);
      this.weaponManager.evolveWeapon(selectedOption.baseId, selectedOption.targetId);
      save.markEvolved(selectedOption.targetId); // 圖鑑 ★ 標記 (跨局保留)
      this._evosThisRun++;
      this.ui.say(this.player.character.lines.evolve, this.player.character.accent);
      checkSynergies(this);
    } else if (selectedOption.type === 'weapon_upgrade' || selectedOption.type === 'weapon_new') {
      this.weaponManager.upgradeWeapon(selectedOption.id);
      checkSynergies(this);
    } else if (selectedOption.type === 'passive_upgrade' || selectedOption.type === 'passive_new') {
      this.weaponManager.addOrUpgradePassive(selectedOption.id);
    } else if (selectedOption.type === 'special') {
      this.applySpecialCard(selectedOption);
    } else if (selectedOption.type === 'heal') {
      this.player.heal(this.player.maxHp * 0.5);
      this.gold += Math.round(50 * facilityGoldMul(this));
    }

    this.ui.updateSkillSlots(this.weaponManager);
  }

  // 首領寶藏箱的一次升級：照升級卡的卡池抽（尊重封印名單與欄位上限），
  // 超武能合成就優先合成；不開特殊奇遇與急救包。沒有任何可升級的回傳 null
  rollChestUpgrade() {
    const opts = this.ui.generateUpgradeOptions(this.weaponManager, null, this.banished)
      .filter((o) => o.type !== 'special' && o.type !== 'heal');
    if (opts.length === 0) return null;
    return opts.find((o) => o.isEvo) || opts[Math.floor(Math.random() * opts.length)];
  }

  // 首領寶藏箱：當場依序套用 N 次升級（每次重抽，才抓得到「剛升滿 → 可以合成超武」），
  // 開箱畫面只負責展示結果
  // 這一箱開幾次（BOSS_CHEST_COUNTS 的權重）；rand 可注入，測試才驗得到每一種次數
  rollBossChestCount(rand = Math.random) {
    const table = GAME_CONFIG.BOSS_CHEST_COUNTS;
    let r = rand() * table.reduce((a, [, w]) => a + w, 0);
    for (const [n, w] of table) { if (r < w) return n; r -= w; }
    return table[table.length - 1][0];
  }

  openBossChest(count = this.rollBossChestCount()) {
    this._chestsOpened++;
    this.state = 'CHEST_MODAL';
    sound.pauseBGM();
    sound.playEvoFanfare();

    const shown = [];
    for (let i = 0; i < count; i++) {
      const opt = this.rollChestUpgrade();
      if (!opt) {
        // 全部都滿了：退回金幣（吸血鬼倖存者也是這樣）
        const g = Math.round(150 * facilityGoldMul(this));
        this.gold += g;
        shown.push({ name: '金幣', desc: `全部滿級 +${g} 🪙`, icon: '🪙', isGold: true });
        continue;
      }
      const from = opt.nextLevel ? opt.nextLevel - 1 : 0;
      this.applyUpgradeEffect(opt);
      shown.push({
        name: opt.name,
        icon: opt.icon,
        isGold: !!opt.isEvo,
        desc: opt.isEvo ? '✨ 超武進化！'
          : opt.isNew ? `NEW ${opt.type === 'weapon_new' ? '新武器' : '新配件'}`
          : opt.tag && opt.tag.startsWith('超武覺醒') ? opt.tag
          : `LV ${from} → ${opt.nextLevel}`,
      });
    }

    this.ui.showLuckyChest(count, shown, () => {
      sound.resumeBGM();
      this.ui.updateHUD(this.player, this.gameTime, this.kills, this.gold);
      this.ui.updateBuildBtn(this.gold, this.turretCost);
      this.particles.createShockwave(this.player.x, this.player.y, 200, '#ffd60a');
      this.continueAfterLevelUp();
    }, { title: '👑 首領寶藏箱 👑', subtitle: `開出 ${count} 次升級！` });
  }

  // ── 方向 3：特殊升級卡 ──
  applySpecialCard(card) {
    switch (card.specialId) {
      case 'nuke_strike':
        this.camera.shake = Math.max(this.camera.shake, 20);
        sound.playExplosion();
        for (const e of this.enemies) {
          if (e.isBoss) e.takeDamage(BOMB_TUNING.bossDamage, BOMB_TUNING.knockback, this.player.x, this.player.y);
          else {
            const dmg = Math.max(BOMB_TUNING.fieldDamageMin, e.hp * BOMB_TUNING.fieldDamageRatio);
            e.takeDamage(dmg, BOMB_TUNING.knockback, this.player.x, this.player.y);
          }
        }
        this.particles.createExplosion(this.player.x, this.player.y, 250);
        // Player 用的是 invulnerableTimer，沒有 invincible 這個欄位 ——
        // 原本這行只是寫了一個沒人讀的屬性，卡片宣稱的「3 秒無敵」完全沒發生
        this.player.invulnerableTimer = Math.max(this.player.invulnerableTimer || 0, 3);
        this.ui.say('💣 軌道核彈發射！3 秒無敵！', '#ff0055', 3);
        break;
      case 'gene_mutate': {
        const wIds = [...this.weaponManager.weapons.keys()];
        if (wIds.length > 0) {
          const pickId = wIds[Math.floor(Math.random() * wIds.length)];
          const wItem = this.weaponManager.weapons.get(pickId);
          // 上限是武器自己的 maxLevel。原本硬寫 7，而所有基礎武器 maxLevel 都是 5、
          // 各等級索引表長度也都是 5 —— 升到 6/7 級會索引到 undefined，
          // WeaponManager 的 for (i < undefined) 一次都不跑，該武器整局啞火。
          const maxLv = WEAPONS[pickId].maxLevel || 5;
          wItem.level = Math.min(wItem.level + 2, maxLv);
          this.ui.say(`🧬 ${WEAPONS[pickId].name} 突變到 LV ${wItem.level}！`, '#00f59b', 2.5);
        }
        break;
      }
      case 'lucky_wheel':
        this.openLuckyChest();
        break;
      case 'gold_rush':
        this.gold += Math.round(200 * facilityGoldMul(this));
        // 只開計時器，不動 metaGoldMul。原本是 metaGoldMul *= 2 再由 goldMul()
        // 乘一次 → 實際 ×4；而且到期固定 /= 2，30 秒內吃到第二次就永久洩漏 ×2。
        this._goldRushTimer = 30;
        this.ui.say('🪙 淘金狂潮！30 秒金幣翻倍！', '#ffb703', 3);
        break;
      case 'full_heal':
        this.player.hp = this.player.maxHp;
        this.player.shield = (this.player.shield || 0) + 50;
        this.player.maxShield = Math.max(this.player.maxShield || 0, this.player.shield);
        this.ui.say('💖 完全復活 + 50 護盾！', '#ff69b4', 2.5);
        break;
    }
    this.particles.createShockwave(this.player.x, this.player.y, 200, card.color || '#ffb703');
    sound.playEvoFanfare();
  }


  handleGameOver(isVictory = false) {
    // 結算保護：一局只能結算一次，且結算過程中不能再進來。
    // _settled 是「本局已結算」旗標 (start() 會重設)，_settling 擋的是結算
    // 中途的遞迴呼叫 —— 兩者都需要：實測只擋遞迴時，連續呼叫兩次結算會讓
    // DNA 重複入帳 (60 → 62 → 64)。
    if (this._settled || this._settling) return;
    this._settled = true;
    this._settling = true;
    try {
      this.settleRun(isVictory);
    } catch (err) {
      // 結算中途拋例外時，state 已經變成 GAME_OVER（update 不會再跑），
      // 而結算面板是唯一的出口 —— 例外被 loop 的 catch 吞掉就會永久卡死。
      // 這裡保證一定回得到主選單。
      console.error('[結算] 流程發生例外，改為直接返回主選單', err);
      try {
        returnToMenu(this);
      } catch (e2) {
        console.error('[結算] 連返回主選單都失敗', e2);
      }
    } finally {
      this._settling = false;
    }
  }

  // 每日任務用的本局數據（js/quests.js 的 stat 欄位）
  collectRunStats(isVictory) {
    // 武器家族傷害：超武的傷害算回它的基礎武器（進化時已繼承基礎武器的累計傷害）
    const baseOf = (id) => {
      const def = WEAPONS[id];
      if (!def || !def.isEvo) return id;
      return Object.keys(WEAPONS).find((k) => WEAPONS[k].evoTarget === id) || id;
    };
    const weaponDamage = {};
    for (const [id, item] of this.weaponManager.weapons) {
      const b = baseOf(id);
      weaponDamage[b] = (weaponDamage[b] || 0) + (item.totalDamage || 0);
    }
    return {
      kills: this.kills,
      elites: this._eliteKills,
      bosses: this._bossKills,
      survive: this.gameTime,
      evos: this._evosThisRun,
      jewels: Object.values(this.runJewels || {}).reduce((a, b) => a + b, 0),
      chests: this._chestsOpened,
      gold: this.gold,
      clears: isVictory ? 1 : 0,
      weaponDamage,
      elementCounterHits: this._elementCounterHits || 0,
      elementKills: this._elementKills || { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 },
      elementFoeKills: this._elementFoeKills || { fire: 0, frost: 0, shock: 0, toxic: 0, physical: 0 },
    };
  }

  settleRun(isVictory = false) {
    this.state = 'GAME_OVER';
    sound.stopBGM();
    // 效能取樣：整場的最壞一幀與峰值敵人數寫進存檔（最近 5 筆），
    // 之後玩家回報卡頓時可以直接讀，不必請他開 console 或猜機型。
    // 放在結算最前面：後面的存檔／UI 流程就算拋例外，這筆診斷資料也已經留下。
    save.recordPerfRun({
      ...this._perfRun,
      mode: this.modeId,
      level: this.level && this.level.id,
      time: this.gameTime,
      cleared: isVictory,
    });
    save.consumeBoosters(); // 本局結算了才真正消耗戰術興奮劑
    const lines = this.player.character.lines;
    // 守塔三星：通關時依剩餘命數評價（≥90% ★★★、≥50% ★★、其餘 ★），只記最佳
    const tdStars = this.td && isVictory && this.core ? tdStarsFor(this.core.hp / this.core.maxHp) : 0;
    const endlessWaves = this.td && this.level.endless ? Math.max(0, this.td.waveIdx - 1) : 0;   // 打破核心的那一波不算守住
    if (this.td && this.level.endless) this.ui.say(`♾️ 無盡防線：守住了 ${endlessWaves} 波`, '#ffd166', 4);
    const result = save.recordRun(this.level.id, {
      stars: tdStars,
      waves: endlessWaves,
      time: this.gameTime,
      kills: this.kills,
      level: this.player.level,
      cleared: isVictory,
      dnaMult: this.level.dnaMult * (this.difficulty.dnaMult || 1),
      nextLevel: this.level.next,
      // 每日挑戰成績獨立 (daily 欄位)：不寫入該關 best、不解鎖下一關，但 DNA 照發
      skipProgress: this.isDaily,
      modeId: this.modeId,
      gold: this.gold,
    });
    // 難度逐級開放：非每日挑戰的通關記到該難度；該模式的關卡全部通關即解鎖下一難度
    // （守塔記守塔的、生存者記生存者的，見 save.js 的 recordDifficultyClear）
    if (tdStars) {
      this.ui.say(`${'★'.repeat(tdStars)}${'☆'.repeat(3 - tdStars)} 守住 ${Math.ceil(this.core.hp)}/${this.core.maxHp} 命${tdStars < 3 ? '（剩 90% 以上可拿三星）' : '！'}`, '#ffd166', 4);
    }
    if (isVictory && !this.isDaily) {
      const newDiff = save.recordDifficultyClear(this.diffKey, this.level.id, this.modeId);
      if (newDiff) this.ui.say(`🔓 新難度解鎖：${DIFFICULTIES[newDiff].name}！`, '#ffd166', 4);
    }

    if (this.isDaily && this.dailyConfig) {
      save.recordDailyRun({
        date: this.dailyConfig.date,
        time: this.gameTime,
        cleared: isVictory,
      });
    }

    // 圖鑑與每日任務：本局數據一次寫入（陣亡、放棄任務也照算）
    for (const id of this.weaponManager.weapons.keys()) this._weaponsSeen.add(id);
    save.recordCodex({ weapons: [...this._weaponsSeen], kills: this._killsByType });
    const questsBefore = save.dailyQuests().map((q) => q.progress >= q.target);
    const questsAfter = save.progressQuests(this.collectRunStats(isVictory));
    this._questsDone = questsAfter.filter((q, i) => q.progress >= q.target && !questsBefore[i]).length;

    // 局內待回收裝備結算：通關 100% 入庫，陣亡隨機保留 50% (撤離井是當場入庫，不留旗標)
    const savedGear = [];
    const lostGear = [];
    const salvagedGear = []; // 倉庫滿 → 自動分解換 DNA，跟真的入庫要分開列
    const secure = (it) => {
      if (save.addItem(it)) savedGear.push(it);
      else {
        save.data.dna += salvageValue(it);
        save.data.gold = (save.data.gold || 0) + salvageGold(it);
        salvagedGear.push(it);
      }
    };
    if (this.pendingGear && this.pendingGear.length > 0) {
      if (isVictory) {
        for (const it of this.pendingGear) secure(it);
      } else {
        const shuffled = shuffleInPlace([...this.pendingGear]);
        // 真正 50%：Math.ceil 在只有 1 件時等於 100% 保留，與說明不符
        let keepCount = Math.floor(shuffled.length * 0.5);
        if (shuffled.length % 2 === 1 && Math.random() < 0.5) keepCount++;
        for (const it of shuffled.slice(0, keepCount)) secure(it);
        lostGear.push(...shuffled.slice(keepCount));
      }
      save.flush();
      this.pendingGear = [];
      this.ui.updatePendingGear(0);
    }

    // ── 成就系統檢查 ──
    const newAchievements = checkAchievements(this, isVictory);

    this.ui.showGameOver(
      {
        isVictory: isVictory,
        gameTime: this.gameTime,
        kills: this.kills,
        level: this.player.level,
        gold: this.gold,
        line: isVictory ? lines.win : lines.death,
        codename: this.player.character.codename,
        levelName: this.isDaily
          ? `每日挑戰·${this.level.name} (${this.dailyConfig?.date || ''})`
          : this.level.name,
        dna: result.dna,
        totalDna: save.data.dna,
        totalGold: save.data.gold,
        bestTime: this.isDaily
          ? (save.data.daily && save.data.daily.date === this.dailyConfig?.date ? save.data.daily.bestTime || 0 : 0)
          : (save.bestOf(this.level.id, this.modeId)?.time || 0),
        unlockedName: result.unlockedNew ? LEVELS[this.level.next].name : null,
        unlockedWeapon: result.unlockedWeapon ? WEAPONS[result.unlockedWeapon] : null,
        achievements: newAchievements,
        blessings: this.blessings,
        synergies: this.activeSynergies,
        deathRecap: isVictory ? null : this.deathRecap(),
      },
      this.weaponManager,
      { savedGear, lostGear, salvagedGear, jewels: this.runJewels, questsDone: this._questsDone || 0 }
    );

    // 解鎖新關卡後，選單要立刻反映
    if (result.unlockedNew) {
      this.ui.buildLevelSelect(LEVELS, getMode(this.modeId).levelOrder, save, (id) => {
        this.levelId = id;
        save.set({ lastLevel: id });
      }, this.levelId);
    }
  }

  // 顯示設定（存檔 settings）→ 跳字模式、閃光、震動。選單或暫停面板改設定後也會呼叫
  applyDisplaySettings() {
    const st = save.data.settings || {};
    this.particles.damageTextMode = ['all', 'crit', 'off'].includes(st.damageNumbers) ? st.damageNumbers : 'all';
    this.particles.reduceFlash = !!st.reduceFlash;
    this._shakeOn = st.screenShake !== false;
    this._flashMul = st.reduceFlash ? 0.35 : 1;
    if (this.camera) this.setOrientation(st.orientation || 'auto');
  }

  render() {
    // 螢幕震動偏移（顯示設定可關閉；camera.shake 仍照常衰減，只是不畫出來）
    const shake = this._shakeOn === false ? 0 : this.camera.shake;
    const shakeX = (Math.random() - 0.5) * shake;
    const shakeY = (Math.random() - 0.5) * shake;

    const renderCam = {
      x: this.camera.x + shakeX,
      y: this.camera.y + shakeY,
    };

    // 繪製地板漸層 + 網格 (本身即不透明滿版，不需另外清屏)
    this.ground.drawFloorGrid(this.ctx, this.level || LEVELS.street, renderCam, this.vw, this.vh, this.gameTime || 0);
    if (this.td) this.td.draw(this.ctx, renderCam);   // 守塔路線

    // 繪製場景裝飾 (地板之上、掉落物之下)
    drawDecor(this.ctx, renderCam, this.level || LEVELS.street, this.vw, this.vh);

    // 地面殘跡 (血漬/焦痕，實體之下)
    this.ground.drawDecals(this.ctx, renderCam, this.decals, this.vw, this.vh);

    // 全域色調 overlay (Soulstone 風格調光：場景染上關卡色，角色保持原色)
    this.ground.drawColorGrade(this.ctx, this.vw, this.vh, this.level || LEVELS.street);

    // 對比層：地板這一層（地面＋裝飾＋殘跡＋色調）整體壓暗一階，之後才畫實體。
    // 實體 sprite 已有烘焙好的深色外框，但那只是「與相鄰像素」的局部對比；
    // 地板若與角色同亮度，雜兵成群時剪影就會糊在一起。成本固定一次 fillRect。
    this.ground.applyEntityContrast(this.ctx, this.vw, this.vh, this.level || LEVELS.street);

    // 繪製掉落物
    for (const item of this.dropItems) {
      item.draw(this.ctx, renderCam);
    }

    // 繪製可引爆場景物件 (油桶/載具)
    drawExplodableProps(this, renderCam);

    // 繪製可破壞街頭物件 (木箱/補給油桶)
    for (const crate of this.destructibles) {
      crate.draw(this.ctx, renderCam);
    }

    // 繪製戰術撤離井
    if (this.extractionWell && this.extractionWell.active) {
      this.drawExtractionWell(renderCam);
    }

    // 繪製地形機制 (毒霧圈 / 地雷警示)
    drawHazards(this, renderCam);
    drawAltar(this, this.ctx, renderCam);

    // 技能演出的地面層（符火陣、血霧、蓮花、音波、丹爐）：畫在敵人與角色「之下」
    drawSignatureFX(this.ctx, renderCam, this, 'ground');

    // 繪製武器投射物 (地面積火最底層)
    this.weaponManager.draw(this.ctx, renderCam);

    // 繪製基地核心 (守塔模式)
    if (this.core) this.core.draw(this.ctx, renderCam);

    // 繪製戰術地基槽 (Tactical Sockets)
    if (this.level && this.level.sockets) {
      for (const s of this.level.sockets) {
        const isOccupied = this.turrets.some(t => t.socket === s || (Math.hypot(t.x - s.x, t.y - s.y) < 25));
        const isHovered = (this.placement && this.placement.socket === s) || this.buildMenuSocket === s;
        drawSocket(this.ctx, renderCam, s, isOccupied, isHovered, this.gameTime);
      }
    }

    // 選中的塔：先把射程圈畫在地板上（畫在塔底下才不會蓋住砲口與星等）
    if (this.inspectedTurret && this.turrets.includes(this.inspectedTurret)) {
      drawTurretRange(this.ctx, renderCam, this.inspectedTurret, this.gameTime);
    }

    // 繪製砲塔
    for (const t of this.turrets) {
      t.draw(this.ctx, renderCam);
      if (t.eliteTier > 0 && this.td) drawTurretStars(this.ctx, renderCam, t);
    }

    // 灼燒／中毒光暈墊在怪的腳下（火星與毒泡仍畫在本體之上，見下方）
    Enemy.drawStatusGlows(this.ctx, renderCam, this.enemies, 'under');

    // 繪製怪物（守塔：未被揭露的潛行怪半透明；魔盾怪外面一圈藍色護盾，越薄越淡）
    for (const enemy of this.enemies) {
      const hidden = enemy.stealth && !enemy.revealed;
      if (hidden) this.ctx.globalAlpha = 0.3;
      enemy.draw(this.ctx, renderCam);
      if (hidden) this.ctx.globalAlpha = 1;
      if (enemy.ward > 0 && !enemy.isDead) {
        const c = this.ctx;
        c.strokeStyle = `rgba(77,171,247,${(0.35 + 0.55 * enemy.ward / enemy.wardMax).toFixed(2)})`;
        c.lineWidth = 3;
        c.beginPath();
        c.arc(enemy.x - renderCam.x, enemy.y - renderCam.y, enemy.drawRadius * 1.35, 0, Math.PI * 2);
        c.stroke();
      }
    }
    Enemy.drawStatusGlows(this.ctx, renderCam, this.enemies, 'over');
    if (this.td) this.td.drawBadges(this.ctx, renderCam);   // 守塔：重甲標記
    this.drawSealChains(renderCam);
    this.drawBossPylons(renderCam);

    // 繪製敵方投射物
    for (const ep of this.enemyProjectiles) {
      ep.draw(this.ctx, renderCam);
    }

    // 繪製傭兵 (隊友，畫在敵人之上、特工之下)
    for (const m of this.mercenaries) {
      m.draw(this.ctx, renderCam);
    }

    // 繪製星界軍盟軍部隊 (步兵、戰車)
    if (this.alliedUnits) {
      for (const u of this.alliedUnits) {
        u.draw(this.ctx, renderCam);
      }
    }

    // 武器掛載：斜背/後腰的武器畫在角色「之下」（才會被身體擋住一部分，像真的背在身上），
    // 主手與腰前的武器畫在角色之上。分兩層是為了讓四把武器不互相疊在一起。
    this.weaponManager.drawHeldWeapons(this.ctx, renderCam, 'back');

    // 繪製主角特工鴨
    if (!(this.td && this.player.isDead)) this.player.draw(this.ctx, renderCam);   // 守塔英雄陣亡等復活時不畫

    // 手上的武器畫在角色之上：這是「帶了什麼武器」最直接的視覺答案
    this.weaponManager.drawHeldWeapons(this.ctx, renderCam, 'front');

    // 繪製流浪黑市商人
    if (this.merchant) {
      drawMerchant(this, renderCam);
    }

    // 繪製粒子、衝擊波與傷害飄字
    // 劍陣（萬劍歸宗）畫在粒子之前：劍氣壓在傷害飄字與衝擊波之下，數字才讀得清楚
    drawSwordFormation(this.ctx, renderCam, this);
    drawSignatureFX(this.ctx, renderCam, this, 'upper');
    this.particles.draw(this.ctx, renderCam);
    drawTwist(this, this.ctx, renderCam);

    // 畫面後製：暗角 + 玩家聚光，讓視覺焦點集中在主角身上
    this.ground.drawVignette(this.ctx, this.vw, this.vh, this.level || LEVELS.street);

    // Boss 大招紅閃 (畫面邊緣泛紅，最上層)
    if (this.redFlash > 0) {
      const ctx = this.ctx;
      const g = ctx.createRadialGradient(
        this.vw / 2, this.vh / 2, Math.min(this.vw, this.vh) * 0.35,
        this.vw / 2, this.vh / 2, Math.max(this.vw, this.vh) * 0.75);
      g.addColorStop(0, 'rgba(255,0,60,0)');
      g.addColorStop(1, `rgba(255,0,60,${(0.3 * this.redFlash * (this._flashMul ?? 1)).toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.vw, this.vh);
    }

    // 守塔模式的專屬指示 (威脅來向箭頭 + 核心危急的畫面回饋)
    this.drawDefenseIndicators(renderCam);
    // 生存者模式的畫面外戰術事件導引浮標 (祭壇／商人／撤離井／首領寶箱)
    if (!this.td) this.drawTacticalWaypoints(renderCam);
    if (!this.td) drawBounty(this, this.ctx);

    // 繪製滑鼠/觸控建造預覽幽靈與射程範圍 (Placement Ghost)
    if (this.placement) {
      drawPlacementGhost(this.ctx, renderCam, this.placement, this);
    }

    // 小地圖（守塔關整張圖都在畫面上，不需要）
    if (!this.td) this.drawMinimap();
  }

  // 首領進入 50% HP 狂暴二階段：展開 16 秒超載護盾（減傷 55%），並在戰場周圍生成 3 座靈脈破盾陣眼。
  // 玩家踩破全部 3 座陣眼即可直接炸碎護盾、重創首領 12% 最大生命並附加 6 秒 +35% 易傷。
  spawnBossPhasePylons(boss) {
    if (!boss || boss.isDead || this.td) return;
    boss.phaseShieldTimer = 16.0;
    const p = this.player;
    const cx = (boss.x + p.x) * 0.5;
    const cy = (boss.y + p.y) * 0.5;
    const b = worldBounds();
    const baseAng = Math.random() * Math.PI * 2;
    const dist = 210;
    this.bossPylons = [];
    for (let i = 0; i < 3; i++) {
      const ang = baseAng + (i / 3) * Math.PI * 2;
      const px = Math.max(b.minX + 60, Math.min(b.maxX - 60, cx + Math.cos(ang) * dist));
      const py = Math.max(b.minY + 60, Math.min(b.maxY - 60, cy + Math.sin(ang) * dist));
      this.bossPylons.push({
        x: px,
        y: py,
        radius: 44,
        charge: 0,
        maxCharge: 0.55,
        broken: false,
        boss,
      });
    }
    this.particles.createShockwave(boss.x, boss.y, 260, '#00f5d4');
    this.ui.say(
      `🛡️ ${boss.name} 展開二階段【超載護盾】！踩破周圍 3 座靈脈陣眼即可破盾重創！`,
      '#00f5d4',
      4.0
    );
  }

  updateBossPylons(dt) {
    if (!this.bossPylons || this.bossPylons.length === 0) return;
    const boss = this.bossPylons[0].boss;
    if (!boss || boss.isDead || !(boss.phaseShieldTimer > 0)) {
      this.bossPylons = [];
      return;
    }
    const p = this.player;
    if (!p || p.isDead) return;

    let brokenCount = 0;
    for (const py of this.bossPylons) {
      if (py.broken) {
        brokenCount++;
        continue;
      }
      const dx = p.x - py.x;
      const dy = p.y - py.y;
      const touchR = py.radius + p.radius;
      if (dx * dx + dy * dy <= touchR * touchR) {
        // 翻滾衝刺經過陣眼直接瞬間踩破；一般走入約 0.55 秒踩破
        py.charge = p.isDashing ? py.maxCharge : py.charge + dt;
        if (py.charge >= py.maxCharge) {
          py.broken = true;
          brokenCount++;
          sound.playLightning();
          this.particles.createShockwave(py.x, py.y, 120, '#00f5d4');
          this.particles.createArc(py.x, py.y, boss.x, boss.y, '#00f5d4');
        }
      } else if (py.charge > 0) {
        py.charge = Math.max(0, py.charge - dt * 0.5);
      }
    }

    if (brokenCount >= this.bossPylons.length) {
      boss.phaseShieldTimer = 0;
      this.bossPylons = [];
      const shatterDmg = Math.max(150, Math.round(boss.maxHp * 0.12));
      boss.slowTimer = Math.max(boss.slowTimer || 0, 4.0);
      boss.applyMark?.(6.0, 0.35);
      this.damageEnemy(boss, shatterDmg, 0, p.x, p.y, null, 'shock');
      this.particles.createExplosion(boss.x, boss.y, 240, true);
      this.camera.shake = Math.max(this.camera.shake, 16);
      sound.playExplosion(boss.x);
      this.ui.say('💥 靈脈陣眼全破！首領超載護盾崩解，承受巨量破盾傷害並陷入易傷！', '#ffd166', 3.8);
    }
  }

  drawBossPylons(cam) {
    if (!this.bossPylons || this.bossPylons.length === 0) return;
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin((this.gameTime || 0) * 6);
    for (const py of this.bossPylons) {
      if (py.broken) continue;
      const sx = py.x - cam.x;
      const sy = py.y - cam.y;
      const bx = py.boss.x - cam.x;
      const by = py.boss.y - cam.y;

      ctx.save();
      // 與首領相連的能量鎖鏈
      ctx.strokeStyle = `rgba(0, 245, 212, ${(0.28 + 0.22 * pulse).toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -(this.gameTime || 0) * 40;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // 陣眼底圈
      ctx.fillStyle = `rgba(0, 245, 212, ${(0.16 + 0.12 * pulse).toFixed(2)})`;
      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(sx, sy, py.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 踩破進度環
      if (py.charge > 0) {
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(sx, sy, py.radius + 6, -Math.PI / 2, -Math.PI / 2 + (py.charge / py.maxCharge) * Math.PI * 2);
        ctx.stroke();
      }

      ctx.font = '22px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⚡', sx, sy);
      ctx.font = 'bold 11px sans-serif';
      ctx.fillStyle = '#00f5d4';
      ctx.fillText('破盾陣眼', sx, sy + py.radius + 13);
      ctx.restore();
    }
  }

  // 生存者模式：當挑戰祭壇、流浪商人、戰術撤離井、首領破盾陣眼或首領王冠寶箱位於畫面外時，
  // 在螢幕邊緣繪製帶距離與倒數的脈動戰術浮標，不必低頭在 96px 小地圖上找方向。
  drawTacticalWaypoints(camera) {
    const targets = this._waypointTargets || (this._waypointTargets = []);
    targets.length = 0;
    if (this.altar) {
      const limit = this.altar.timeLimit || 25;
      const rem = this.altar.state === 'idle' ? Math.ceil(30 - this.altar.t) : Math.ceil(limit - this.altar.t);
      const cName = this.altar.contractName || '祭壇';
      targets.push({
        x: this.altar.x,
        y: this.altar.y,
        icon: this.altar.icon || '⚔️',
        label: `${cName} ${Math.max(1, rem)}s`,
        color: this.altar.color || '#c77dff',
      });
    }
    if (this.bossPylons && this.bossPylons.length > 0) {
      for (const py of this.bossPylons) {
        if (!py.broken) {
          targets.push({ x: py.x, y: py.y, icon: '⚡', label: '破盾陣眼', color: '#00f5d4' });
        }
      }
    }
    if (this.merchant) {
      targets.push({ x: this.merchant.x, y: this.merchant.y, icon: '🏪', label: `商人 ${Math.max(1, Math.ceil(this.merchant.timer))}s`, color: '#ffd166' });
    }
    if (this.extractionWell && this.extractionWell.active) {
      targets.push({ x: this.extractionWell.x, y: this.extractionWell.y, icon: '🚁', label: `撤離 ${Math.max(1, Math.ceil(this.extractionWell.life))}s`, color: '#00e5ff' });
    }
    for (const d of this.dropItems) {
      if (d.type === 'chest' && (d.item === 'boss' || d.icon === '👑')) {
        targets.push({ x: d.x, y: d.y, icon: '👑', label: '首領寶箱', color: '#ff4d6d' });
        break;
      }
    }
    if (targets.length === 0) return;

    const ctx = this.ctx;
    const cx = this.vw / 2;
    const cy = this.vh / 2;
    const mTop = 74;
    const mBottom = 78;
    const mLeft = 58;
    const mRight = Math.max(64, Math.min(this.vw * 0.2, 168));
    const pulse = 0.78 + 0.22 * Math.sin((this.gameTime || 0) * 6);

    for (const t of targets) {
      const sx = t.x - camera.x;
      const sy = t.y - camera.y;
      if (sx >= 24 && sx <= this.vw - 24 && sy >= 24 && sy <= this.vh - 24) continue;

      const dx = sx - cx;
      const dy = sy - cy;
      const distPx = Math.hypot(dx, dy) || 1;
      const ux = dx / distPx;
      const uy = dy / distPx;
      const halfW = ux >= 0 ? (cx - mRight) : (cx - mLeft);
      const halfH = uy >= 0 ? (cy - mBottom) : (cy - mTop);
      const k = Math.min(halfW / Math.abs(ux || 1e-6), halfH / Math.abs(uy || 1e-6));
      const ax = cx + ux * k;
      const ay = cy + uy * k;
      const ang = Math.atan2(uy, ux);
      const meters = Math.max(1, Math.round(Math.hypot(t.x - this.player.x, t.y - this.player.y) / 10));

      ctx.save();
      ctx.translate(ax, ay);
      ctx.globalAlpha = pulse;

      // 方向外箭頭
      ctx.save();
      ctx.rotate(ang);
      ctx.fillStyle = t.color;
      ctx.beginPath();
      ctx.moveTo(24, 0);
      ctx.lineTo(12, -8);
      ctx.lineTo(15, 0);
      ctx.lineTo(12, 8);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // 圓角膠囊底板
      ctx.fillStyle = 'rgba(6, 10, 18, 0.86)';
      ctx.strokeStyle = t.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(-34, -18, 68, 36, 10);
      ctx.fill();
      ctx.stroke();

      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t.icon, -18, -3);

      ctx.font = '800 10px "Chakra Petch", system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${meters}m`, 11, -4);

      ctx.font = '700 9px "Noto Sans TC", sans-serif';
      ctx.fillStyle = t.color;
      ctx.fillText(t.label, 0, 10);

      ctx.restore();
    }
  }


  // 守塔模式的畫面資訊層。
  //
  //   1. 核心危急時只有中央一條血條在變紅，玩家若正在畫面另一側清怪就不會察覺。
  //      這裡補一圈低頻脈動的紅暈，用餘光就看得見。
  //   2. 威脅來向箭頭：只在「沒有固定路線」的守塔關卡才畫。固定路線的關卡
  //      （js/tdlevels.js 的 td_*）路線本身就是來向指示 —— 而且 td_* 的怪一律從
  //      入口沿路走向核心，畫箭頭只是重複路線已經說過的資訊，還會壓到頂部 HUD。
  //
  // 成本：一次線性掃描 enemies（不做排序以外的額外配置），且只有守塔模式才跑。
  drawDefenseIndicators(camera) {
    if (!this.core || this.mode.enemyTarget !== 'core') return;
    const ctx = this.ctx;
    const core = this.core;
    // 邊緣留白刻意大於 HUD 高度：箭頭若壓在頂部狀態列上，玩家讀到的是「HUD 壞了」
    // 而不是「那邊有敵人」。
    const m = 64;
    // 只有「真的在畫面外」的敵人才需要方向指示；核心附近的可見敵人用眼睛看就好。
    const visible = (x, y) => x > -24 && x < this.vw + 24 && y > -24 && y < this.vh + 24;
    const hasLanes = !!(this.level && this.level.paths && this.level.paths.length);

    // 核心危急：邊緣紅暈 (與 Boss 大招的 redFlash 疊加，取較強者)
    if (core.status === 'critical') {
      const beat = 0.55 + 0.45 * Math.sin(this.gameTime * 4.5);
      const a = 0.16 + beat * 0.14;
      const g = ctx.createRadialGradient(
        this.vw / 2, this.vh / 2, Math.min(this.vw, this.vh) * 0.3,
        this.vw / 2, this.vh / 2, Math.max(this.vw, this.vh) * 0.72);
      g.addColorStop(0, 'rgba(255,0,60,0)');
      g.addColorStop(1, `rgba(255,0,60,${a.toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.vw, this.vh);
    }

    // 威脅來向（僅無固定路線的守塔關卡）：掃描畫面外的敵人（上限 120 隻），
    // 依「相對核心的角度」聚合成最多 3 個箭頭，箭頭上的數字是該方向的敵人數。
    if (hasLanes) return;
    const groups = new Map();
    let considered = 0;
    for (const e of this.enemies) {
      if (e.isDead || e.isBoss) continue;
      if (considered++ > 120) break;          // 硬上限：不隨敵人數無限成長
      if (visible(e.x - camera.x, e.y - camera.y)) continue;
      const key = `${Math.round(Math.atan2(e.y - core.y, e.x - core.x) / 0.45)}`;
      const d = (e.x - core.x) ** 2 + (e.y - core.y) ** 2;
      const cur = groups.get(key);
      if (cur) { cur.n++; if (d < cur.d) { cur.d = d; } }
      else groups.set(key, { x: e.x, y: e.y, n: 1, d });
    }
    if (groups.size === 0) return;

    const list = [...groups.values()].sort((a, b) => a.d - b.d).slice(0, 3);
    const cx = this.vw / 2;
    const cy = this.vh / 2;
    // 右側留白加大：那條直欄是技能／道具／搖桿的固定操作區，箭頭壓上去會蓋住
    // 玩家正在按的按鈕。手機版該欄佔比更高，所以用畫面比例而不是固定值。
    const mRight = Math.max(m, Math.min(this.vw * 0.2, 176));
    for (const g of list) {
      const dirX = g.x - camera.x - cx;
      const dirY = g.y - camera.y - cy;
      const len = Math.hypot(dirX, dirY) || 1;
      const ux = dirX / len;
      const uy = dirY / len;
      // 把方向射線夾到「畫面內縮」的矩形邊界：水平往右時用較大的右側留白
      const halfW = ux >= 0 ? this.vw / 2 - mRight : this.vw / 2 - m;
      const t = Math.min(halfW / Math.abs(ux || 1e-6), (this.vh / 2 - m) / Math.abs(uy || 1e-6));
      const ax = cx + ux * t;
      const ay = cy + uy * t;
      const ang = Math.atan2(uy, ux);
      const warm = g.d < 900 * 900;           // 900 單位內視為「快到了」

      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(ang);
      ctx.fillStyle = warm ? 'rgba(255,59,92,0.95)' : 'rgba(255,183,3,0.85)';
      ctx.beginPath();
      ctx.moveTo(24, 0);
      ctx.lineTo(-10, -15);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-10, 15);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(4,6,12,0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();

      if (g.n > 1) {
        ctx.rotate(-ang);
        ctx.font = '900 13px "Chakra Petch", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(4,6,12,0.9)';
        ctx.strokeText(String(g.n), -26, 0);
        ctx.fillStyle = '#fff';
        ctx.fillText(String(g.n), -26, 0);
      }
      ctx.restore();
    }
  }


  drawExtractionWell(camera) {
    const ctx = this.ctx;
    const well = this.extractionWell;
    const rx = well.x - camera.x;
    const ry = well.y - camera.y;

    ctx.save();
    ctx.translate(rx, ry);

    const pulse = (Math.sin(this.gameTime * 4) + 1) * 0.5;
    ctx.strokeStyle = `rgba(0, 229, 255, ${0.4 + pulse * 0.4})`;
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, well.radius + pulse * 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const progress = Math.min(1, well.holdTime / well.requiredTime);
    ctx.fillStyle = 'rgba(0, 229, 255, 0.18)';
    ctx.beginPath();
    ctx.arc(0, 0, well.radius, 0, Math.PI * 2);
    ctx.fill();

    if (progress > 0) {
      ctx.strokeStyle = '#ffd60a';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, well.radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      ctx.stroke();
    }

    ctx.font = '22px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🚁', 0, 0);

    ctx.fillStyle = '#00e5ff';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(`撤離進度 ${Math.round(progress * 100)}%`, 0, well.radius + 18);

    ctx.restore();
  }

  // 全域色調 overlay：關卡色上下漸層，極淡染上場景 (角色繪製在其上，不受影響)

  drawMinimap() {
    const ctx = this.ctx;
    const size = this.vw < 620 ? 96 : 136;
    const pad = this.vw < 620 ? 10 : 18;
    // 安全區：瀏海機/圓角/Home 條會吃掉右下角，CSS 的動作欄有讓開 env(safe-area-inset-*)，
    // 但 canvas 小地圖原本沒有，於是在手機上被裁切、位置與動作欄對不上。
    if (this._mmInsetKey !== this.vw + 'x' + this.vh) {
      this._mmInsetKey = this.vw + 'x' + this.vh;
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) 0';
      document.body.appendChild(probe);
      const cs = getComputedStyle(probe);
      this._mmInset = { r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0 };
      probe.remove();
    }
    const ox = this.vw - size - pad - this._mmInset.r;
    const oy = this.vh - size - pad - this._mmInset.b;

    // 以「守塔目標」為中心的局部視野。整張地圖 4000 單位縮到 136px 的話所有東西
    // 會擠成一團，只顯示周圍 RANGE 單位才看得出敵人分佈與 Boss 方位。
    // 守塔模式改成以基地核心為中心：這個模式要守的是核心，小地圖以玩家為中心時
    // 反而看不出「哪一側正在被圍」。
    const RANGE = 1300;
    const k = size / (RANGE * 2);
    const cx = ox + size / 2;
    const cy = oy + size / 2;
    const anchor = this.core || this.player;
    const toX = (wx) => cx + (wx - anchor.x) * k;
    const toY = (wy) => cy + (wy - anchor.y) * k;

    ctx.save();
    ctx.fillStyle = 'rgba(6, 10, 18, 0.72)';
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(ox, oy, size, size, 8);
    ctx.fill();
    ctx.stroke();
    ctx.clip();

    // 地形底色：取關卡主題色，小地圖才會跟主畫面同一個氣氛（原本每關都是同一塊深藍黑）
    const th = (this.level || LEVELS.street).theme;
    if (th) {
      ctx.fillStyle = th.mid;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(ox, oy, size, size);
      ctx.globalAlpha = 1;
    }

    // 世界座標格線 (每 500 單位一格，隨錨點移動)：讓玩家從格線的滑動感知自己在移動，
    // 以及兩圈距離環 (約 1/3、2/3 視野半徑) 估算敵群離自己多遠
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    const G = 500;
    ctx.beginPath();
    for (let wx = Math.floor((anchor.x - RANGE) / G) * G; wx <= anchor.x + RANGE; wx += G) {
      ctx.moveTo(toX(wx), oy); ctx.lineTo(toX(wx), oy + size);
    }
    for (let wy = Math.floor((anchor.y - RANGE) / G) * G; wy <= anchor.y + RANGE; wy += G) {
      ctx.moveTo(ox, toY(wy)); ctx.lineTo(ox + size, toY(wy));
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.10)';
    for (const rr of [RANGE * 0.34, RANGE * 0.67]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rr * k, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 地形與特殊事件：每一種各有自己的圖示，並列入圖例（legend: icon → 名稱）
    const legend = new Map();
    const mechs = (this.level && this.level.mechs) || [];
    const iconFont = `${size < 120 ? 9 : 11}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // pin=true 的重要事件跑出範圍時貼在小地圖邊緣，當方位指示
    const mark = (wx, wy, icon, name, pin = false) => {
      let x = toX(wx);
      let y = toY(wy);
      const outside = x < ox + 6 || x > ox + size - 6 || y < oy + 6 || y > oy + size - 6;
      if (outside && !pin) return;
      x = Math.max(ox + 6, Math.min(ox + size - 6, x));
      y = Math.max(oy + 6, Math.min(oy + size - 6, y));
      ctx.font = iconFont;
      ctx.fillText(icon, x, y);
      legend.set(icon, name);
    };

    if (this.altar) mark(this.altar.x, this.altar.y, '⚔️', '挑戰祭壇', true);

    // 縮圈結界（深淵）：安全圈邊界
    if (this._shrinkCircle) {
      const scMech = mechs.find((m) => m.type === 'shrinkCircle');
      ctx.strokeStyle = scMech ? scMech.color : '#b388ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(toX(0), toY(0), this._shrinkCircle.radius * k, 0, Math.PI * 2);
      ctx.stroke();
      legend.set(MECH_INFO.shrinkCircle.icon, MECH_INFO.shrinkCircle.name);
    }
    // 冰面是整張地圖的特性，沒有位置可標，只列進圖例
    if (mechs.some((m) => m.type === 'ice')) legend.set(MECH_INFO.ice.icon, MECH_INFO.ice.name);

    // 地面區域 (毒池／熔岩／流沙等)：用各自的顏色標出範圍，走位前先看得到危險區；
    // 認得的地形再在中心放一個圖示（MECH_INFO），並逐項收進圖例
    for (const hz of this.hazards) {
      const hx = toX(hz.x);
      const hy = toY(hz.y);
      ctx.fillStyle = hz.color || '#ffffff';
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(2, hz.r * k), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      const info = MECH_INFO[hz.kind];
      if (info) mark(hz.x, hz.y, info.icon, info.name);
    }

    // 地圖邊界 (走近時才會出現在小地圖上，提示別撞牆)；無限地圖沒有邊界
    if (isWorldBounded()) {
      const b = worldBounds();
      ctx.strokeStyle = 'rgba(255, 0, 85, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(toX(b.minX), toY(b.minY), (b.maxX - b.minX) * k, (b.maxY - b.minY) * k);
    }

    // 目前畫面視野
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(toX(this.camera.x), toY(this.camera.y), this.vw * k, this.vh * k);

    // 砲塔
    ctx.fillStyle = '#00e5ff';
    for (const t of this.turrets) {
      ctx.fillRect(toX(t.x) - 2, toY(t.y) - 2, 4, 4);
    }

    // 稀有掉落物 (經驗水晶太多，標了會糊成一片)；空投與寶箱另外用圖示標
    ctx.fillStyle = '#ffb703';
    for (const d of this.dropItems) {
      if (d.type === 'exp') continue;
      if (d.type === 'supply') { mark(d.x, d.y, MECH_INFO.supply.icon, MECH_INFO.supply.name); continue; }
      if (d.type === 'chest') {
        if (d.icon === '👑') mark(d.x, d.y, '👑', '首領寶箱', true);
        else mark(d.x, d.y, '🧰', '幸運物資箱');
        continue;
      }
      ctx.fillRect(toX(d.x) - 1.5, toY(d.y) - 1.5, 3, 3);
    }

    // 可引爆物件
    ctx.fillStyle = '#ff7b00';
    let anyProp = false;
    for (const pr of this.explodableProps || []) {
      const prx = toX(pr.x);
      const pry = toY(pr.y);
      if (prx < ox || prx > ox + size || pry < oy || pry > oy + size) continue;
      ctx.fillRect(prx - 1.5, pry - 1.5, 3, 3);
      anyProp = true;
    }
    if (anyProp) legend.set('🛢️', '可引爆物');

    // 局內事件：撤離井、流浪商人（出界時貼邊指示方位）
    if (this.extractionWell && this.extractionWell.active) mark(this.extractionWell.x, this.extractionWell.y, '🚁', '撤離井', true);
    if (this.merchant) mark(this.merchant.x, this.merchant.y, '🏪', '流浪商人', true);

    // 基地核心：不論多大場面都要一眼找到自己家在畫面哪個方位
    if (this.core) {
      const crit = this.core.status === 'critical';
      const beat = 0.55 + 0.45 * Math.abs(Math.sin(this.gameTime * 5));
      const kx = toX(this.core.x);
      const ky = toY(this.core.y);
      ctx.fillStyle = crit ? `rgba(255,59,92,${(0.5 + beat * 0.5).toFixed(3)})` : '#ffd60a';
      ctx.beginPath();
      ctx.arc(kx, ky, crit ? 5 + beat * 2 : 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = crit ? 'rgba(255,59,92,0.9)' : 'rgba(255,214,10,0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(kx, ky, crit ? 9 + beat * 3 : 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 敵人（精英與寶藏哥布林另外標）
    ctx.fillStyle = 'rgba(255, 90, 90, 0.9)';
    for (const e of this.enemies) {
      if (e.isDead || e.isBoss || e.isElite || e._isGoblin) continue;
      ctx.fillRect(toX(e.x) - 1.5, toY(e.y) - 1.5, 3, 3);
    }
    ctx.fillStyle = '#c77dff';
    for (const e of this.enemies) {
      if (e.isDead || e.isBoss || !e.isElite) continue;
      const ex = toX(e.x);
      const ey = toY(e.y);
      if (ex < ox || ex > ox + size || ey < oy || ey > oy + size) continue;
      ctx.beginPath();
      ctx.arc(ex, ey, 2.8, 0, Math.PI * 2);
      ctx.fill();
      legend.set('🟣', '精英怪');
    }
    for (const e of this.enemies) {
      if (!e.isDead && e._isGoblin) mark(e.x, e.y, '💰', '寶藏哥布林', true);
    }

    // Boss：範圍外時貼在小地圖邊緣當方位指示
    for (const e of this.enemies) {
      if (e.isDead || !e.isBoss) continue;
      let bx = toX(e.x);
      let by = toY(e.y);
      const outside = bx < ox + 5 || bx > ox + size - 5 || by < oy + 5 || by > oy + size - 5;
      bx = Math.max(ox + 5, Math.min(ox + size - 5, bx));
      by = Math.max(oy + 5, Math.min(oy + size - 5, by));

      ctx.fillStyle = '#ff0055';
      ctx.beginPath();
      ctx.arc(bx, by, outside ? 3 : 4, 0, Math.PI * 2);
      ctx.fill();
      if (outside) {
        ctx.strokeStyle = 'rgba(255, 0, 85, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(bx, by, 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 玩家：守塔模式小地圖以核心為中心，玩家不一定在正中央；超出範圍時貼邊
    const px = Math.max(ox + 5, Math.min(ox + size - 5, toX(this.player.x)));
    const py = Math.max(oy + 5, Math.min(oy + size - 5, toY(this.player.y)));
    ctx.fillStyle = '#ffd60a';
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
    this._drawMinimapLegend(legend, ox, oy, size);
  }

  // 小地圖圖例：目前小地圖上出現的地形／事件逐項列在小地圖左側（由下往上）
  _drawMinimapLegend(legend, ox, oy, size) {
    // 窄螢幕（手機直向，與小地圖縮小同一個門檻）不畫：圖例最多六行、貼在小地圖左邊，
    // 在 390 寬的畫面上會蓋掉右下角一大塊戰場；小地圖上的色點本身仍然看得到。
    if (!legend.size || this.vw < 620) return;
    const ctx = this.ctx;
    const small = size < 120;
    const lh = small ? 13 : 15;
    const entries = [...legend].slice(0, Math.floor(size / lh));
    ctx.save();
    ctx.font = `${small ? 9 : 11}px sans-serif`;
    const w = Math.max(...entries.map(([icon, name]) => ctx.measureText(`${icon} ${name}`).width)) + 10;
    const h = entries.length * lh + 6;
    const lx = ox - w - 6;
    const ly = oy + size - h;
    ctx.fillStyle = 'rgba(6, 10, 18, 0.62)';
    ctx.beginPath();
    ctx.roundRect(lx, ly, w, h, 6);
    ctx.fill();
    ctx.fillStyle = '#e6f1ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    entries.forEach(([icon, name], i) => ctx.fillText(`${icon} ${name}`, lx + 5, ly + 3 + lh * (i + 0.5)));
    ctx.restore();
  }

  _hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
}


export { Game };

// 啟動遊戲 (容錯 readyState：若 DOMContentLoaded 已觸發則立即初始化)
function initGame() {
  if (!window.game) {
    window.game = new Game();
  }
  window.triggerBossCutscene = (name) => window.game?.triggerBossCutscene(name);
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initGame);
} else {
  initGame();
}
