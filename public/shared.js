// 前端與伺服器共用：地圖資料、怪物資料、物理運算
(function (root) {
  const MAP = {
    width: 2600,
    height: 900,
    spawn: { x: 200, y: 800 },
    // 平台：x, y(平台表面), w；index 0 為地面（不能往下跳穿）
    platforms: [
      { x: 0, y: 800, w: 2600, ground: true }, // 0 地面
      { x: 320, y: 700, w: 280 },  // 1
      { x: 700, y: 580, w: 360 },  // 2
      { x: 1180, y: 700, w: 300 }, // 3
      { x: 1000, y: 440, w: 320 }, // 4
      { x: 480, y: 400, w: 300 },  // 5
      { x: 1560, y: 540, w: 420 }, // 6
      { x: 2050, y: 700, w: 320 }, // 7
      { x: 2100, y: 420, w: 300 }, // 8
    ],
    // 繩子：x, y1(頂端=上方平台), y2(底端)
    ropes: [
      { x: 760, y1: 580, y2: 800 },
      { x: 1030, y1: 440, y2: 580 },
      { x: 740, y1: 400, y2: 580 },
      { x: 1760, y1: 540, y2: 800 },
      { x: 2250, y1: 420, y2: 700 },
    ],
    // 怪物生成點
    spawns: [
      { plat: 0, type: 'slime', range: [500, 1100] },
      { plat: 0, type: 'slime', range: [500, 1100] },
      { plat: 0, type: 'slime', range: [1300, 2000] },
      { plat: 1, type: 'slime' },
      { plat: 2, type: 'slime' },
      { plat: 2, type: 'mushroom' },
      { plat: 3, type: 'slime' },
      { plat: 4, type: 'mushroom' },
      { plat: 5, type: 'mushroom' },
      { plat: 6, type: 'mushroom' },
      { plat: 6, type: 'slime' },
      { plat: 7, type: 'mushroom' },
      { plat: 8, type: 'mushroom' },
      { plat: 0, type: 'mushroom', range: [2100, 2550] },
    ],
  };

  const MOB_TYPES = {
    slime:    { name: '果凍史萊姆', hp: 45, atk: 8,  exp: 10, speed: 40, w: 40, h: 30, meso: [3, 9] },
    mushroom: { name: '跳跳蘑菇',   hp: 110, atk: 15, exp: 26, speed: 55, w: 44, h: 46, meso: [8, 20] },
  };

  const PHYS = { GRAV: 0.55, MAXFALL: 12, SPEED: 3.4, JUMP: -11.2, CLIMB: 2.6, AIR: 0.25 };

  function expToNext(level) { return Math.floor(20 * Math.pow(level, 1.5)); }

  // 單一 tick（60Hz）的玩家物理
  function stepPlayer(p, inp, map) {
    const P = PHYS;
    // ===== 爬繩中 =====
    if (p.climbing) {
      const r = map.ropes[p.ropeIdx];
      p.vx = 0; p.vy = 0; p.x = r.x;
      if (inp.up) p.y -= P.CLIMB;
      if (inp.down) p.y += P.CLIMB;
      if (p.y <= r.y1) { // 爬到頂 -> 站上平台
        p.y = r.y1; p.climbing = false; p.onGround = true;
        p.platIdx = map.platforms.findIndex(pl => pl.y === r.y1 && r.x >= pl.x && r.x <= pl.x + pl.w);
        p.ropeLock = 12;
      } else if (p.y >= r.y2) { // 爬到底
        p.y = r.y2; p.climbing = false; p.onGround = true; p.ropeLock = 12;
      }
      if (inp.jump && (inp.left || inp.right)) { // 從繩子跳開
        p.climbing = false; p.vy = P.JUMP * 0.55;
        p.dir = inp.left ? -1 : 1; p.vx = p.dir * P.SPEED; p.ropeLock = 20;
      }
      return;
    }
    if (p.ropeLock > 0) p.ropeLock--;

    // ===== 抓繩判定 =====
    if (!p.ropeLock && (inp.up || inp.down)) {
      for (let i = 0; i < map.ropes.length; i++) {
        const r = map.ropes[i];
        if (Math.abs(p.x - r.x) > 14) continue;
        const grabUp = inp.up && p.y > r.y1 + 2 && p.y <= r.y2 + 1;
        const grabDown = inp.down && p.onGround && Math.abs(p.y - r.y1) < 2;
        if (grabUp || grabDown) {
          p.climbing = true; p.ropeIdx = i; p.x = r.x; p.vx = 0; p.vy = 0; p.onGround = false;
          if (grabDown) p.y = r.y1 + 6;
          if (grabUp && p.y >= r.y2) p.y = r.y2 - 2;
          return;
        }
      }
    }

    // ===== 左右移動 =====
    const move = (inp.left ? -1 : 0) + (inp.right ? 1 : 0);
    if (move) p.dir = move;
    if (p.onGround) p.vx = move * P.SPEED;
    else if (move) p.vx = Math.max(-P.SPEED, Math.min(P.SPEED, p.vx + move * P.AIR));

    // ===== 跳躍 / 下跳 =====
    if (inp.jump && p.onGround) {
      if (inp.down && p.platIdx > 0) { p.dropThrough = p.platIdx; p.onGround = false; p.y += 2; }
      else if (!inp.down) { p.vy = P.JUMP; p.onGround = false; }
    }

    // ===== 重力與單向平台碰撞 =====
    p.vy = Math.min(p.vy + P.GRAV, P.MAXFALL);
    const prevY = p.y;
    p.x += p.vx; p.y += p.vy;
    p.x = Math.max(15, Math.min(map.width - 15, p.x));
    p.onGround = false;
    if (p.vy >= 0) {
      for (let i = 0; i < map.platforms.length; i++) {
        if (i === p.dropThrough) continue;
        const pl = map.platforms[i];
        if (p.x >= pl.x && p.x <= pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
          p.y = pl.y; p.vy = 0; p.onGround = true; p.platIdx = i; p.dropThrough = -1;
          break;
        }
      }
    }
  }

  const api = { MAP, MOB_TYPES, PHYS, stepPlayer, expToNext };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
