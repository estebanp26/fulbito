import { clamp, distance } from './physics.mjs';
import { tackleContact } from './rules.mjs';

function distToSegment(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz));
}

function nearestOpponent(point, opponents) {
  let best = null;
  let bestDist = Infinity;
  for (const opp of opponents) {
    const d = distance(point, opp);
    if (d < bestDist) {
      bestDist = d;
      best = opp;
    }
  }
  return { opponent: best, dist: bestDist };
}

function findBestPassTarget(carrier, teammates, opponents, oppGoalX, direction) {
  let best = null;
  let bestScore = -Infinity;

  for (const mate of teammates) {
    if (mate === carrier || mate.keeper) continue;
    const progress = (mate.x - carrier.x) * direction;
    const { dist: oppDist } = nearestOpponent(mate, opponents);
    let laneClear = Infinity;
    for (const opp of opponents) {
      const d = distToSegment(opp.x, opp.z, carrier.x, carrier.z, mate.x, mate.z);
      if (d < laneClear) laneClear = d;
    }
    const distToGoal = Math.hypot(oppGoalX - mate.x, mate.z);
    const goalBonus = distToGoal < Math.abs(oppGoalX) * 0.55 ? 3.0 : 0;
    const score =
      progress * 0.85 +
      Math.min(oppDist, 6) * 1.15 +
      Math.min(laneClear, 3.2) * 1.5 -
      distance(mate, carrier) * 0.18 +
      goalBonus;

    if (score > bestScore) {
      bestScore = score;
      best = { mate, score, progress, oppDist, laneClear };
    }
  }
  return best;
}

function applySeparation(player, targetX, targetZ, teammates, pitch) {
  let sx = 0;
  let sz = 0;
  for (const mate of teammates) {
    if (mate === player || mate.keeper) continue;
    const dx = player.x - mate.x;
    const dz = player.z - mate.z;
    const gap = Math.hypot(dx, dz);
    if (gap > 0.01 && gap < 2.6) {
      const push = (2.6 - gap) / 2.6;
      sx += (dx / gap) * push * 2.2;
      sz += (dz / gap) * push * 2.2;
    }
  }
  return {
    x: clamp(targetX + sx, -pitch.length / 2 + 0.6, pitch.length / 2 - 0.6),
    z: clamp(targetZ + sz, -pitch.width / 2 + 0.6, pitch.width / 2 - 0.6),
  };
}

export function computeTeamAI({ players, ball, pitch, mode, assigned, restart }) {
  const decisions = new Map();
  const carrier = ball.owner !== null ? players.find((p) => p.id === ball.owner) || null : null;

  for (const side of [0, 1]) {
    const direction = side === 0 ? 1 : -1;
    const ownGoalX = -direction * pitch.length / 2;
    const oppGoalX = direction * pitch.length / 2;
    const team = players.filter((p) => p.side === side);
    const opponents = players.filter((p) => p.side !== side);
    const oppKeeper = opponents.find((p) => p.keeper) || null;
    const inPossession = carrier
      ? carrier.side === side
      : ball.lastSide === side && ball.passTarget !== null;

    const keeper = team.find((p) => p.keeper) || null;
    const aiOutfield = team.filter((p) => !p.keeper && !assigned.has(p.id));
    const humanOutfield = team.filter((p) => !p.keeper && assigned.has(p.id));

    // 1. Goalkeeper AI
    if (keeper && !assigned.has(keeper.id)) {
      if (carrier === keeper) {
        const bestPass = findBestPassTarget(keeper, team, opponents, oppGoalX, direction);
        const { dist: oppNear } = nearestOpponent(keeper, opponents);
        const canPass = bestPass && bestPass.laneClear > 0.9 && keeper.cooldown === 0;
        const aimAngle = canPass
          ? Math.atan2(bestPass.mate.z - keeper.z, bestPass.mate.x - keeper.x)
          : Math.atan2(ball.z >= 0 ? -0.32 : 0.32, direction);
        decisions.set(keeper.id, {
          targetX: keeper.x + direction * 0.6,
          targetZ: keeper.z,
          moveStrength: 0.45,
          wantPass: Boolean(canPass),
          wantShot: !canPass && (keeper.cooldown === 0 || oppNear < 4.5),
          shotCharge: 0.42,
          wantTackle: false,
          passTarget: canPass ? bestPass.mate.id : null,
          aimAngle,
        });
      } else {
        const inBox =
          !carrier &&
          Math.abs(ball.x - ownGoalX) < pitch.length * 0.21 &&
          Math.abs(ball.z) < pitch.goal * 0.88 &&
          ball.y < 1.3;
        const nearestMateToBall = team
          .filter((p) => !p.keeper)
          .reduce((minD, m) => Math.min(minD, distance(m, ball)), Infinity);
        const keeperSweep = inBox && distance(keeper, ball) <= nearestMateToBall + 1.2 && !restart;

        if (keeperSweep) {
          decisions.set(keeper.id, {
            targetX: clamp(ball.x + ball.vx * 0.12, -pitch.length / 2 + 0.5, pitch.length / 2 - 0.5),
            targetZ: clamp(ball.z + ball.vz * 0.12, -pitch.width / 2 + 0.5, pitch.width / 2 - 0.5),
            moveStrength: 0.95,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - keeper.z, ball.x - keeper.x),
          });
        } else {
          const distBallGoal = Math.hypot(ball.x - ownGoalX, ball.z);
          const depth = clamp(1.1 + (distBallGoal / pitch.length) * 2.4, 1.0, 3.5);
          const targetX = ownGoalX + direction * depth;
          const targetZ = clamp(ball.z * 0.55, -pitch.goal * 0.43, pitch.goal * 0.43);
          decisions.set(keeper.id, {
            targetX,
            targetZ,
            moveStrength: 0.9,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - keeper.z, ball.x - keeper.x),
          });
        }
      }
    }

    // 2. Restart / Free Kick positioning
    if (restart) {
      for (const p of aiOutfield) {
        if (restart.side === side && restart.taker === p.id) {
          const bestPass = findBestPassTarget(p, team, opponents, oppGoalX, direction);
          const inRange = Math.hypot(oppGoalX - p.x, p.z) < pitch.length * 0.36;
          const wantShot = inRange && (!bestPass || bestPass.progress < 2);
          const aimAngle = wantShot
            ? Math.atan2((oppKeeper?.z >= 0 ? -1 : 1) * pitch.goal * 0.3, oppGoalX - p.x)
            : bestPass
              ? Math.atan2(bestPass.mate.z - p.z, bestPass.mate.x - p.x)
              : Math.atan2(0, direction);
          decisions.set(p.id, {
            targetX: ball.x - direction * 0.65,
            targetZ: ball.z,
            moveStrength: 0.8,
            wantPass: !wantShot && p.cooldown === 0,
            wantShot: wantShot && p.cooldown === 0,
            shotCharge: 0.45,
            wantTackle: false,
            passTarget: !wantShot ? bestPass?.mate.id ?? null : null,
            aimAngle,
          });
        } else {
          const shiftX = restart.side === side ? direction * 3.5 : -direction * 3.2;
          const base = applySeparation(
            p,
            clamp(p.homeX * 0.55 + ball.x * 0.45 + shiftX, -pitch.length * 0.43, pitch.length * 0.43),
            clamp(p.homeZ * 0.7 + ball.z * 0.3, -pitch.width * 0.44, pitch.width * 0.44),
            team,
            pitch
          );
          decisions.set(p.id, {
            targetX: base.x,
            targetZ: base.z,
            moveStrength: 0.75,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
          });
        }
      }
      continue;
    }

    // 3. AI Ball Carrier decision
    if (carrier && carrier.side === side && !carrier.keeper && !assigned.has(carrier.id)) {
      const distGoal = Math.hypot(oppGoalX - carrier.x, carrier.z);
      const cornerZ = oppKeeper
        ? (oppKeeper.z >= 0 ? -pitch.goal * 0.32 : pitch.goal * 0.32)
        : (carrier.z >= 0 ? -pitch.goal * 0.28 : pitch.goal * 0.28);
      const shotAngle = Math.atan2(cornerZ - carrier.z, oppGoalX - carrier.x);
      const shotBlocked = opponents.some(
        (o) =>
          !o.keeper &&
          distance(o, carrier) < 2.9 &&
          distToSegment(o.x, o.z, carrier.x, carrier.z, oppGoalX, cornerZ) < 0.72
      );
      const canShoot =
        carrier.cooldown === 0 &&
        distGoal < pitch.length * 0.37 &&
        (oppGoalX - carrier.x) * direction > 0 &&
        (!shotBlocked || distGoal < pitch.length * 0.20);

      let wantPass = false;
      let passTarget = null;
      let passAngle = carrier.angle;

      if (!canShoot && carrier.cooldown === 0 && team.length > 1) {
        const bestPass = findBestPassTarget(carrier, team, opponents, oppGoalX, direction);
        const pressedClosely = opponents.some(
          (o) => distance(o, carrier) < 3.4 && (o.x - carrier.x) * direction > -0.8
        );
        const onWing = Math.abs(carrier.z) > pitch.width * 0.33 && (oppGoalX - carrier.x) * direction < pitch.length * 0.32;
        if (
          bestPass &&
          bestPass.laneClear > 0.92 &&
          ((pressedClosely && bestPass.score > 2.2) ||
            (onWing && bestPass.progress > -2.0) ||
            (bestPass.progress > 4.2 && bestPass.oppDist > 2.6))
        ) {
          wantPass = true;
          passTarget = bestPass.mate.id;
          passAngle = Math.atan2(
            bestPass.mate.z + bestPass.mate.vz * 0.18 - carrier.z,
            bestPass.mate.x + bestPass.mate.vx * 0.18 - carrier.x
          );
        }
      }

      // Smart dribble: steer toward attacking half-space & evade nearby defenders
      let tx = oppGoalX - direction * 2.0;
      let tz = clamp(carrier.z * 0.55, -pitch.goal * 0.45, pitch.goal * 0.45);
      for (const opp of opponents) {
        const dx = opp.x - carrier.x;
        const dz = opp.z - carrier.z;
        const ahead = dx * direction;
        const d = Math.hypot(dx, dz);
        if (d < 4.5 && ahead > -0.6) {
          const evadeZ = carrier.z >= opp.z ? 1 : -1;
          const centerBias = Math.abs(carrier.z) > pitch.width * 0.36 ? -Math.sign(carrier.z) : evadeZ;
          tz += centerBias * (4.5 - d) * 1.45;
        }
      }
      tx = clamp(tx, -pitch.length / 2 + 1.1, pitch.length / 2 - 1.1);
      tz = clamp(tz, -pitch.width / 2 + 1.1, pitch.width / 2 - 1.1);

      decisions.set(carrier.id, {
        targetX: tx,
        targetZ: tz,
        moveStrength: 0.96,
        wantPass,
        wantShot: canShoot,
        shotCharge: clamp(0.28 + distGoal / (pitch.length * 0.55), 0.28, 0.7),
        wantTackle: false,
        passTarget,
        aimAngle: canShoot ? shotAngle : passAngle,
      });
    }

    // 4. Off-ball AI Outfield Players
    const offBallAI = aiOutfield.filter((p) => p !== carrier);

    if (inPossession) {
      // Sort attackers first so furthest players make forward support runs
      const ranked = [...offBallAI].sort((a, b) => b.homeX * direction - a.homeX * direction);
      const ballZ = carrier ? carrier.z : ball.z;
      const ballX = carrier ? carrier.x : ball.x;
      const runnerLanes =
        Math.abs(ballZ) < pitch.width * 0.18
          ? [-pitch.width * 0.31, pitch.width * 0.31]
          : [0, -Math.sign(ballZ) * pitch.width * 0.30];

      let runnerSlot = 0;
      for (const p of ranked) {
        if (ball.passTarget === p.id) {
          decisions.set(p.id, {
            targetX: clamp(ball.x + ball.vx * 0.16, -pitch.length / 2 + 0.6, pitch.length / 2 - 0.6),
            targetZ: clamp(ball.z + ball.vz * 0.16, -pitch.width / 2 + 0.6, pitch.width / 2 - 0.6),
            moveStrength: 1.0,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
          });
          continue;
        }

        let rawX;
        let rawZ;
        let strength = 0.88;

        if (runnerSlot < 2) {
          const advance = runnerSlot === 0 ? pitch.length * 0.21 : pitch.length * 0.14;
          rawX = clamp(ballX + direction * clamp(advance, 4.2, 11.5), ownGoalX + direction * 4.0, oppGoalX - direction * 2.2);
          rawZ = runnerLanes[runnerSlot];
          runnerSlot++;
          strength = 0.94;
        } else {
          // Midfield & defensive line push up dynamically in support
          const pushShift = pitch.length * (mode === 11 ? 0.16 : 0.14);
          rawX = clamp(
            p.homeX * 0.45 + ballX * 0.42 + direction * pushShift,
            ownGoalX + direction * 3.5,
            oppGoalX - direction * 3.8
          );
          rawZ = clamp(p.homeZ * 0.68 + ballZ * 0.32, -pitch.width * 0.44, pitch.width * 0.44);
          strength = 0.82;
        }

        const spaced = applySeparation(p, rawX, rawZ, team, pitch);
        decisions.set(p.id, {
          targetX: spaced.x,
          targetZ: spaced.z,
          moveStrength: strength,
          wantPass: false,
          wantShot: false,
          shotCharge: 0,
          wantTackle: false,
          passTarget: null,
          aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
        });
      }
    } else {
      // Defending or Loose Ball: ALL bots actively press, cover, or mark threats
      const humanPressing = humanOutfield.some((h) => distance(h, ball) < 3.0);
      const ranked = [...offBallAI].sort((a, b) => {
        const behindA = (ball.x - a.x) * direction < -0.6 ? 2.4 : 0;
        const behindB = (ball.x - b.x) * direction < -0.6 ? 2.4 : 0;
        return distance(a, ball) + behindA - (distance(b, ball) + behindB);
      });

      const oppThreats = opponents
        .filter((o) => !o.keeper && o !== carrier)
        .sort((a, b) => (a.x - ownGoalX) * direction - (b.x - ownGoalX) * direction);
      const markedOpps = new Set();

      let presserAssigned = humanPressing;
      let coverAssigned = false;

      for (const p of ranked) {
        if (ball.passTarget === p.id) {
          decisions.set(p.id, {
            targetX: clamp(ball.x + ball.vx * 0.15, -pitch.length / 2 + 0.6, pitch.length / 2 - 0.6),
            targetZ: clamp(ball.z + ball.vz * 0.15, -pitch.width / 2 + 0.6, pitch.width / 2 - 0.6),
            moveStrength: 1.0,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
          });
          continue;
        }

        if (!presserAssigned) {
          presserAssigned = true;
          const tx = clamp(ball.x + ball.vx * 0.13, -pitch.length / 2 + 0.5, pitch.length / 2 - 0.5);
          const tz = clamp(ball.z + ball.vz * 0.13, -pitch.width / 2 + 0.5, pitch.width / 2 - 0.5);
          const aim = Math.atan2(ball.z - p.z, ball.x - p.x);
          let wantTackle = false;
          if (
            carrier &&
            carrier.side !== side &&
            p.tackleCooldown === 0 &&
            p.cooldown === 0 &&
            distance(p, ball) < 1.38 &&
            distance(p, ball) > 0.55
          ) {
            const contact = tackleContact({ ...p, tackleAngle: aim }, [carrier], ball);
            if (contact?.kind === 'ball') wantTackle = true;
          }
          decisions.set(p.id, {
            targetX: tx,
            targetZ: tz,
            moveStrength: 1.0,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle,
            passTarget: null,
            aimAngle: aim,
          });
          continue;
        }

        if (!coverAssigned) {
          coverAssigned = true;
          const coverDepth = clamp(pitch.length * 0.11, 2.8, 5.2);
          const rawX = clamp(
            ball.x - direction * coverDepth,
            ownGoalX + direction * 2.2,
            oppGoalX - direction * 2.5
          );
          const rawZ = clamp(ball.z * 0.68, -pitch.width * 0.36, pitch.width * 0.36);
          const spaced = applySeparation(p, rawX, rawZ, team, pitch);
          decisions.set(p.id, {
            targetX: spaced.x,
            targetZ: spaced.z,
            moveStrength: 0.93,
            wantPass: false,
            wantShot: false,
            shotCharge: 0,
            wantTackle: false,
            passTarget: null,
            aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
          });
          continue;
        }

        // Remaining defenders / midfielders actively mark nearest unmarked threat goal-side
        const threat = oppThreats
          .filter((o) => !markedOpps.has(o.id))
          .sort((a, b) => distance(p, a) - distance(p, b))[0];

        let rawX;
        let rawZ;
        if (threat) {
          markedOpps.add(threat.id);
          rawX = clamp(
            threat.x - direction * 2.0,
            ownGoalX + direction * 2.5,
            oppGoalX - direction * 2.2
          );
          rawZ = clamp(threat.z * 0.88, -pitch.width * 0.45, pitch.width * 0.45);
        } else {
          rawX = clamp(
            p.homeX * 0.48 + ball.x * 0.44 - direction * 2.4,
            ownGoalX + direction * 2.6,
            oppGoalX - direction * 3.5
          );
          rawZ = clamp(p.homeZ * 0.65 + ball.z * 0.35, -pitch.width * 0.45, pitch.width * 0.45);
        }

        const spaced = applySeparation(p, rawX, rawZ, team, pitch);
        decisions.set(p.id, {
          targetX: spaced.x,
          targetZ: spaced.z,
          moveStrength: 0.86,
          wantPass: false,
          wantShot: false,
          shotCharge: 0,
          wantTackle: false,
          passTarget: null,
          aimAngle: Math.atan2(ball.z - p.z, ball.x - p.x),
        });
      }
    }
  }

  return decisions;
}
