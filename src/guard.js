// 保安：深蓝制服 + 大檐帽，站在水边把你拎上来
import * as THREE from 'three';

export function createGuard() {
  const g = new THREE.Group();
  const uni = new THREE.MeshStandardMaterial({ color: 0x1e3550, roughness: 0.92, metalness: 0 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14181d, roughness: 0.9 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe3b18c, roughness: 0.62 });
  const capM = new THREE.MeshStandardMaterial({ color: 0x101a24, roughness: 0.7 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd9b24a, roughness: 0.5, metalness: 0.4 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.175, 0.32, 4, 12), uni);
  torso.position.y = 1.17;
  torso.scale.set(1.06, 1, 0.68);
  g.add(torso);

  // 腰带 + 肩章
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.178, 0.178, 0.055, 14), dark);
  belt.position.y = 0.99;
  belt.scale.set(1, 1, 0.68);
  g.add(belt);
  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.02, 0.05), gold);
    ep.position.set(s * 0.15, 1.40, 0);
    g.add(ep);
  }

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 14, 11), skin);
  head.position.y = 1.63;
  head.scale.set(0.94, 1.06, 0.96);
  g.add(head);

  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.112, 0.075, 14), capM);
  cap.position.y = 1.735;
  g.add(cap);
  const brim = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.018, 0.11), capM);
  brim.position.set(0, 1.705, 0.10);
  g.add(brim);
  const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.006, 8), gold);
  badge.rotation.x = Math.PI / 2;
  badge.position.set(0, 1.745, 0.108);
  g.add(badge);

  const legs = [], arms = [];
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.72, 4, 8), dark);
    leg.position.set(s * 0.085, 0.48, 0);
    g.add(leg);
    legs.push(leg);

    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.52, 4, 8), uni);
    arm.position.set(s * 0.215, 1.16, 0);
    g.add(arm);
    arms.push(arm);
  }

  // 手臂的支点在肩膀，绕肩转才像抬胳膊
  for (const a of arms) a.geometry.translate(0, -0.26, 0);

  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData = { legs, arms, torso, head };
  return g;
}

/**
 * 保安的姿态
 *  armRaise: 0 自然下垂，1 双手前伸抓人
 *  crouch:   0 站直，1 弯腰下蹲
 *  walk:     当前步频相位（不传就不摆腿）
 */
export function poseGuard(guard, { armRaise = 0, crouch = 0, walk = null, baseY = 0 } = {}) {
  const { legs, arms, torso } = guard.userData;
  if (walk !== null) {
    const s = Math.sin(walk) * 0.5;
    legs[0].rotation.x = s;
    legs[1].rotation.x = -s;
    arms[0].rotation.x = -s * 0.6 - armRaise * 1.55;
    arms[1].rotation.x = s * 0.6 - armRaise * 1.55;
  } else {
    legs[0].rotation.x = 0;
    legs[1].rotation.x = 0;
    arms[0].rotation.x = -armRaise * 1.55;
    arms[1].rotation.x = -armRaise * 1.55;
  }
  arms[0].rotation.z = armRaise * 0.12;
  arms[1].rotation.z = -armRaise * 0.12;
  torso.rotation.x = crouch * 0.55;
  guard.position.y = baseY - crouch * 0.22;
}

/** 简单的走路摆动 */
export function animateGuard(guard, t) {
  const { legs, arms } = guard.userData;
  const s = Math.sin(t * 7) * 0.5;
  legs[0].rotation.x = s;
  legs[1].rotation.x = -s;
  arms[0].rotation.x = -s * 0.6;
  arms[1].rotation.x = s * 0.6;
}