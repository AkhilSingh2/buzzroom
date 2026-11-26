/* Buzzroom — three.js show set: host area, team area, chance bowl area */
import * as THREE from 'three';
import { GLTFLoader } from '/vendor/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from '/vendor/jsm/utils/SkeletonUtils.js';

// The rest of this file reads THREE off the global, so publish it once here.
window.THREE = THREE;

(function (global) {
  'use strict';

  const forcedFlat = /(?:\?|&)flat=1(?:&|$)/.test(String(location.search || ''));

  let ready = false;
  let renderer;
  let scene;
  let camera;
  let clock;
  let canvas;

  let hostZone;
  let teamZone;
  let chanceZone;
  let wheelDisc;
  let wheelGroup;
  let hostSign;
  let hostCharacter;
  let mainScreen;
  let rigLights = [];
  let zoneGlow = {};

  const avatars = new Map();
  let avatarSignature = '';
  let tierMeshes = [];
  let teamLayoutWidth = 12;
  let confetti = [];
  let lastState = null;

  let wheelSpinning = false;
  let wheelAngle = 0;
  let wheelTarget = 0;

  // Camera rig: current pose lerps toward the target pose for the active state.
  const camPos = { x: 0, y: 4.2, z: 12 };
  const camLook = { x: 0, y: 2.2, z: 0 };
  const camTargetPos = { x: 0, y: 4.2, z: 12 };
  const camTargetLook = { x: 0, y: 2.2, z: 0 };

  // Poses are tuned so the team row always sits in the bottom third of the frame,
  // clear of the DOM overlay (question, reveal, categories) above it.
  const POSES = {
    // Every team-facing pose keeps the full desk and its nameplate above the
    // bottom edge, with the crews low enough to clear the board overlay.
    LOBBY: { pos: [0, 4.6, 13.4], look: [0, 2.0, 0.8] },
    CATEGORY_SELECT: { pos: [0, 4.7, 13.2], look: [0, 1.8, 1.0] },
    QUESTION_ACTIVE: { pos: [0, 4.5, 12.6], look: [0, 1.7, 1.2] },
    REVEAL: { pos: [0, 4.3, 12.0], look: [0, 1.7, 1.3] },
    CHANCE_OPT_IN: { pos: [4.2, 4.4, 10.5], look: [5.6, 2.6, -1.2] },
    CHANCE_DRAW: { pos: [4.2, 4.4, 10.5], look: [5.6, 2.6, -1.2] },
    // Wide on the whole line-up so every team's badges are visible at once. Pulled
    // back far enough that the desks clear the bottom edge and the host's sign drops
    // out from under the summary panel in the top-left.
    CHANCE_SUMMARY: { pos: [0, 6.1, 15.4], look: [0, 2.0, 0.5] },
    LEADERBOARD: { pos: [0, 3.6, 9.0], look: [0, 2.2, 2.6] },
    GAME_OVER: { pos: [0, 4.2, 11.2], look: [0, 2.0, 1.2] }
  };

  const PALETTES = [
    [0x2ef2c4, 0xff8a00], [0x36d1dc, 0x1479ff], [0xff5f6d, 0xc81d77],
    [0x7ef29d, 0x16a66a], [0xb68cff, 0x6b35d4], [0xff9a62, 0xff3d3d],
    [0x65f4ff, 0x0088aa], [0xf784d7, 0xa4238d], [0xd5ff52, 0x66a80f],
    [0xffc46b, 0xc46a00], [0xf5f5f5, 0x7c8ba1]
  ];

  function canRun() {
    if (forcedFlat || !global.THREE) return false;
    try {
      const probe = document.createElement('canvas');
      return !!(probe.getContext('webgl2') || probe.getContext('webgl'));
    } catch (_) {
      return false;
    }
  }

  /* ---------- cast ----------
     Kenney "Mini Characters" (CC0): 12 skinned bodies, ~730 triangles each,
     sharing one palette texture and a named animation set we drive per game state. */

  // character-male-d is the host, so it is kept out of the crew pool. character-female-a
  // is excluded too: it holds a cane baked into the body mesh, which makes it ~40% wider
  // than the rest and breaks the even spacing behind a desk.
  const CHARACTER_FILES = [
    'character-male-a', 'character-male-b', 'character-female-b',
    'character-male-c', 'character-female-c', 'character-female-d',
    'character-male-e', 'character-female-e', 'character-male-f', 'character-female-f'
  ];
  const HOST_FILE = 'character-male-d';

  // Game state -> clip shipped inside the GLB. Deliberately sparse: the crew only
  // moves when the move means something, otherwise they just stand and idle.
  const CLIPS = {
    idle: 'idle',
    attentive: 'idle',
    answered: 'interact-right',
    volunteer: 'interact-left',
    correct: 'emote-yes',
    wrong: 'emote-no',
    chance: 'pick-up',
    powerup: 'jump'
  };
  // Poses that read better held on the last frame than looping forever.
  const CLAMPED = new Set(['answered', 'volunteer', 'powerup']);

  // Chance cards that hurt the team that drew them.
  const BAD_FOR_DRAWER = new Set(['DEDUCT_POINTS']);

  const characterCache = new Map();
  let castLoaded = false;
  let castPending = null;

  function loadCast() {
    if (castPending) return castPending;
    const loader = new GLTFLoader();
    castPending = Promise.all(
      CHARACTER_FILES.concat(HOST_FILE).map((name) => new Promise((resolve) => {
        loader.load(
          `/models/${name}.glb`,
          (gltf) => {
            gltf.scene.traverse((node) => {
              if (!node.isMesh) return;
              node.frustumCulled = false;
              // The palette texture is a hard-edged atlas — smoothing it bleeds
              // neighbouring swatches across every UV island.
              const map = node.material && node.material.map;
              if (map) {
                map.magFilter = THREE.NearestFilter;
                map.minFilter = THREE.NearestFilter;
                map.generateMipmaps = false;
                map.needsUpdate = true;
              }
            });
            characterCache.set(name, gltf);
            resolve(name);
          },
          undefined,
          () => resolve(null)
        );
      }))
    ).then((loaded) => {
      castLoaded = loaded.some(Boolean);
      return castLoaded;
    });
    return castPending;
  }

  /* ---------- labels ---------- */

  function makeLabel(text, sub) {
    const THREE = global.THREE;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 160;
    const g = c.getContext('2d');
    drawLabel(g, c, text, sub);
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })
    );
    sprite.scale.set(1.9, 0.6, 1);
    sprite.userData = { canvas: c, ctx: g, tex, text, sub };
    return sprite;
  }

  function drawLabel(g, c, text, sub) {
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(8,8,8,0.82)';
    g.strokeStyle = '#2ef2c4';
    g.lineWidth = 5;
    const r = 26;
    g.beginPath();
    g.moveTo(r, 6);
    g.lineTo(c.width - r, 6);
    g.quadraticCurveTo(c.width - 6, 6, c.width - 6, r + 6);
    g.lineTo(c.width - 6, c.height - r);
    g.quadraticCurveTo(c.width - 6, c.height - 6, c.width - r, c.height - 6);
    g.lineTo(r, c.height - 6);
    g.quadraticCurveTo(6, c.height - 6, 6, c.height - r);
    g.lineTo(6, r + 6);
    g.quadraticCurveTo(6, 6, r, 6);
    g.closePath();
    g.fill();
    g.stroke();
    g.textAlign = 'center';
    g.fillStyle = '#ffffff';
    g.font = '900 58px Nunito, Arial, sans-serif';
    g.fillText(String(text).toUpperCase().slice(0, 16), c.width / 2, 74);
    g.fillStyle = '#2ef2c4';
    g.font = '900 44px "Share Tech Mono", monospace';
    g.fillText(String(sub || ''), c.width / 2, 132);
  }

  function updateLabel(sprite, text, sub) {
    const d = sprite.userData;
    if (d.text === text && d.sub === sub) return;
    d.text = text;
    d.sub = sub;
    drawLabel(d.ctx, d.canvas, text, sub);
    d.tex.needsUpdate = true;
  }

  /* ---------- avatars (team area) ---------- */

  // No env map is loaded, so metalness must stay near zero or surfaces render black.
  function glossyMaterial(color, emissive, intensity) {
    const THREE = global.THREE;
    return new THREE.MeshPhysicalMaterial({
      color,
      emissive: emissive == null ? color : emissive,
      emissiveIntensity: intensity == null ? 0.22 : intensity,
      roughness: 0.34,
      metalness: 0,
      clearcoat: 0.6,
      clearcoatRoughness: 0.3
    });
  }

  // One contestant: a cloned skinned character plus its own mixer, so every crew
  // member can be in a different pose at the same time.
  function makeCrewMember(fileName, seed) {
    const THREE = global.THREE;
    const source = characterCache.get(fileName);
    const member = new THREE.Group();
    if (!source) return member;

    const body = cloneSkinned(source.scene);
    body.traverse((node) => { if (node.isMesh) node.frustumCulled = false; });
    member.add(body);

    const mixer = new THREE.AnimationMixer(body);
    const actions = {};
    for (const [mode, clipName] of Object.entries(CLIPS)) {
      const clip = THREE.AnimationClip.findByName(source.animations, clipName);
      if (!clip) continue;
      const action = mixer.clipAction(clip);
      if (CLAMPED.has(mode)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      actions[mode] = action;
    }
    const idle = actions.idle;
    if (idle) {
      // Offsetting the idle loop stops a crew of three breathing in lockstep.
      idle.time = (seed % 100) / 100 * (idle.getClip().duration || 1);
      idle.play();
    }

    member.userData = {
      mixer,
      actions,
      current: 'idle',
      currentAction: idle || null,
      glance: null,
      phase: (seed % 628) / 100
    };
    return member;
  }

  // Crossfades rather than snapping, so a team reacting mid-question reads as motion.
  function setCrewMode(member, mode) {
    const data = member.userData;
    if (!data || !data.actions) return;
    // Compare against the requested mode, never against isRunning(): a clamped
    // one-shot reports "not running" once it settles, which would otherwise make
    // this restart the clip on every single frame and read as a violent shake.
    if (data.current === mode) return;
    const next = data.actions[mode] || data.actions.idle;
    if (!next) return;
    data.current = mode;
    const previous = data.currentAction;
    if (previous === next) return;
    data.currentAction = next;
    next.reset();
    next.setEffectiveWeight(1);
    next.play();
    if (previous) previous.crossFadeTo(next, 0.3, false);
  }

  // Standing around, a crew turns to each other now and then and then faces front
  // again. It is the only ambient motion they have, and it is what stops a held
  // idle pose from looking like a freeze-frame.
  function ambientGlance(member, seatIndex, nowMs) {
    const data = member.userData;
    const home = data.home;
    if (!home) return;
    if (!data.glance) {
      data.glance = { target: 0, current: 0, until: nowMs + 800 + Math.random() * 4000 };
    }
    const glance = data.glance;
    if (nowMs >= glance.until) {
      if (glance.target === 0) {
        // Outer seats turn inward toward their team-mates; the middle seat picks a side.
        const inward = seatIndex === 1 ? 1 : seatIndex === 2 ? -1 : (Math.random() < 0.5 ? 1 : -1);
        glance.target = inward * (0.45 + Math.random() * 0.35);
        glance.until = nowMs + 1400 + Math.random() * 2000;
      } else {
        glance.target = 0;
        glance.until = nowMs + 2600 + Math.random() * 5000;
      }
    }
    glance.current += (glance.target - glance.current) * 0.05;
    member.rotation.y = home.ry + glance.current;
  }

  // Team name + score, painted straight onto the desk front the way a real game
  // show does it. Long names shrink and wrap instead of being cut off.
  function makeNameplate(team, light) {
    const THREE = global.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 320;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 8;
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0.55,
      roughness: 0.5,
      metalness: 0
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.44, 0.45), material);
    mesh.userData = { canvas, ctx, texture, light, text: null, sub: null };
    drawNameplate(mesh, team.name, `${team.score}`);
    return mesh;
  }

  function drawNameplate(mesh, name, score) {
    const data = mesh.userData;
    if (data.text === name && data.sub === score) return;
    data.text = name;
    data.sub = score;

    const { ctx, canvas } = data;
    const hex = `#${(data.light >>> 0).toString(16).padStart(6, '0')}`;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, hex);
    grad.addColorStop(1, '#0b0b12');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, canvas.width, canvas.height * 0.62);

    // Score panel on the right, name fills whatever is left.
    const scoreW = 250;
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(canvas.width - scoreW, 0, scoreW, canvas.height);
    ctx.fillStyle = '#2ef2c4';
    ctx.font = '900 132px "Share Tech Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(score), canvas.width - scoreW / 2, canvas.height / 2 + 4);

    const nameW = canvas.width - scoreW - 48;
    const lines = fitText(ctx, String(name).toUpperCase(), nameW, 108, 46, 2);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    const lineH = lines.size * 1.06;
    const top = canvas.height / 2 - ((lines.rows.length - 1) * lineH) / 2;
    lines.rows.forEach((row, i) => {
      ctx.fillText(row, 24 + nameW / 2, top + i * lineH);
    });

    ctx.strokeStyle = hex;
    ctx.lineWidth = 12;
    ctx.strokeRect(6, 6, canvas.width - 12, canvas.height - 12);
    data.texture.needsUpdate = true;
  }

  // Shrinks the font until the text fits, then wraps on whole words. Returns the
  // chosen size so the caller can space the lines correctly.
  function fitText(ctx, text, maxWidth, maxSize, minSize, maxRows) {
    for (let size = maxSize; size >= minSize; size -= 4) {
      ctx.font = `900 ${size}px Nunito, Arial, sans-serif`;
      if (ctx.measureText(text).width <= maxWidth) return { rows: [text], size };
      if (maxRows < 2) continue;

      const words = text.split(/\s+/);
      const rows = [];
      let row = '';
      let fits = true;
      for (const word of words) {
        const candidate = row ? `${row} ${word}` : word;
        if (ctx.measureText(candidate).width <= maxWidth) {
          row = candidate;
        } else if (!row) {
          fits = false;
          break;
        } else {
          rows.push(row);
          row = word;
        }
      }
      if (row) rows.push(row);
      if (fits && rows.length <= maxRows && rows.every((r) => ctx.measureText(r).width <= maxWidth)) {
        return { rows, size };
      }
    }
    // Nothing fit even at the floor size — hard-truncate as a last resort.
    ctx.font = `900 ${minSize}px Nunito, Arial, sans-serif`;
    let clipped = text;
    while (clipped.length > 2 && ctx.measureText(`${clipped}...`).width > maxWidth) {
      clipped = clipped.slice(0, -1);
    }
    return { rows: [`${clipped}...`], size: minSize };
  }

  /* ---------- badges ----------
     A Chance Bowl win or an unspent power-up hangs over the team that owns it. */

  function makeBadge(label, color, kind) {
    const THREE = global.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 176;
    const ctx = canvas.getContext('2d');
    const fill = color || '#2ef2c4';

    ctx.fillStyle = 'rgba(6,6,10,0.92)';
    roundRect(ctx, 6, 6, canvas.width - 12, canvas.height - 12, 34);
    ctx.fill();
    ctx.strokeStyle = fill;
    ctx.lineWidth = 9;
    ctx.stroke();

    // A slim colour flag on the left reads at a distance even when the text doesn't.
    ctx.fillStyle = fill;
    roundRect(ctx, 20, 20, 54, canvas.height - 40, 18);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fitted = fitText(ctx, String(label).toUpperCase(), canvas.width - 130, 62, 30, 2);
    const lineH = fitted.size * 1.1;
    const top = canvas.height / 2 - ((fitted.rows.length - 1) * lineH) / 2;
    fitted.rows.forEach((row, i) => ctx.fillText(row, 96, top + i * lineH));

    if (kind === 'powerup') {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(canvas.width - 44, 44, 16, 0, Math.PI * 2);
      ctx.fill();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 8;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false })
    );
    sprite.renderOrder = 6;
    return sprite;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Rebuilds a team's badge rack only when its contents actually changed, so the
  // drop-in animation plays once per new badge instead of on every state update.
  function syncBadges(group, team) {
    const data = group.userData;
    const chance = (team.chanceBadges || []).map((badge) => ({
      key: `c:${badge.cardId}:${badge.drawIndex}`,
      label: badge.label,
      color: badge.color,
      kind: 'chance'
    }));
    const powerups = (team.inventory || []).map((item) => ({
      key: `p:${item.id}`,
      label: item.label,
      color: item.type === 'DOUBLE_NEXT' ? '#2ef2c4'
        : item.type === 'SHIELD' ? '#00bcd4'
        : item.type === 'STEAL_TOKEN' ? '#ff6b35'
        : '#3498db',
      kind: 'powerup'
    }));
    const wanted = chance.concat(powerups).slice(0, 4);
    const key = wanted.map((entry) => entry.key).join('|');
    if (key === data.badgeKey) return;
    data.badgeKey = key;

    const existing = new Map(data.badges.map((sprite) => [sprite.userData.key, sprite]));
    for (const sprite of data.badges) {
      if (!wanted.some((entry) => entry.key === sprite.userData.key)) {
        data.badgeRack.remove(sprite);
        if (sprite.material.map) sprite.material.map.dispose();
        sprite.material.dispose();
      }
    }

    data.badges = wanted.map((entry, index) => {
      const sprite = existing.get(entry.key) || makeBadge(entry.label, entry.color, entry.kind);
      if (!sprite.parent) {
        sprite.userData.bornAt = Date.now();
        data.badgeRack.add(sprite);
      }
      sprite.userData.key = entry.key;
      sprite.userData.w = 1.15;
      sprite.userData.h = 0.4;
      sprite.userData.restY = index * 0.46;
      sprite.position.set(0, sprite.userData.restY, 0);
      sprite.scale.set(sprite.userData.w, sprite.userData.h, 1);
      return sprite;
    });
  }

  function makeAvatar(team, index) {
    const THREE = global.THREE;
    const group = new THREE.Group();
    const presetRaw = Number(team.avatarPreset);
    const preset = Number.isInteger(presetRaw)
      ? Math.max(0, Math.min(10, presetRaw))
      : index % PALETTES.length;
    const [light, dark] = PALETTES[preset];

    // Contact shadow keeps the stand planted on the floor.
    const contact = new THREE.Mesh(
      new THREE.CircleGeometry(1.05, 28),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42 })
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.y = 0.012;
    contact.scale.set(1, 0.55, 1);
    group.add(contact);

    // The camera looks down on the stage, so the front edge of the desk projects
    // upward over anyone standing at floor level and clips their chin. A riser puts
    // the crew above that line — and it is how a real game show stages a team anyway.
    const RISER_H = 0.34;
    const riser = new THREE.Mesh(
      new THREE.BoxGeometry(2.06, RISER_H, 1.2),
      glossyMaterial(0x181b28, dark, 0.16)
    );
    riser.position.set(0, RISER_H / 2, -0.34);
    group.add(riser);

    // Three distinct bodies per team, picked deterministically off the preset so
    // a team always fields the same crew and no two neighbours match.
    const crew = [];
    const offsets = [
      { x: 0, z: -0.08, ry: 0, s: 2.05 },
      { x: -0.55, z: -0.5, ry: 0.26, s: 1.9 },
      { x: 0.55, z: -0.5, ry: -0.26, s: 1.9 }
    ];
    offsets.forEach((offset, memberIndex) => {
      // Strides of 4 and 3 are both coprime with the pool size, so the three seats of a
      // team never land on the same model and neighbouring teams stay visually distinct.
      const file = CHARACTER_FILES[(preset * 4 + memberIndex * 3) % CHARACTER_FILES.length];
      const member = makeCrewMember(file, preset * 31 + memberIndex * 17 + index);
      member.position.set(offset.x, RISER_H, offset.z);
      member.rotation.y = offset.ry;
      member.scale.setScalar(offset.s);
      member.userData.home = { x: offset.x, y: RISER_H, z: offset.z, ry: offset.ry, s: offset.s };
      group.add(member);
      crew.push(member);
    });

    const desk = new THREE.Group();
    desk.position.set(0, 0, 0.78);
    const deskBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.62, 0.66, 0.52),
      glossyMaterial(0x1d2030, dark, 0.22)
    );
    deskBody.position.y = 0.33;
    desk.add(deskBody);

    const nameplate = makeNameplate(team, light);
    nameplate.position.set(0, 0.38, 0.268);
    desk.add(nameplate);

    const deskTop = new THREE.Mesh(
      new THREE.BoxGeometry(1.72, 0.09, 0.62),
      glossyMaterial(0x2c3147, light, 0.3)
    );
    deskTop.position.y = 0.7;
    desk.add(deskTop);

    // The buzzer the crew slams when they lock an answer.
    const buzzerMat = glossyMaterial(0xff3247, 0xd00018, 0.55);
    const buzzerBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.23, 0.08, 22),
      glossyMaterial(0x3a4055, 0x111319, 0.2)
    );
    buzzerBase.position.set(0, 0.78, 0.06);
    const buzzer = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 22, 14, 0, Math.PI * 2, 0, Math.PI / 2),
      buzzerMat
    );
    buzzer.position.set(0, 0.81, 0.06);
    desk.add(buzzerBase, buzzer);
    group.add(desk);

    const powerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.9, 0.05, 10, 40),
      new THREE.MeshBasicMaterial({ color: 0x65f4ff, transparent: true, opacity: 0 })
    );
    powerRing.rotation.x = Math.PI / 2;
    powerRing.position.y = 0.9;
    group.add(powerRing);

    // Badges earned in the Chance Bowl and unspent power-ups float over the desk.
    const badgeRack = new THREE.Group();
    badgeRack.position.set(0, 2.16, 0.2);
    group.add(badgeRack);

    group.userData = {
      teamId: team.id,
      crew,
      desk,
      buzzer,
      buzzerMat,
      powerRing,
      contact,
      nameplate,
      badgeRack,
      badges: [],
      badgeKey: '',
      light,
      mode: 'idle',
      phase: Math.random() * Math.PI * 2,
      powerUntil: 0
    };
    teamZone.add(group);
    return group;
  }

  // Teams stand in a camera-facing arc; large line-ups split into tiered rows
  // so any number of teams stays visible without overlapping.
  function layoutFor(count) {
    const rows = count <= 7 ? 1 : count <= 14 ? 2 : 3;
    const perRow = Math.ceil(count / rows);
    const scale = Math.max(0.42, Math.min(1, 7.4 / perRow));
    const radius = 8.5 + perRow * 0.45;
    // Wide enough that the back two crew of one pod never overlap its neighbour.
    const chord = 2.38 * scale;
    return {
      rows,
      perRow,
      scale,
      radius,
      chord,
      centerZ: 4.5 - radius,
      width: perRow * chord
    };
  }

  function placePod(group, layout, index, count) {
    const row = Math.floor(index / layout.perRow);
    const inRow = index % layout.perRow;
    const rowCount = Math.min(layout.perRow, count - row * layout.perRow);
    // One fixed arc centre: each row back sits on a smaller radius, so rows
    // step away from the camera instead of stacking at the same depth.
    const radius = Math.max(4.5, layout.radius - row * 2.4);
    const step = 2 * Math.asin(Math.min(0.85, layout.chord / (2 * radius)));
    const angle = (inRow - (rowCount - 1) / 2) * step + (row % 2 ? step / 2 : 0);

    group.scale.setScalar(layout.scale);
    group.position.set(
      Math.sin(angle) * radius,
      row * 0.95,
      layout.centerZ + Math.cos(angle) * radius
    );
    group.rotation.y = -angle * 0.55;
    group.userData.baseY = group.position.y;
  }

  function rebuildAvatars(teams) {
    for (const group of avatars.values()) teamZone.remove(group);
    avatars.clear();
    const layout = layoutFor(Math.max(teams.length, 1));
    teamLayoutWidth = layout.width;
    teams.forEach((team, index) => {
      const pod = makeAvatar(team, index);
      placePod(pod, layout, index, teams.length);
      avatars.set(team.id, pod);
    });
    rebuildTiers(layout, teams.length);
  }

  // One riser platform per tier so raised rows are standing on something solid.
  function rebuildTiers(layout, count) {
    const THREE = global.THREE;
    tierMeshes.forEach((mesh) => teamZone.remove(mesh));
    tierMeshes = [];
    const rows = Math.ceil(count / layout.perRow);
    for (let row = 1; row < rows; row++) {
      const radius = Math.max(4.5, layout.radius - row * 2.4) + 1.2;
      const tier = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, row * 0.95, 64, 1, true, -1.1, 2.2),
        new THREE.MeshStandardMaterial({
          color: 0x15161f,
          emissive: 0x2ef2c4,
          emissiveIntensity: 0.04,
          roughness: 0.7,
          metalness: 0,
          side: THREE.DoubleSide
        })
      );
      tier.position.set(0, (row * 0.95) / 2, layout.centerZ);
      teamZone.add(tier);
      tierMeshes.push(tier);
    }
  }

  /* ---------- set pieces ---------- */

  // Called once the cast has loaded; the podium exists from the first frame.
  function attachHost() {
    if (!hostZone || !castLoaded || hostCharacter) return;
    hostCharacter = makeHostCharacter();
    // Beside the lectern rather than behind it, so the whole presenter is visible.
    hostCharacter.position.set(-1.15, 0.34, 0.35);
    hostCharacter.rotation.y = 0.3;
    hostZone.add(hostCharacter);
  }

  function makeHostCharacter() {
    const THREE = global.THREE;
    const host = new THREE.Group();

    // A distinct body from the contestant pool, scaled up and given a mic so the
    // host reads as the presenter rather than a fourth player.
    const member = makeCrewMember(HOST_FILE, 7);
    member.scale.setScalar(3.0);
    host.add(member);

    const chrome = new THREE.MeshStandardMaterial({ color: 0x2a2a30, metalness: 0.55, roughness: 0.35 });
    const micArm = new THREE.Group();
    micArm.position.set(0.42, 1.12, 0.1);
    const micStick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.36, 12), chrome);
    micStick.position.y = 0.18;
    const micHead = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0x15151a, roughness: 0.75 })
    );
    micHead.position.y = 0.4;
    micArm.add(micStick, micHead);
    micArm.rotation.z = -0.5;
    host.add(micArm);

    host.userData = {
      member,
      micArm,
      phase: Math.random() * Math.PI * 2
    };
    return host;
  }

  function buildMainScreen() {
    const THREE = global.THREE;
    mainScreen = new THREE.Group();
    // Sits well behind the contestant arc so even a three-row line-up stays in front of it.
    mainScreen.position.set(0.6, 5.6, -8.5);
    mainScreen.rotation.x = -0.035;

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(14.2, 6.7, 0.32),
      glossyMaterial(0x12131c, 0x2ef2c4, 0.12)
    );
    mainScreen.add(frame);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(13.5, 6),
      new THREE.MeshPhysicalMaterial({
        color: 0x101a3d,
        emissive: 0x142c72,
        emissiveIntensity: 0.32,
        roughness: 0.38,
        clearcoat: 0.65
      })
    );
    face.position.z = 0.18;
    mainScreen.add(face);

    // Studio bulbs make the screen read as a physical game-show prop.
    for (let i = 0; i < 14; i++) {
      const x = -6.5 + (i / 13) * 13;
      [-3.15, 3.15].forEach((y) => {
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(0.07, 10, 8),
          new THREE.MeshBasicMaterial({ color: i % 2 ? 0x2ef2c4 : 0xffffff })
        );
        bulb.position.set(x, y, 0.25);
        mainScreen.add(bulb);
      });
    }
    scene.add(mainScreen);
  }

  function buildHostZone() {
    const THREE = global.THREE;
    hostZone = new THREE.Group();
    hostZone.position.set(-7.6, 0, -1.6);
    hostZone.rotation.y = 0.34;

    const deck = new THREE.Mesh(
      new THREE.CylinderGeometry(2.1, 2.3, 0.35, 32),
      new THREE.MeshStandardMaterial({ color: 0x141414, metalness: 0.6, roughness: 0.3 })
    );
    deck.position.y = 0.17;
    hostZone.add(deck);

    const lectern = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 1.25, 0.75),
      new THREE.MeshStandardMaterial({
        color: 0x101010,
        emissive: 0x2ef2c4,
        emissiveIntensity: 0.18,
        metalness: 0.4,
        roughness: 0.4
      })
    );
    lectern.position.set(0, 0.95, 0.2);
    hostZone.add(lectern);

    const top = new THREE.Mesh(
      new THREE.BoxGeometry(1.7, 0.1, 0.95),
      new THREE.MeshStandardMaterial({ color: 0x2ef2c4, emissive: 0x2ef2c4, emissiveIntensity: 0.5 })
    );
    top.position.set(0, 1.6, 0.2);
    top.rotation.x = -0.18;
    hostZone.add(top);

    const mic = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.06, 0.3, 4, 8),
      new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.7, roughness: 0.3 })
    );
    mic.position.set(0.45, 1.95, 0.25);
    mic.rotation.z = -0.4;
    hostZone.add(mic);

    attachHost();

    // Kept low over the lectern so it never rides up into the top-left DOM panels.
    hostSign = makeLabel('HOST', 'BUZZ');
    hostSign.scale.set(2.05, 0.66, 1);
    hostSign.position.set(0, 3.05, 0.1);
    hostZone.add(hostSign);

    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(2.3, 32),
      new THREE.MeshBasicMaterial({ color: 0x2ef2c4, transparent: true, opacity: 0.12 })
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.02;
    hostZone.add(glow);
    zoneGlow.host = glow;

    scene.add(hostZone);
  }

  function buildTeamZone() {
    const THREE = global.THREE;
    teamZone = new THREE.Group();

    // Wide curved contestant floor, matching the arc the desks stand on.
    const floorRing = new THREE.Mesh(
      new THREE.RingGeometry(6.2, 17, 72, 1, Math.PI * 0.62, Math.PI * 1.76),
      new THREE.MeshStandardMaterial({
        color: 0x20222f,
        emissive: 0x2ef2c4,
        emissiveIntensity: 0.05,
        roughness: 0.6,
        metalness: 0,
        side: THREE.DoubleSide
      })
    );
    floorRing.rotation.x = -Math.PI / 2;
    floorRing.position.set(0, 0.008, -4);
    teamZone.add(floorRing);

    scene.add(teamZone);
  }

  function buildChanceZone() {
    const THREE = global.THREE;
    chanceZone = new THREE.Group();
    // Pushed out of the wider question/category framing; the camera swings to it.
    chanceZone.position.set(11.4, 0, -2.4);
    chanceZone.rotation.y = -0.5;

    const platform = new THREE.Mesh(
      new THREE.CylinderGeometry(2.6, 2.8, 0.4, 36),
      new THREE.MeshStandardMaterial({ color: 0x121212, metalness: 0.6, roughness: 0.3 })
    );
    platform.position.y = 0.2;
    chanceZone.add(platform);

    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(2.8, 36),
      new THREE.MeshBasicMaterial({ color: 0xff6b35, transparent: true, opacity: 0.1 })
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = 0.02;
    chanceZone.add(glow);
    zoneGlow.chance = glow;

    // The wheel is 1.75 in radius centred at 2.9, so its rim and pointer reach ~5.0.
    // The sign has to clear that or it lands on top of the top wedges.
    const sign = makeLabel('CHANCE', 'BOWL');
    sign.scale.set(2.2, 0.72, 1);
    sign.position.set(0, 5.75, 0);
    chanceZone.add(sign);

    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.18, 2, 16),
      new THREE.MeshStandardMaterial({ color: 0x1c1c1c, metalness: 0.7, roughness: 0.3 })
    );
    post.position.y = 1.2;
    chanceZone.add(post);

    wheelGroup = new THREE.Group();
    wheelGroup.position.set(0, 2.9, 0);
    wheelGroup.visible = false;
    chanceZone.add(wheelGroup);

    buildWheel([]);
    scene.add(chanceZone);
  }

  // Vertical game-show wheel, spins on Z, pointer at the top.
  function buildWheel(cards) {
    const THREE = global.THREE;
    if (wheelDisc) {
      wheelGroup.remove(wheelDisc);
      wheelDisc = null;
    }
    const list = cards && cards.length ? cards : [{ color: '#555555' }, { color: '#333333' }];
    const n = list.length;
    const radius = 2.15;
    const depth = 0.22;
    const disc = new THREE.Group();

    for (let i = 0; i < n; i++) {
      const start = (i / n) * Math.PI * 2;
      const sweep = (Math.PI * 2) / n;
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      for (let s = 0; s <= 14; s++) {
        const a = start + (s / 14) * sweep;
        shape.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      }
      shape.lineTo(0, 0);
      const color = new THREE.Color(list[i].color || '#888888');
      color.offsetHSL(0, -0.12, -0.12);
      const mesh = new THREE.Mesh(
        new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }),
        new THREE.MeshStandardMaterial({
          color,
          emissive: color,
          emissiveIntensity: 0.22,
          roughness: 0.5,
          metalness: 0.15
        })
      );
      disc.add(mesh);
    }

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(radius, 0.09, 10, 48),
      new THREE.MeshStandardMaterial({ color: 0x2ef2c4, emissive: 0x2ef2c4, emissiveIntensity: 0.45, metalness: 0.5, roughness: 0.3 })
    );
    rim.position.z = depth / 2;
    disc.add(rim);

    // The prize names are painted onto one canvas laid over the slice faces, so
    // the labels rotate with the wheel and stay readable at any spin position.
    const face = new THREE.Mesh(
      new THREE.CircleGeometry(radius * 0.995, 96),
      new THREE.MeshBasicMaterial({
        map: makeWheelFaceTexture(list, radius),
        transparent: true,
        depthWrite: false
      })
    );
    face.position.z = depth + 0.002;
    disc.add(face);

    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.26, 0.26, depth + 0.12, 20),
      new THREE.MeshStandardMaterial({ color: 0x2ef2c4, metalness: 0.6, roughness: 0.25 })
    );
    hub.rotation.x = Math.PI / 2;
    hub.position.z = depth / 2;
    disc.add(hub);

    wheelDisc = disc;
    wheelGroup.add(disc);

    if (!wheelGroup.userData.pointer) {
      const pointer = new THREE.Mesh(
        new THREE.ConeGeometry(0.17, 0.5, 12),
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x2ef2c4, emissiveIntensity: 0.6 })
      );
      pointer.position.set(0, radius + 0.28, depth);
      pointer.rotation.x = Math.PI;
      wheelGroup.add(pointer);
      wheelGroup.userData.pointer = pointer;
    }
  }

  // Draws every slice label radially, running outward from the hub, matching the
  // geometry's slice order so text lines up with the colour underneath it.
  function makeWheelFaceTexture(cards, radius) {
    const THREE = global.THREE;
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const center = size / 2;
    const sweep = (Math.PI * 2) / cards.length;

    ctx.clearRect(0, 0, size, size);

    // A wedge is a triangle, so the space for text is only as tall as the arc at
    // its innermost point. Text is laid out from the rim inward and every wedge is
    // clipped to its own slice, so a long label can never bleed into its neighbour.
    const rimX = center * 0.95;
    const hubX = center * 0.3;
    const usable = rimX - hubX;

    cards.forEach((card, i) => {
      const mid = (i + 0.5) * sweep;
      ctx.save();
      ctx.translate(center, center);
      // Canvas Y grows downward while the wheel geometry's Y grows upward.
      ctx.rotate(-mid);

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, center, -sweep / 2, sweep / 2);
      ctx.closePath();
      ctx.clip();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      const label = String(card.label).toUpperCase();
      // A wedge is a triangle, so the usable height depends on how far in the text
      // reaches. Short labels stay near the rim where the wedge is wide and can be
      // set large; long ones run inward and have to give height back. Search from
      // the largest size down and take the first that genuinely fits its own wedge.
      let fitted = null;
      for (let size = 56; size >= 14 && !fitted; size -= 2) {
        for (const maxRows of [1, 2]) {
          const attempt = fitText(ctx, label, usable, size, size, maxRows);
          // fitText truncates with an ellipsis when it gives up; that is not a fit.
          if (attempt.rows.length > maxRows || attempt.rows.join(' ') !== label) continue;
          ctx.font = `900 ${size}px Nunito, Arial, sans-serif`;
          const widest = Math.max(...attempt.rows.map((row) => ctx.measureText(row).width));
          const innerX = rimX - widest;
          if (innerX < hubX) continue;
          const blockH = attempt.rows.length * size * 1.06;
          if (blockH > innerX * sweep * 0.86) continue;
          fitted = attempt;
          break;
        }
      }
      if (!fitted) fitted = fitText(ctx, label, usable, 14, 12, 2);

      const lineH = fitted.size * 1.06;
      const top = -((fitted.rows.length - 1) * lineH) / 2;

      ctx.lineWidth = Math.max(4, fitted.size * 0.18);
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.lineJoin = 'round';
      ctx.fillStyle = '#ffffff';
      fitted.rows.forEach((row, rowIndex) => {
        const y = top + rowIndex * lineH;
        ctx.strokeText(row, rimX, y);
        ctx.fillText(row, rimX, y);
      });
      ctx.restore();
    });

    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = 8;
    if ('colorSpace' in texture) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  /* ---------- init ---------- */

  function init() {
    if (ready) return true;
    if (!canRun()) return false;
    const THREE = global.THREE;
    canvas = document.getElementById('stage3d-canvas');
    if (!canvas) return false;

    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 1.75));
    renderer.setSize(global.innerWidth, global.innerHeight, false);
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.45;

    scene = new THREE.Scene();
    global.__buzzScene = scene;
    scene.fog = new THREE.Fog(0x070710, 26, 64);
    camera = new THREE.PerspectiveCamera(46, global.innerWidth / global.innerHeight, 0.1, 80);
    clock = new THREE.Clock();

    // Broad ambient + front fill keeps contestants readable; the coloured rig is decoration.
    scene.add(new THREE.HemisphereLight(0xfff4d8, 0x1a1a26, 2.1));
    const fill = new THREE.DirectionalLight(0xffffff, 2.4);
    fill.position.set(0, 7, 14);
    scene.add(fill);
    const sideFill = new THREE.DirectionalLight(0xcfe0ff, 1.1);
    sideFill.position.set(-8, 6, 6);
    scene.add(sideFill);
    const key = new THREE.SpotLight(0x2ef2c4, 420, 46, 0.9, 0.5, 1.1);
    key.position.set(0, 13, 9);
    scene.add(key);
    const blue = new THREE.PointLight(0x4b8dff, 220, 40, 1.4);
    blue.position.set(-10, 6, 4);
    scene.add(blue);
    const pink = new THREE.PointLight(0xff5f8d, 200, 40, 1.4);
    pink.position.set(10, 6, 4);
    scene.add(pink);
    rigLights = [key, blue, pink];

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(30, 64),
      new THREE.MeshStandardMaterial({ color: 0x191a24, metalness: 0.1, roughness: 0.62 })
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);

    const grid = new THREE.GridHelper(36, 36, 0x2ef2c4, 0x3a3a48);
    grid.position.y = 0.015;
    grid.material.transparent = true;
    grid.material.opacity = 0.18;
    scene.add(grid);

    const backdrop = new THREE.Mesh(
      new THREE.CylinderGeometry(24, 24, 16, 56, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0x1b1c2c,
        emissive: 0x3a2b05,
        emissiveIntensity: 0.42,
        side: THREE.BackSide,
        roughness: 0.95,
        metalness: 0
      })
    );
    backdrop.position.y = 6;
    scene.add(backdrop);

    // Light towers flanking the set
    [-13.5, 13.5].forEach((x) => {
      const tower = new THREE.Mesh(
        new THREE.BoxGeometry(0.4, 9, 0.4),
        new THREE.MeshStandardMaterial({ color: 0x2a2b38, metalness: 0.15, roughness: 0.5 })
      );
      tower.position.set(x, 4.5, -1);
      scene.add(tower);
      for (let i = 0; i < 6; i++) {
        const lamp = new THREE.Mesh(
          new THREE.SphereGeometry(0.17, 12, 10),
          new THREE.MeshBasicMaterial({ color: i % 2 ? 0x2ef2c4 : 0xff6b35 })
        );
        lamp.position.set(x, 1.4 + i * 1.35, -0.72);
        scene.add(lamp);
      }
    });

    buildMainScreen();
    buildTeamZone();
    buildHostZone();
    buildChanceZone();

    canvas.classList.add('is-live');
    document.body.classList.add('stage3d-live');
    global.addEventListener('resize', onResize);
    onResize();
    ready = true;
    animate();
    return true;
  }

  function onResize() {
    if (!renderer || !camera) return;
    const w = global.innerWidth;
    const h = global.innerHeight;
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 1.75));
    renderer.setSize(w, h, false);
  }

  /* ---------- animation ---------- */

  function animateAvatars(t) {
    for (const group of avatars.values()) {
      const d = group.userData;
      const powerActive = d.powerUntil > Date.now();
      const mode = powerActive ? 'powerup' : d.mode;
      const baseY = d.baseY || 0;
      group.position.y = baseY;
      d.powerRing.material.opacity = 0;
      d.powerRing.scale.setScalar(1);
      d.buzzer.scale.set(1, 1, 1);
      d.buzzerMat.emissiveIntensity = 0.55;

      const nowMs = Date.now();
      d.crew.forEach((member, memberIndex) => {
        const m = member.userData;
        if (!m.home) return;
        const home = m.home;
        member.position.set(home.x, home.y, home.z);
        member.rotation.set(0, home.ry, 0);
        member.scale.setScalar(home.s);

        // Only the lead contestant reaches for the buzzer; the other two hold still
        // so a locked-in answer reads as one clear gesture, not a chorus line.
        const lead = memberIndex === 0;
        let clipMode = mode;
        if (mode === 'answered' && !lead) clipMode = 'attentive';
        setCrewMode(member, clipMode);

        const phase = d.phase + memberIndex * 0.8;
        if (mode === 'answered' && lead) {
          member.position.z += 0.14;
          member.rotation.x = -0.16;
        } else if (mode === 'correct') {
          member.position.y = home.y + Math.abs(Math.sin(t * 6.5 + phase)) * 0.16;
        } else if (mode === 'wrong') {
          // Shoulders down and head bowed — dejected, on top of the head-shake clip.
          member.position.y = home.y - 0.05;
          member.rotation.x = 0.16;
        } else if (mode === 'powerup') {
          member.rotation.y = home.ry + Math.sin(t * 6 + phase) * 0.5;
        } else if (mode === 'idle') {
          // The idle clip already breathes; the only extra motion is looking around.
          ambientGlance(member, memberIndex, nowMs);
        }
      });

      if (mode === 'answered') {
        d.buzzer.scale.y = 0.42;
        d.buzzerMat.emissiveIntensity = 1.8;
      } else if (mode === 'powerup') {
        const pulse = 1 + ((t * 1.8) % 1) * 1.7;
        d.powerRing.scale.setScalar(pulse);
        d.powerRing.material.opacity = 0.9 / pulse;
      }

      if (mode === 'correct') {
        group.position.y = baseY + Math.abs(Math.sin(t * 6 + d.phase)) * 0.1;
      }

      // Badges bob and spin gently so they read as objects, not decals.
      d.badges.forEach((badge, badgeIndex) => {
        const bornAt = badge.userData.bornAt || 0;
        const age = (Date.now() - bornAt) / 1000;
        const drop = age < 0.55 ? (1 - age / 0.55) ** 2 : 0;
        badge.position.y = badge.userData.restY + Math.sin(t * 2.2 + badgeIndex) * 0.05 + drop * 1.4;
        badge.material.rotation = Math.sin(t * 1.4 + badgeIndex) * 0.12;
        const pop = age < 0.55 ? 1 + (1 - age / 0.55) * 0.7 : 1;
        badge.scale.set(badge.userData.w * pop, badge.userData.h * pop, 1);
      });
    }
  }

  function animateHost(t) {
    if (!hostCharacter) return;
    const d = hostCharacter.userData;
    hostCharacter.position.y = 0.34 + Math.sin(t * 1.7 + d.phase) * 0.02;
    hostCharacter.rotation.y = Math.sin(t * 0.55 + d.phase) * 0.12;

    // The host presents from a standing idle and only reacts on the payoff beats.
    const showState = lastState && lastState.state;
    const mode = showState === 'REVEAL' || showState === 'LEADERBOARD' ? 'correct' : 'idle';
    if (d.member) setCrewMode(d.member, mode);

    d.micArm.rotation.z = -0.5 + Math.sin(t * 2.1 + d.phase) * 0.12;
  }

  function spawnConfetti(originOverride) {
    const THREE = global.THREE;
    const origin = originOverride || (chanceZone ? chanceZone.position : { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 60; i++) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.09, 0.14, 0.02),
        new THREE.MeshBasicMaterial({ color: [0x2ef2c4, 0xff5f6d, 0x36d1dc, 0x7ef29d][i % 4] })
      );
      mesh.position.set(origin.x + (Math.random() - 0.5) * 4, 5 + Math.random() * 1.5, origin.z + (Math.random() - 0.5) * 2);
      mesh.userData = {
        v: new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 1.5, (Math.random() - 0.5) * 1.5),
        life: 2 + Math.random()
      };
      scene.add(mesh);
      confetti.push(mesh);
    }
  }

  function animateConfetti(dt) {
    confetti = confetti.filter((mesh) => {
      mesh.userData.life -= dt;
      mesh.userData.v.y -= 5 * dt;
      mesh.position.addScaledVector(mesh.userData.v, dt);
      mesh.rotation.x += dt * 6;
      mesh.rotation.z += dt * 5;
      if (mesh.userData.life <= 0) {
        scene.remove(mesh);
        return false;
      }
      return true;
    });
  }

  function animate() {
    if (!ready) return;
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    const ease = Math.min(1, dt * 2.2);
    camPos.x += (camTargetPos.x - camPos.x) * ease;
    camPos.y += (camTargetPos.y - camPos.y) * ease;
    camPos.z += (camTargetPos.z - camPos.z) * ease;
    camLook.x += (camTargetLook.x - camLook.x) * ease;
    camLook.y += (camTargetLook.y - camLook.y) * ease;
    camLook.z += (camTargetLook.z - camLook.z) * ease;
    camera.position.set(camPos.x + Math.sin(t * 0.25) * 0.12, camPos.y, camPos.z);
    camera.lookAt(camLook.x, camLook.y, camLook.z);

    rigLights.forEach((light, i) => {
      const base = i === 0 ? 180 : 85;
      light.intensity = base * (0.85 + Math.sin(t * (1.1 + i * 0.3) + i) * 0.15);
    });

    // Every contestant owns its own mixer, so they all advance independently.
    for (const group of avatars.values()) {
      for (const member of group.userData.crew) {
        if (member.userData.mixer) member.userData.mixer.update(dt);
      }
    }
    if (hostCharacter && hostCharacter.userData.member && hostCharacter.userData.member.userData.mixer) {
      hostCharacter.userData.member.userData.mixer.update(dt);
    }

    animateAvatars(t);
    animateHost(t);
    animateConfetti(dt);

    if (wheelDisc) {
      if (wheelSpinning) {
        wheelAngle += (wheelTarget - wheelAngle) * Math.min(1, dt * 1.5);
        if (Math.abs(wheelTarget - wheelAngle) < 0.004) {
          wheelAngle = wheelTarget;
          wheelSpinning = false;
        }
      }
      wheelDisc.rotation.z = wheelAngle;
    }

    renderer.render(scene, camera);
  }

  /* ---------- state sync ---------- */

  function setPose(stateName) {
    // The Chance Bowl summary is a wide shot of the whole line-up with every badge
    // on screen, not a close-up on the wheel.
    if (stateName === 'CHANCE_DRAW' && lastState && lastState.chancePhase === 'SUMMARY') {
      stateName = 'CHANCE_SUMMARY';
    }
    const pose = POSES[stateName] || POSES.LOBBY;
    // Pull back and lift as the line-up widens so every desk stays in frame.
    const spreadFactor = Math.max(1, Math.min(1.75, teamLayoutWidth / 12));
    const chanceShot = stateName === 'CHANCE_DRAW' || stateName === 'CHANCE_OPT_IN';
    const zoom = chanceShot ? 1 : spreadFactor;
    camTargetPos.x = pose.pos[0];
    camTargetPos.y = pose.pos[1] * (chanceShot ? 1 : 1 + (spreadFactor - 1) * 0.45);
    camTargetPos.z = pose.pos[2] * zoom;
    camTargetLook.x = pose.look[0];
    camTargetLook.y = pose.look[1];
    camTargetLook.z = pose.look[2];
  }

  function sync(state) {
    if (!ready && !init()) return;
    if (!ready || !state) return;
    lastState = state;

    // The cast loads asynchronously. Desks and the set draw immediately; once the
    // bodies arrive we rebuild the pods so everyone is populated.
    if (!castLoaded) {
      loadCast().then((loaded) => {
        if (!loaded || !ready) return;
        avatarSignature = '';
        if (hostZone && !hostCharacter) attachHost();
        if (lastState) sync(lastState);
      });
    }

    // Keep configured seats visible and include any claimed team added beyond setup.
    const allTeams = state.teams || [];
    const activeCount = Math.max(1, Number(state.activeTeamCount) || allTeams.length);
    const teams = allTeams.filter((team, index) => index < activeCount || team.claimed);
    const signature = teams.map((team) => `${team.id}:${team.avatarPreset}`).join('|');
    if (signature !== avatarSignature) {
      avatarSignature = signature;
      rebuildAvatars(teams);
    }

    teams.forEach((team) => {
      const group = avatars.get(team.id);
      if (!group) return;
      // Deliberately conservative: a crew stands and idles unless something has
      // actually happened to them.
      let mode = 'idle';
      if (state.state === 'QUESTION_ACTIVE') {
        // Nobody mimes "thinking" — they simply face front until they lock an answer.
        mode = state.answerStatus && state.answerStatus[team.id] === 'answered'
          ? 'answered'
          : 'attentive';
      } else if (state.state === 'REVEAL' && state.revealResults) {
        const result = state.revealResults.results.find((item) => item.teamId === team.id);
        if (result && result.answer !== null) mode = result.correct ? 'correct' : 'wrong';
      } else if (state.state === 'CHANCE_OPT_IN') {
        if (state.chanceVotes && state.chanceVotes[team.id] === true) mode = 'volunteer';
      } else if (state.state === 'CHANCE_DRAW' && state.chancePhase === 'SUMMARY') {
        // Everyone who walked away with something celebrates together.
        if ((team.chanceBadges || []).length) mode = 'correct';
      } else if (state.state === 'CHANCE_DRAW') {
        const result = state.chanceDrawLocked ? state.lastChanceResult : null;
        const effect = result && result.card && result.card.effect;
        if (result && result.drawerTeamId === team.id) {
          mode = BAD_FOR_DRAWER.has(effect) ? 'wrong' : 'correct';
        } else if (result && result.targetTeamId === team.id) {
          // Getting stolen from stings just as much as drawing a bad card.
          mode = 'wrong';
        } else if (!result && state.chanceDrawerTeamId === team.id) {
          mode = 'chance';
        }
      }
      group.userData.mode = mode;

      const streak = team.streak >= 2 ? `${team.score}  ${team.streak}x` : String(team.score);
      drawNameplate(group.userData.nameplate, team.claimed ? team.name : 'OPEN SEAT', team.claimed ? streak : '—');
      syncBadges(group, team);

      // An empty seat is an empty desk, never a see-through ghost crew.
      group.userData.crew.forEach((member) => { member.visible = team.claimed; });
      group.userData.badgeRack.visible = team.claimed;
      group.userData.buzzerMat.emissiveIntensity = team.claimed ? 0.55 : 0.12;
    });

    setPose(state.state);

    const inChance = state.state === 'CHANCE_DRAW' || state.state === 'CHANCE_OPT_IN';
    if (zoneGlow.chance) zoneGlow.chance.material.opacity = inChance ? 0.34 : 0.08;
    if (zoneGlow.host) {
      zoneGlow.host.material.opacity =
        state.state === 'CATEGORY_SELECT' || state.state === 'LOBBY' ? 0.28 : 0.1;
    }
    if (hostSign) {
      updateLabel(hostSign, 'HOST', state.state === 'QUESTION_ACTIVE' ? 'ON AIR' : 'BUZZ');
    }

    if (state.chanceCards && state.chanceCards.length) {
      const sig = state.chanceCards.map((card) => card.id + card.color).join('|');
      if (wheelGroup.userData.sig !== sig) {
        wheelGroup.userData.sig = sig;
        buildWheel(state.chanceCards);
      }
    }
  }

  function spinToCard(cardId) {
    if (!ready || !wheelDisc || !lastState) return;
    const cards = lastState.chanceCards || [];
    const index = cards.findIndex((card) => card.id === cardId);
    if (index < 0) return;
    const slice = (Math.PI * 2) / cards.length;
    const mid = (index + 0.5) * slice;
    const want = Math.PI / 2 - mid;
    const turns = Math.PI * 2 * 6;
    let target = want;
    while (target < wheelAngle + turns) target += Math.PI * 2;
    wheelTarget = target;
    wheelSpinning = true;
    setTimeout(spawnConfetti, 4200);
  }

  function powerup(result) {
    if (!ready || !result) return;
    const source = avatars.get(result.teamId);
    if (source) {
      source.userData.powerUntil = Date.now() + 3600;
      source.userData.powerRing.material.color.set(
        result.item && result.item.type === 'DOUBLE_NEXT' ? 0x2ef2c4 : 0x65f4ff
      );
    }
    const target = avatars.get(result.targetTeamId);
    if (target) {
      target.userData.powerUntil = Date.now() + 1800;
      target.userData.powerRing.material.color.set(0xff334e);
    }
    // A targeted power-up fires a visible bolt across the floor so the room can
    // see who just did what to whom.
    if (source && target) {
      fireBeam(
        source.getWorldPosition(new THREE.Vector3()),
        target.getWorldPosition(new THREE.Vector3()),
        result.item && result.item.type === 'STEAL_TOKEN' ? 0xff6b35 : 0x65f4ff
      );
    }
  }

  function fireBeam(from, to, color) {
    const THREE = global.THREE;
    const start = from.clone();
    const end = to.clone();
    start.y += 1.6;
    end.y += 1.6;
    const delta = new THREE.Vector3().subVectors(end, start);
    const length = delta.length();
    if (!length) return;

    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.07, length, 8, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false })
    );
    beam.position.copy(start).addScaledVector(delta, 0.5);
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());
    scene.add(beam);

    const bornAt = performance.now();
    const LIFE = 900;
    (function fade() {
      const age = performance.now() - bornAt;
      if (age >= LIFE) {
        scene.remove(beam);
        beam.geometry.dispose();
        beam.material.dispose();
        return;
      }
      const k = age / LIFE;
      beam.material.opacity = 0.9 * (1 - k);
      beam.scale.set(1 + k * 2.5, 1, 1 + k * 2.5);
      requestAnimationFrame(fade);
    })();
  }

  // The host has locked a category: flash the video wall in its colour.
  function categoryPicked(category) {
    if (!ready || !category || !mainScreen) return;
    const face = mainScreen.children.find((child) => child.isMesh && child.material.emissive);
    if (!face) return;
    const THREE = global.THREE;
    const tint = new THREE.Color(category.color || '#2ef2c4');
    const bornAt = performance.now();
    const LIFE = 1500;
    (function pulse() {
      const age = performance.now() - bornAt;
      if (age >= LIFE) {
        face.material.emissive.setHex(0x142c72);
        face.material.emissiveIntensity = 0.32;
        return;
      }
      const k = 1 - age / LIFE;
      face.material.emissive.copy(tint);
      face.material.emissiveIntensity = 0.32 + k * 1.1;
      requestAnimationFrame(pulse);
    })();
  }

  // Every team has drawn — celebrate the whole line-up at once.
  function chanceSummary() {
    if (!ready) return;
    spawnConfetti();
    for (const group of avatars.values()) {
      if (group.userData.badges.length) group.userData.powerUntil = Date.now() + 2200;
    }
  }

  global.BuzzStage3D = {
    sync,
    spinToCard,
    powerup,
    categoryPicked,
    chanceSummary,
    celebrate() {
      spawnConfetti({ x: 0, y: 0, z: 1.5 });
      spawnConfetti({ x: -3, y: 0, z: 1.2 });
      spawnConfetti({ x: 3, y: 0, z: 1.2 });
    },
    isActive: () => ready
  };

  function boot() {
    if (forcedFlat) return;
    if (!init()) return;
    loadCast().then(() => {
      attachHost();
      if (lastState) { avatarSignature = ''; sync(lastState); }
    });
    // display.js is a classic script and runs before this module, so it may have
    // already processed a state update by now. Tell it we are open for business.
    global.dispatchEvent(new Event('stage3d-ready'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
