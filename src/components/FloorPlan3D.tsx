import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line, OrbitControls, RoundedBox } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CircleCheck, Eye, Layers, Navigation, Pause, Play, Sparkles, Users, Utensils, X } from 'lucide-react';
import { bookingWindow, physicalStatus, seatedPartyAt } from '../domain/scheduling';
import type { AppState, PhysicalStatus, Table } from '../domain/types';
import {
  ENTRANCE,
  HOST_STAND,
  PLANTS,
  ROOM_D,
  ROOM_W,
  formatMetres,
  routeTo,
  tableWorld,
  type Route,
} from '../domain/wayfinding';
import './floor3d.css';

/*
 * 3D "dollhouse" model of the restaurant, styled like the landing page (ink,
 * ivory and gold): the same tables, statuses and selection as the 2D plan,
 * inside a cut-away dining room with the bar, kitchen and restrooms. Selecting
 * a table draws the walking route from the front door. Presentation only:
 * every status, booking label and route comes from the domain functions.
 *
 * With `guestAvailability` (the public booking page) tables show whether a
 * guest can book them instead of live service status, and no diners are drawn.
 */

type GuestOption = { eligible: boolean; reason: string };

const TOP_Y = 0.76;
const HALF_W = ROOM_W / 2;
const HALF_D = ROOM_D / 2;
const WALL_T = 0.18;
const WALL_H = 2.0;
const PART_H = 1.3;
const FRONT_H = 0.5;
const BOH_X0 = HALF_W + WALL_T;
const BOH_X1 = 11.7;
const BOH_MID = (BOH_X0 + BOH_X1) / 2;
const KITCHEN_END_Z = 1.5;
const REST_SPLIT_Z = 3.7;
const DOOR_X0 = ENTRANCE.x - 0.8;
const DOOR_X1 = ENTRANCE.x + 0.8;
const LOOK_AT = new THREE.Vector3(1.6, 0, 0.6);
const CAM_RADIUS = 14.8;
const CAM_HEIGHT = 16.6;
/** Upper floor level (sits on the ground floor walls). */
const UP_Y = 2.3;
/** Seated eye height for the "view from your seat" camera. */
const EYE_Y = 1.22;
const STAIR_X = -9.05;

const C = {
  ink: '#0b1622',
  night: '#0e1a26',
  slab: '#1b2733',
  plaster: '#efe8dc',
  wood: '#3a2c22',
  walnut: '#6a4a35',
  gold: '#c9a96e',
  slate: '#3a4a5c',
  velvet: '#1f3346',
  terracotta: '#b8673e',
  steel: '#c5cbce',
};
const GUEST_PICK = '#c9a96e';

// Natural oak tops; status reads from the floor ring, the label and who is sitting there.
const STATUS_TOP: Record<PhysicalStatus, string> = {
  ready: '#cfb28a',
  occupied: '#c2a27a',
  cleaning: '#d8bd8a',
};

const STATUS_RING: Record<PhysicalStatus, { color: string; opacity: number }> = {
  ready: { color: '#e3cf9f', opacity: 0.45 },
  occupied: { color: '#2b4560', opacity: 0.6 },
  cleaning: { color: '#e2b254', opacity: 0.6 },
};

const STATUS_LABEL: Record<PhysicalStatus, string> = { ready: 'Ready', occupied: 'Occupied', cleaning: 'Cleaning' };
const STATUS_ICON = { ready: CircleCheck, occupied: Utensils, cleaning: Sparkles };

const CHAIR_COLORS = [C.gold, C.slate];
const CLOTHES = ['#c96f4a', '#4e6e8e', '#8e5e7e', '#6e8e5e', '#b59a5a', '#5e7e8e'];
const SKIN = ['#e8c9a8', '#c99a78', '#8d5e3c', '#f1d3b6', '#a87452', '#d9b08c'];
const FOOD = ['#c9783f', '#8fae5d', '#d4a64a', '#b5523b', '#e0c27a', '#7f9a4f'];
const LEGS: [number, number][] = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

type Vec3 = [number, number, number];

interface Seat {
  x: number;
  z: number;
  rotY: number;
}

/** Chair (or booth) positions around a table, each turned to face it. */
function seatsFor(t: Table): Seat[] {
  const count = t.capacity ?? (t.shape === 'round' ? 2 : t.shape === 'square' ? 4 : 6);
  const offsets: [number,number][] = [];
  if (t.shape === 'round') {
    const radius=Math.max(1.04,count*.09+.38);
    for(let i=0;i<count;i++){const a=-Math.PI/2+i*2*Math.PI/count;offsets.push([Math.cos(a)*radius,Math.sin(a)*radius]);}
  } else if (t.shape === 'square' && count <= 4) {
    offsets.push(...([[0,-1.08],[0,1.08],[-1.08,0],[1.08,0]] as [number,number][]).slice(0,count));
  } else {
    const top=Math.ceil(count/2),bottom=Math.floor(count/2),width=t.shape==='rect'?2.5:1.5;
    for(let i=0;i<top;i++)offsets.push([top===1?0:(i/(top-1)-.5)*width,-(t.shape==='rect'?.9:1.08)]);
    for(let i=0;i<bottom;i++)offsets.push([bottom===1?0:(i/(bottom-1)-.5)*width,t.shape==='rect'?.9:1.08]);
  }
  return offsets.map(([x,z])=>({x,z,rotY:Math.atan2(-x,-z)}));
}

function useCanvasTexture(size: number, draw: (g: CanvasRenderingContext2D) => void, repeat: [number, number]) {
  const [rx, ry] = repeat;
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    draw(c.getContext('2d') as CanvasRenderingContext2D);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, ry);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }, [size, draw, rx, ry]);
}

function drawPlanks(g: CanvasRenderingContext2D) {
  g.fillStyle = '#d2b088';
  g.fillRect(0, 0, 512, 512);
  const plank = 32;
  for (let row = 0; row < 512 / plank; row++) {
    const y = row * plank;
    const offset = (row * 97) % 256;
    for (let x = -offset; x < 512; x += 256) {
      const v = ((row * 31 + x * 7) % 23) / 23;
      g.fillStyle = `rgba(${196 + v * 30}, ${154 + v * 26}, ${106 + v * 22}, 0.55)`;
      g.fillRect(x + 1, y + 1, 254, plank - 2);
      g.fillStyle = 'rgba(110, 78, 50, 0.3)';
      g.fillRect(x, y, 1.5, plank);
    }
    g.fillStyle = 'rgba(110, 78, 50, 0.35)';
    g.fillRect(0, y, 512, 1.5);
  }
}

const drawTiles = (a: string, b: string) => (g: CanvasRenderingContext2D) => {
  const n = 8;
  const s = 256 / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      g.fillStyle = (i + j) % 2 ? a : b;
      g.fillRect(i * s, j * s, s, s);
    }
  }
  g.strokeStyle = 'rgba(40, 50, 60, 0.14)';
  g.lineWidth = 1;
  for (let i = 0; i <= n; i++) {
    g.beginPath();
    g.moveTo(i * s, 0);
    g.lineTo(i * s, 256);
    g.moveTo(0, i * s);
    g.lineTo(256, i * s);
    g.stroke();
  }
};
const drawKitchenTiles = drawTiles('#e3e7e9', '#d2d8db');
const drawRestroomTiles = drawTiles('#f1efe9', '#e4e0d6');

/** Axis-aligned wall with a dark cap, cut off like a dollhouse. */
function Wall({ x0, z0, x1, z1, h = WALL_H }: { x0: number; z0: number; x1: number; z1: number; h?: number }) {
  const alongX = Math.abs(x1 - x0) >= Math.abs(z1 - z0);
  const len = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
  const size: Vec3 = alongX ? [len, h, WALL_T] : [WALL_T, h, len];
  return (
    <group position={[(x0 + x1) / 2, 0, (z0 + z1) / 2]}>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={size} />
        <meshStandardMaterial color={C.plaster} roughness={0.95} />
      </mesh>
      <mesh position={[0, h + 0.025, 0]}>
        <boxGeometry args={[size[0] + 0.02, 0.05, size[2] + 0.02]} />
        <meshStandardMaterial color={C.ink} roughness={0.6} />
      </mesh>
    </group>
  );
}

function Plant({ x, z, scale = 1 }: { x: number; z: number; scale?: number }) {
  return (
    <group position={[x, 0, z]} scale={scale}>
      <mesh position={[0, 0.24, 0]} castShadow>
        <cylinderGeometry args={[0.26, 0.2, 0.48, 18]} />
        <meshStandardMaterial color="#ebe4d6" roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.78, 0]} castShadow>
        <sphereGeometry args={[0.42, 16, 14]} />
        <meshStandardMaterial color="#4c7a50" roughness={0.9} />
      </mesh>
      <mesh position={[0.16, 1.12, 0.06]} castShadow>
        <sphereGeometry args={[0.3, 14, 12]} />
        <meshStandardMaterial color="#5d8c58" roughness={0.9} />
      </mesh>
      <mesh position={[-0.14, 1.02, -0.1]} castShadow>
        <sphereGeometry args={[0.26, 14, 12]} />
        <meshStandardMaterial color="#436d47" roughness={0.9} />
      </mesh>
    </group>
  );
}

function Planter({ x, z }: { x: number; z: number }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.22, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.5, 0.44, 0.6]} />
        <meshStandardMaterial color="#2a3644" roughness={0.9} />
      </mesh>
      {[-0.45, 0, 0.45].map((dx, i) => (
        <mesh key={dx} position={[dx, 0.56, 0]} castShadow>
          <sphereGeometry args={[i % 2 ? 0.26 : 0.31, 14, 12]} />
          <meshStandardMaterial color={i % 2 ? '#5d8c58' : '#4c7a50'} roughness={0.9} />
        </mesh>
      ))}
    </group>
  );
}

/** A standing figure; `hat` makes it a cook. */
function Person({ position, rotY, shirt, hat = false }: { position: Vec3; rotY: number; shirt: string; hat?: boolean }) {
  return (
    <group position={position} rotation={[0, rotY, 0]}>
      <mesh position={[0, 0.28, 0]} castShadow>
        <boxGeometry args={[0.28, 0.56, 0.16]} />
        <meshStandardMaterial color={C.ink} roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.92, 0]} castShadow>
        <capsuleGeometry args={[0.19, 0.36, 4, 12]} />
        <meshStandardMaterial color={shirt} roughness={0.85} />
      </mesh>
      <mesh position={[0, 1.45, 0]} castShadow>
        <sphereGeometry args={[0.13, 16, 16]} />
        <meshStandardMaterial color={SKIN[1]} roughness={0.7} />
      </mesh>
      {hat && (
        <mesh position={[0, 1.62, 0]} castShadow>
          <cylinderGeometry args={[0.13, 0.11, 0.18, 14]} />
          <meshStandardMaterial color="#ffffff" roughness={0.7} />
        </mesh>
      )}
    </group>
  );
}

function Bar() {
  const bottles = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => ({
        z: -4.35 + i * 0.34,
        h: 0.26 + ((i * 7) % 5) * 0.03,
        color: ['#2f6b4a', '#b7791f', '#d9e4dc', '#7a2e2e', '#c9a227'][i % 5],
      })),
    [],
  );
  return (
    <group>
      <mesh position={[6.05, 0.5, -1.4]} castShadow receiveShadow>
        <boxGeometry args={[1.0, 1.0, 6.4]} />
        <meshStandardMaterial color={C.velvet} roughness={0.6} />
      </mesh>
      {/* Warm kick-light along the guest side */}
      <mesh position={[5.535, 0.1, -1.4]}>
        <boxGeometry args={[0.03, 0.05, 6.3]} />
        <meshStandardMaterial color="#ffe2b0" emissive="#ffbf66" emissiveIntensity={1.8} />
      </mesh>
      <mesh position={[6.05, 1.035, -1.4]} castShadow receiveShadow>
        <boxGeometry args={[1.22, 0.07, 6.62]} />
        <meshStandardMaterial color="#efe9de" roughness={0.25} />
      </mesh>
      <mesh position={[5.55, 0.98, -1.4]}>
        <boxGeometry args={[0.03, 0.03, 6.62]} />
        <meshStandardMaterial color={C.gold} metalness={0.7} roughness={0.3} />
      </mesh>
      {/* Back shelf; the gap behind it leads to the kitchen door */}
      <mesh position={[7.68, 0.85, -2.4]} castShadow receiveShadow>
        <boxGeometry args={[0.45, 1.7, 4.4]} />
        <meshStandardMaterial color={C.walnut} roughness={0.8} />
      </mesh>
      {bottles.map((b, i) => (
        <mesh key={i} position={[7.62, 1.7 + b.h / 2, b.z]}>
          <cylinderGeometry args={[0.055, 0.065, b.h, 10]} />
          <meshStandardMaterial color={b.color} emissive={b.color} emissiveIntensity={0.2} roughness={0.15} />
        </mesh>
      ))}
      {[-3.7, -2.3, -0.9, 0.5].map((sz) => (
        <group key={sz} position={[5.22, 0, sz]}>
          <mesh position={[0, 0.38, 0]} castShadow>
            <cylinderGeometry args={[0.03, 0.05, 0.76, 8]} />
            <meshStandardMaterial color={C.gold} metalness={0.6} roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.79, 0]} castShadow>
            <cylinderGeometry args={[0.21, 0.19, 0.07, 20]} />
            <meshStandardMaterial color={C.ink} roughness={0.6} />
          </mesh>
        </group>
      ))}
      {[-3.6, -1.4, 0.8].map((pz) => (
        <group key={pz} position={[6.05, 0, pz]}>
          <mesh position={[0, 2.45, 0]}>
            <cylinderGeometry args={[0.01, 0.01, 0.8, 6]} />
            <meshStandardMaterial color={C.ink} />
          </mesh>
          <mesh position={[0, 1.98, 0]} castShadow>
            <coneGeometry args={[0.2, 0.22, 20, 1, true]} />
            <meshStandardMaterial color={C.gold} metalness={0.6} side={THREE.DoubleSide} roughness={0.35} />
          </mesh>
          <mesh position={[0, 1.9, 0]}>
            <sphereGeometry args={[0.07, 12, 12]} />
            <meshStandardMaterial color="#fff2d6" emissive="#ffd28a" emissiveIntensity={2.2} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Steel() {
  return <meshStandardMaterial color={C.steel} metalness={0.5} roughness={0.35} />;
}

function Kitchen() {
  return (
    <group>
      <mesh position={[BOH_MID, 0.45, -HALF_D + 0.32]} castShadow receiveShadow>
        <boxGeometry args={[3.4, 0.9, 0.6]} />
        <Steel />
      </mesh>
      <mesh position={[11.32, 0.45, -3.2]} castShadow receiveShadow>
        <boxGeometry args={[0.7, 0.9, 1.3]} />
        <meshStandardMaterial color="#3a3d40" metalness={0.3} roughness={0.5} />
      </mesh>
      {LEGS.map(([bx, bz], i) => (
        <mesh key={i} position={[11.32 + bx * 0.16, 0.91, -3.2 + bz * 0.3]}>
          <cylinderGeometry args={[0.1, 0.1, 0.02, 16]} />
          <meshStandardMaterial color="#141516" />
        </mesh>
      ))}
      <mesh position={[11.42, 1.65, -3.2]} castShadow>
        <boxGeometry args={[0.5, 0.3, 1.4]} />
        <Steel />
      </mesh>
      <mesh position={[9.7, 0.45, -2.3]} castShadow receiveShadow>
        <boxGeometry args={[1.0, 0.9, 2.3]} />
        <Steel />
      </mesh>
      {[-2.9, -2.2, -1.6].map((pz, i) => (
        <mesh key={pz} position={[9.7, 0.98, pz]} castShadow>
          <cylinderGeometry args={[0.16, 0.14, i === 1 ? 0.2 : 0.12, 16]} />
          <meshStandardMaterial color={i === 1 ? '#8b939a' : '#f2f2ee'} metalness={i === 1 ? 0.6 : 0} roughness={0.4} />
        </mesh>
      ))}
      <mesh position={[11.38, 0.8, -0.3]} castShadow>
        <boxGeometry args={[0.45, 1.6, 1.8]} />
        <meshStandardMaterial color="#9aa3a8" metalness={0.3} roughness={0.5} />
      </mesh>
      <Person position={[9.0, 0, -2.5]} rotY={Math.PI / 2} shirt="#f4f4f1" hat />
      <Person position={[10.4, 0, -4.7]} rotY={Math.PI} shirt="#f4f4f1" hat />
    </group>
  );
}

function Restrooms() {
  return (
    <group>
      {[(KITCHEN_END_Z + REST_SPLIT_Z) / 2, (REST_SPLIT_Z + HALF_D) / 2].map((cz, i) => (
        <group key={cz}>
          <mesh position={[11.35, 0.21, cz]} castShadow>
            <boxGeometry args={[0.5, 0.42, 0.38]} />
            <meshStandardMaterial color="#fbfbfa" roughness={0.3} />
          </mesh>
          <mesh position={[11.55, 0.62, cz]} castShadow>
            <boxGeometry args={[0.16, 0.45, 0.42]} />
            <meshStandardMaterial color="#fbfbfa" roughness={0.3} />
          </mesh>
          <group position={[9.3, 0, (i === 0 ? KITCHEN_END_Z : REST_SPLIT_Z) + 0.32]}>
            <mesh position={[0, 0.4, 0]} castShadow>
              <boxGeometry args={[0.12, 0.8, 0.12]} />
              <meshStandardMaterial color="#e9ecee" />
            </mesh>
            <mesh position={[0, 0.82, 0]} castShadow>
              <boxGeometry args={[0.55, 0.08, 0.42]} />
              <meshStandardMaterial color="#fbfbfa" roughness={0.3} />
            </mesh>
          </group>
        </group>
      ))}
    </group>
  );
}

/** Outside staircase up to the first floor, on the left of the building. */
function Staircase({ showLabel }: { showLabel: boolean }) {
  const steps = 12;
  const rise = UP_Y / steps;
  const run = 0.27;
  const bottomZ = 5.0;
  return (
    <group>
      {Array.from({ length: steps }, (_, i) => (
        <mesh key={i} position={[STAIR_X, ((i + 1) * rise) / 2, bottomZ - (i + 0.5) * run]} castShadow receiveShadow>
          <boxGeometry args={[1.1, (i + 1) * rise, run]} />
          <meshStandardMaterial color={i % 2 ? '#e4dccd' : C.plaster} roughness={0.9} />
        </mesh>
      ))}
      <mesh position={[STAIR_X, UP_Y / 2, bottomZ - steps * run - 0.3]} castShadow receiveShadow>
        <boxGeometry args={[1.1, UP_Y, 0.6]} />
        <meshStandardMaterial color={C.plaster} roughness={0.9} />
      </mesh>
      <mesh
        position={[STAIR_X - 0.58, UP_Y / 2 + 0.55, bottomZ - (steps * run) / 2]}
        rotation={[Math.atan2(UP_Y, steps * run), 0, 0]}
      >
        <boxGeometry args={[0.05, 0.05, Math.hypot(UP_Y, steps * run)]} />
        <meshStandardMaterial color={C.gold} metalness={0.6} roughness={0.35} />
      </mesh>
      <Label3D position={[STAIR_X, 1.0, bottomZ + 0.6]} center zIndexRange={[20, 0]}>
        <span className={`t3-room-label ${showLabel ? '' : 'is-hidden'}`}>Stairs · upper floor</span>
      </Label3D>
    </group>
  );
}

/** A furnished table on the upper floor (private dining, not part of bookings). */
function DecorTable({ x, z, kind }: { x: number; z: number; kind: 'round' | 'square' | 'long' }) {
  const seats: Seat[] =
    kind === 'long'
      ? [-1.65, -0.55, 0.55, 1.65].flatMap((sx) => [
          { x: sx, z: -0.95, rotY: 0 },
          { x: sx, z: 0.95, rotY: Math.PI },
        ])
      : seatsFor({ shape: kind === 'round' ? 'round' : 'square' } as Table);
  const top: Vec3 = kind === 'long' ? [4.4, 0.06, 1.1] : kind === 'square' ? [1.3, 0.06, 1.3] : [1.32, 0.06, 1.32];
  return (
    <group position={[x, 0, z]}>
      {kind === 'round' ? (
        <mesh position={[0, TOP_Y, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.66, 0.66, 0.06, 40]} />
          <meshStandardMaterial color="#f7f2e8" roughness={0.5} />
        </mesh>
      ) : (
        <mesh position={[0, TOP_Y, 0]} castShadow receiveShadow>
          <boxGeometry args={top} />
          <meshStandardMaterial color="#f7f2e8" roughness={0.5} />
        </mesh>
      )}
      <mesh position={[0, 0.37, 0]} castShadow>
        <boxGeometry args={[kind === 'long' ? 3.4 : 0.12, 0.72, 0.12]} />
        <meshStandardMaterial color={C.wood} />
      </mesh>
      <mesh position={[0, TOP_Y + 0.08, 0]}>
        <cylinderGeometry args={[0.045, 0.045, 0.1, 10]} />
        <meshStandardMaterial color="#fff4dc" emissive="#ffc46b" emissiveIntensity={0.9} />
      </mesh>
      {seats.map((s, i) => (
        <group key={i}>
          <Chair seat={s} color={CHAIR_COLORS[i % 2]} />
          <PlaceSetting seat={s} booth={kind === 'long'} food={null} />
        </group>
      ))}
    </group>
  );
}

/**
 * First floor under string lights, with a glass balustrade. Until the restaurant
 * has real upper-floor tables, it is furnished as a private dining room (`decor`).
 */
function UpperFloor({ decor }: { decor: boolean }) {
  const planks = useCanvasTexture(512, drawPlanks, [3, 2.2]);
  const frontZ = HALF_D + WALL_T / 2;
  const leftX = -HALF_W - WALL_T / 2;
  return (
    <group position={[0, UP_Y, 0]}>
      {/* Solid slab: also stops clicks reaching the tables below */}
      <mesh position={[0, -0.13, 0]} castShadow receiveShadow onClick={(e) => e.stopPropagation()}>
        <boxGeometry args={[ROOM_W + WALL_T * 2, 0.26, ROOM_D + WALL_T * 2]} />
        <meshStandardMaterial color={C.slab} roughness={0.9} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]} receiveShadow>
        <planeGeometry args={[ROOM_W, ROOM_D]} />
        <meshStandardMaterial map={planks} color="#efe3cf" roughness={0.8} />
      </mesh>
      <Wall x0={-HALF_W - WALL_T} z0={-HALF_D - WALL_T / 2} x1={HALF_W + WALL_T} z1={-HALF_D - WALL_T / 2} h={1.7} />
      <Wall x0={leftX} z0={-HALF_D} x1={leftX} z1={1.1} h={1.7} />
      <Wall x0={leftX} z0={2.3} x1={leftX} z1={HALF_D} h={1.7} />
      <Wall x0={HALF_W + WALL_T / 2} z0={-HALF_D} x1={HALF_W + WALL_T / 2} z1={HALF_D} h={1.7} />
      {/* Glass balustrade along the front */}
      <mesh position={[0, 0.5, frontZ]}>
        <boxGeometry args={[ROOM_W + WALL_T * 2, 1.0, 0.04]} />
        <meshStandardMaterial color="#bfd9e3" transparent opacity={0.22} roughness={0.05} depthWrite={false} />
      </mesh>
      <mesh position={[0, 1.02, frontZ]}>
        <boxGeometry args={[ROOM_W + WALL_T * 2, 0.05, 0.08]} />
        <meshStandardMaterial color={C.gold} metalness={0.6} roughness={0.35} />
      </mesh>

      {decor && (
        <>
          <DecorTable x={-3.4} z={-2.7} kind="long" />
          <DecorTable x={2.2} z={-3.5} kind="round" />
          <DecorTable x={5.0} z={-3.5} kind="round" />
          <DecorTable x={3.6} z={0.9} kind="square" />
          <DecorTable x={-3.4} z={1.6} kind="square" />
        </>
      )}
      {/* Lounge corner */}
      <group position={[3.4, 0, 4.2]}>
        <mesh position={[0, 0.25, 0]} castShadow receiveShadow>
          <boxGeometry args={[2.8, 0.5, 0.9]} />
          <meshStandardMaterial color={C.velvet} roughness={0.85} />
        </mesh>
        <mesh position={[0, 0.62, -0.38]} castShadow>
          <boxGeometry args={[2.8, 0.75, 0.16]} />
          <meshStandardMaterial color={C.velvet} roughness={0.85} />
        </mesh>
        <mesh position={[0, 0.22, 1.0]} castShadow receiveShadow>
          <cylinderGeometry args={[0.45, 0.45, 0.44, 32]} />
          <meshStandardMaterial color={C.gold} metalness={0.5} roughness={0.35} />
        </mesh>
      </group>
      <Plant x={-7.3} z={-5.1} />
      <Plant x={7.3} z={-5.1} />
      <Plant x={-7.3} z={5.1} scale={0.85} />
      {/* String lights */}
      {[-2.2, 1.0, 4.0].map((lz) =>
        Array.from({ length: 19 }, (_, i) => (
          <mesh key={`${lz}:${i}`} position={[-7.2 + i * 0.8, 2.05 - Math.sin((i / 18) * Math.PI) * 0.35, lz]}>
            <sphereGeometry args={[0.055, 8, 8]} />
            <meshStandardMaterial color="#fff2d6" emissive="#ffd28a" emissiveIntensity={2} />
          </mesh>
        )),
      )}
      <pointLight position={[-2, 1.9, 0]} intensity={8} distance={9} color="#ffd28a" />
      <pointLight position={[3, 1.9, 0]} intensity={8} distance={9} color="#ffd28a" />
      <Label3D position={[0, 2.5, 0]} center zIndexRange={[20, 0]}>
        <span className="t3-room-label">
          {decor ? 'Upper floor · no tables available' : 'Upper floor · bookable dining'}
        </span>
      </Label3D>
    </group>
  );
}

function Building({ upper }: { upper: boolean }) {
  const planks = useCanvasTexture(512, drawPlanks, [3, 2.2]);
  const kitchenTiles = useCanvasTexture(256, drawKitchenTiles, [1.8, 3.6]);
  const restroomTiles = useCanvasTexture(256, drawRestroomTiles, [1.8, 2.1]);
  const frontZ = HALF_D + WALL_T / 2;
  const partitionX = HALF_W + WALL_T / 2;
  const storefront: [number, number][] = [
    [-HALF_W - WALL_T, DOOR_X0],
    [DOOR_X1, BOH_X0],
  ];
  const plinth = { x0: STAIR_X - 1.0, x1: BOH_X1 + 0.5, z0: -HALF_D - 0.5, z1: HALF_D + 2.2 };

  return (
    <group>
      {/* Ground and the slab the model sits on */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[LOOK_AT.x, -0.351, LOOK_AT.z]} receiveShadow>
        <planeGeometry args={[160, 160]} />
        <meshStandardMaterial color={C.night} roughness={1} />
      </mesh>
      <mesh
        position={[(plinth.x0 + plinth.x1) / 2, -0.175, (plinth.z0 + plinth.z1) / 2]}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[plinth.x1 - plinth.x0, 0.35, plinth.z1 - plinth.z0]} />
        <meshStandardMaterial color={C.slab} roughness={0.9} />
      </mesh>

      {/* Floors: oak in the dining room, tiles in the back of house */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]} receiveShadow>
        <planeGeometry args={[ROOM_W, ROOM_D]} />
        <meshStandardMaterial map={planks} roughness={0.8} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[BOH_MID, 0.002, (-HALF_D + KITCHEN_END_Z) / 2]} receiveShadow>
        <planeGeometry args={[BOH_X1 - BOH_X0, KITCHEN_END_Z + HALF_D]} />
        <meshStandardMaterial map={kitchenTiles} roughness={0.6} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[BOH_MID, 0.002, (KITCHEN_END_Z + HALF_D) / 2]} receiveShadow>
        <planeGeometry args={[BOH_X1 - BOH_X0, HALF_D - KITCHEN_END_Z]} />
        <meshStandardMaterial map={restroomTiles} roughness={0.5} />
      </mesh>

      {/* Outer walls (back, left, right) */}
      <Wall x0={-HALF_W - WALL_T} z0={-HALF_D - WALL_T / 2} x1={BOH_X1 + WALL_T} z1={-HALF_D - WALL_T / 2} />
      <Wall x0={-HALF_W - WALL_T / 2} z0={-HALF_D} x1={-HALF_W - WALL_T / 2} z1={HALF_D} />
      <Wall x0={BOH_X1 + WALL_T / 2} z0={-HALF_D} x1={BOH_X1 + WALL_T / 2} z1={HALF_D} />

      {/* Low partition to the back of house, with kitchen and restroom doorways */}
      {[
        [-HALF_D, 0.2],
        [1.4, 2.3],
        [3.1, 4.5],
        [5.3, HALF_D],
      ].map(([a, b]) => (
        <Wall key={a} x0={partitionX} z0={a} x1={partitionX} z1={b} h={PART_H} />
      ))}
      <Wall x0={BOH_X0} z0={KITCHEN_END_Z} x1={BOH_X1} z1={KITCHEN_END_Z} h={PART_H} />
      <Wall x0={BOH_X0} z0={REST_SPLIT_Z} x1={BOH_X1} z1={REST_SPLIT_Z} h={PART_H} />

      {/* Glass storefront with the front door gap */}
      {storefront.map(([a, b]) => {
        const len = b - a;
        const cx = (a + b) / 2;
        const bays = Math.max(1, Math.round(len / 1.6));
        return (
          <group key={a}>
            <Wall x0={a} z0={frontZ} x1={b} z1={frontZ} h={FRONT_H} />
            <mesh position={[cx, FRONT_H + 0.38, frontZ]}>
              <boxGeometry args={[len, 0.72, 0.03]} />
              <meshStandardMaterial color="#bfd9e3" transparent opacity={0.18} roughness={0.05} depthWrite={false} />
            </mesh>
            <mesh position={[cx, FRONT_H + 0.76, frontZ]}>
              <boxGeometry args={[len, 0.04, 0.07]} />
              <meshStandardMaterial color={C.ink} />
            </mesh>
            {Array.from({ length: bays + 1 }, (_, i) => (
              <mesh key={i} position={[a + (len * i) / bays, FRONT_H + 0.38, frontZ]}>
                <boxGeometry args={[0.04, 0.72, 0.06]} />
                <meshStandardMaterial color={C.ink} />
              </mesh>
            ))}
          </group>
        );
      })}
      <Wall x0={BOH_X0 - WALL_T} z0={frontZ} x1={BOH_X1 + WALL_T} z1={frontZ} h={FRONT_H} />

      {/* Back-wall windows */}
      {[-6.08, -3.68, -1.28, 1.44].map((wx) => (
        <group key={wx} position={[wx, 1.15, -HALF_D]}>
          <mesh position={[0, 0, 0.006]}>
            <planeGeometry args={[1.9, 1.06]} />
            <meshStandardMaterial color={C.ink} />
          </mesh>
          <mesh position={[0, 0, 0.012]}>
            <planeGeometry args={[1.78, 0.94]} />
            <meshStandardMaterial color="#2c4258" emissive="#36597a" emissiveIntensity={0.55} roughness={0.15} />
          </mesh>
          <mesh position={[0, 0, 0.018]}>
            <planeGeometry args={[0.04, 0.94]} />
            <meshStandardMaterial color={C.ink} />
          </mesh>
        </group>
      ))}

      {/* Art on the left wall */}
      {[
        { z: -3.7, color: C.gold },
        { z: 0.1, color: C.slate },
        { z: 3.8, color: C.terracotta },
      ].map((art) => (
        <group key={art.z} position={[-HALF_W, 1.3, art.z]} rotation={[0, Math.PI / 2, 0]}>
          <mesh position={[0, 0, 0.006]}>
            <planeGeometry args={[1.0, 0.76]} />
            <meshStandardMaterial color={C.ink} />
          </mesh>
          <mesh position={[0, 0, 0.012]}>
            <planeGeometry args={[0.86, 0.62]} />
            <meshStandardMaterial color={art.color} roughness={0.9} />
          </mesh>
        </group>
      ))}

      <Bar />
      <Kitchen />
      <Restrooms />

      {/* Host stand, host and entrance mat */}
      <group position={[(HOST_STAND.x0 + HOST_STAND.x1) / 2, 0, (HOST_STAND.z0 + HOST_STAND.z1) / 2]}>
        <mesh position={[0, 0.55, 0]} castShadow receiveShadow>
          <boxGeometry args={[HOST_STAND.x1 - HOST_STAND.x0, 1.1, HOST_STAND.z1 - HOST_STAND.z0]} />
          <meshStandardMaterial color={C.walnut} roughness={0.7} />
        </mesh>
        <mesh position={[0, 1.12, 0]}>
          <boxGeometry args={[0.36, 0.02, 0.26]} />
          <meshStandardMaterial color="#1b1e20" emissive={C.gold} emissiveIntensity={0.35} />
        </mesh>
      </group>
      <Person position={[7.2, 0, 5.15]} rotY={Math.PI} shirt={C.ink} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[ENTRANCE.x, 0.006, HALF_D - 0.45]} receiveShadow>
        <planeGeometry args={[1.5, 0.8]} />
        <meshStandardMaterial color={C.ink} roughness={1} />
      </mesh>

      {PLANTS.map((p) => (
        <Plant key={`${p.x}:${p.z}`} x={p.x} z={p.z} />
      ))}
      <Plant x={7.7} z={5.45} scale={0.85} />
      <Plant x={DOOR_X0 - 0.45} z={HALF_D + 0.75} scale={0.8} />
      <Plant x={DOOR_X1 + 0.45} z={HALF_D + 0.75} scale={0.8} />
      {[-6.4, -3.6, -0.8, 2.0].map((px) => (
        <Planter key={px} x={px} z={HALF_D + 0.85} />
      ))}

      <Label3D position={[BOH_MID, 1.9, -2.2]} center zIndexRange={[20, 0]}>
        <span className="t3-room-label">Kitchen</span>
      </Label3D>
      <Label3D position={[BOH_MID, 1.7, (KITCHEN_END_Z + HALF_D) / 2]} center zIndexRange={[20, 0]}>
        <span className="t3-room-label">Restrooms</span>
      </Label3D>
      <Label3D position={[6.3, 2.95, -1.4]} center zIndexRange={[20, 0]}>
        <span className={`t3-room-label ${upper ? 'is-hidden' : ''}`}>Bar</span>
      </Label3D>
      <Staircase showLabel={!upper} />
      <Label3D position={[ENTRANCE.x, 0.1, HALF_D + 1.45]} center zIndexRange={[20, 0]}>
        <span className="t3-room-label">Entrance</span>
      </Label3D>
    </group>
  );
}

function Chair({ seat, color }: { seat: Seat; color: string }) {
  return (
    <group position={[seat.x, 0, seat.z]} rotation={[0, seat.rotY, 0]}>
      {LEGS.map(([lx, lz], i) => (
        <mesh key={i} position={[lx * 0.17, 0.21, lz * 0.16]} castShadow>
          <cylinderGeometry args={[0.018, 0.014, 0.42, 8]} />
          <meshStandardMaterial color={C.wood} roughness={0.55} />
        </mesh>
      ))}
      <RoundedBox args={[0.44, 0.07, 0.42]} radius={0.03} smoothness={3} position={[0, 0.45, 0]} castShadow receiveShadow>
        <meshStandardMaterial color={color} roughness={0.85} />
      </RoundedBox>
      <RoundedBox args={[0.42, 0.42, 0.05]} radius={0.02} smoothness={3} position={[0, 0.72, -0.19]} rotation={[-0.08, 0, 0]} castShadow>
        <meshStandardMaterial color={color} roughness={0.85} />
      </RoundedBox>
    </group>
  );
}

function BoothBenches() {
  return (
    <>
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[0, 0.21, s * 0.98]} castShadow receiveShadow>
            <boxGeometry args={[3.5, 0.42, 0.6]} />
            <meshStandardMaterial color={C.wood} roughness={0.8} />
          </mesh>
          <RoundedBox args={[3.42, 0.12, 0.52]} radius={0.05} smoothness={3} position={[0, 0.47, s * 0.96]} castShadow receiveShadow>
            <meshStandardMaterial color={C.velvet} roughness={0.9} />
          </RoundedBox>
          <RoundedBox args={[3.5, 0.82, 0.2]} radius={0.07} smoothness={3} position={[0, 0.86, s * 1.26]} castShadow>
            <meshStandardMaterial color={C.velvet} roughness={0.9} />
          </RoundedBox>
          <mesh position={[0, 1.28, s * 1.26]}>
            <boxGeometry args={[3.52, 0.03, 0.2]} />
            <meshStandardMaterial color={C.gold} metalness={0.6} roughness={0.35} />
          </mesh>
        </group>
      ))}
    </>
  );
}

function Guest({ seat, index }: { seat: Seat; index: number }) {
  return (
    <group position={[seat.x, 0, seat.z]} rotation={[0, seat.rotY, 0]}>
      <mesh position={[0, 0.84, 0.02]} castShadow>
        <capsuleGeometry args={[0.17, 0.3, 4, 12]} />
        <meshStandardMaterial color={CLOTHES[index % CLOTHES.length]} roughness={0.85} />
      </mesh>
      <mesh position={[0, 1.24, 0.04]} castShadow>
        <sphereGeometry args={[0.13, 16, 16]} />
        <meshStandardMaterial color={SKIN[index % SKIN.length]} roughness={0.7} />
      </mesh>
    </group>
  );
}

/** Plate and glass in front of a seat; `food` when someone is eating there. */
function PlaceSetting({ seat, booth, food }: { seat: Seat; booth: boolean; food: string | null }) {
  const onLongSide = Math.abs(seat.z) > Math.abs(seat.x);
  const glass: Vec3 = onLongSide ? [0.21, 0.06, 0] : [0, 0.06, 0.21];
  return (
    <group position={[booth ? seat.x : seat.x * 0.36, TOP_Y + 0.04, seat.z * 0.36]}>
      <mesh receiveShadow>
        <cylinderGeometry args={[0.15, 0.13, 0.015, 24]} />
        <meshStandardMaterial color="#fbfaf6" roughness={0.3} />
      </mesh>
      {food && (
        <mesh position={[0, 0.03, 0]} scale={[1, 0.45, 1]}>
          <sphereGeometry args={[0.08, 14, 10]} />
          <meshStandardMaterial color={food} roughness={0.8} />
        </mesh>
      )}
      <mesh position={glass}>
        <cylinderGeometry args={[0.035, 0.03, 0.12, 12]} />
        <meshStandardMaterial color="#dff0f2" transparent opacity={0.6} roughness={0.05} />
      </mesh>
    </group>
  );
}

function DiningTable({
  state,
  table,
  selected,
  onSelect,
  guestOption,
  showLabel = true,
  hideSeat = -1,
}: {
  state: AppState;
  table: Table;
  selected: boolean;
  onSelect: (id: string) => void;
  guestOption?: GuestOption;
  showLabel?: boolean;
  /** Seat the camera sits in for the seated view; its chair and diner are hidden. */
  hideSeat?: number;
}) {
  const p = tableWorld(table);
  const status: PhysicalStatus = guestOption
    ? guestOption.eligible
      ? 'ready'
      : 'occupied'
    : physicalStatus(state, table.id);
  const party = guestOption ? undefined : seatedPartyAt(state, table.id);
  const slot = guestOption ? { free: guestOption.eligible, label: guestOption.reason } : bookingWindow(state, table.id);
  const statusLabel = guestOption
    ? selected
      ? 'Selected'
      : guestOption.eligible
        ? 'Available'
        : 'Unavailable'
    : table.enabled === false ? 'Not bookable' : STATUS_LABEL[status];
  const seats = seatsFor(table);
  const Icon = STATUS_ICON[status];
  // Guest mode: gold = your pick, ivory = available, grey = taken.
  const ring = guestOption
    ? { color: selected ? GUEST_PICK : guestOption.eligible ? '#e3cf9f' : '#8a9098', opacity: 0.5 }
    : STATUS_RING[status];
  // Seated at this table: show the real tabletop, not the selection colour.
  const tableColor = hideSeat >= 0
    ? STATUS_TOP.ready
    : guestOption
    ? selected
      ? GUEST_PICK
      : guestOption.eligible
        ? '#f4efe6'
        : '#7d848c'
    : STATUS_TOP[status];
  const booth = table.shape === 'rect';
  const ringScaleX = booth ? 1.6 : 1;
  const ringInner = table.shape === 'round' ? 1.12 : booth ? 1.4 : 1.36;
  const seated = party ? party.partySize : 0;
  const blocked = guestOption ? !guestOption.eligible : false;

  const select = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (!blocked) onSelect(table.id);
  };
  const hover = (on: boolean) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = on ? (blocked ? 'not-allowed' : 'pointer') : '';
  };

  return (
    <group position={[p.x, 0, p.z]}>
      {/* Status halo on the floor; gold and wider when selected */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]} scale={[ringScaleX, 1, 1]}>
        <ringGeometry args={[ringInner, ringInner + (selected ? 0.3 : 0.14), 64]} />
        <meshBasicMaterial
          color={selected ? (guestOption ? GUEST_PICK : C.gold) : ring.color}
          transparent
          opacity={selected ? 0.95 : ring.opacity}
          depthWrite={false}
        />
      </mesh>

      <group onClick={select} onPointerOver={hover(true)} onPointerOut={hover(false)}>
        {table.shape === 'round' && (
          <>
            <mesh position={[0, TOP_Y, 0]} castShadow receiveShadow>
              <cylinderGeometry args={[0.66, 0.66, 0.06, 40]} />
              <meshStandardMaterial color={tableColor} roughness={0.5} />
            </mesh>
            <mesh position={[0, 0.37, 0]} castShadow>
              <cylinderGeometry args={[0.06, 0.08, 0.72, 12]} />
              <meshStandardMaterial color={C.wood} />
            </mesh>
            <mesh position={[0, 0.02, 0]} receiveShadow>
              <cylinderGeometry args={[0.32, 0.34, 0.04, 24]} />
              <meshStandardMaterial color={C.wood} />
            </mesh>
          </>
        )}
        {table.shape === 'square' && (
          <>
            <mesh position={[0, TOP_Y, 0]} castShadow receiveShadow>
              <boxGeometry args={[1.3, 0.06, 1.3]} />
              <meshStandardMaterial color={tableColor} roughness={0.5} />
            </mesh>
            {LEGS.map(([lx, lz], i) => (
              <mesh key={i} position={[lx * 0.55, 0.37, lz * 0.55]} castShadow>
                <boxGeometry args={[0.06, 0.74, 0.06]} />
                <meshStandardMaterial color={C.wood} />
              </mesh>
            ))}
          </>
        )}
        {booth && (
          <>
            <mesh position={[0, TOP_Y, 0]} castShadow receiveShadow>
              <boxGeometry args={[3.2, 0.06, 1.04]} />
              <meshStandardMaterial color={tableColor} roughness={0.5} />
            </mesh>
            {[-1.05, 1.05].map((lx) => (
              <mesh key={lx} position={[lx, 0.37, 0]} castShadow>
                <cylinderGeometry args={[0.07, 0.09, 0.72, 12]} />
                <meshStandardMaterial color={C.wood} />
              </mesh>
            ))}
            <BoothBenches />
          </>
        )}

        {/* Candle */}
        <mesh position={[0, TOP_Y + 0.08, 0]}>
          <cylinderGeometry args={[0.045, 0.045, 0.1, 10]} />
          <meshStandardMaterial color="#fff4dc" emissive="#ffc46b" emissiveIntensity={status === 'occupied' ? 1.8 : 0.5} />
        </mesh>

        {!booth &&
          seats.map((s, i) => (i === hideSeat ? null : <Chair key={i} seat={s} color={CHAIR_COLORS[i % 2]} />))}

        {/* Laid tables when ready or in use; cleared while cleaning */}
        {status !== 'cleaning' &&
          seats.map((s, i) => (
            <PlaceSetting key={`p${i}`} seat={s} booth={booth} food={i < seated ? FOOD[i % FOOD.length] : null} />
          ))}
        {party &&
          seats
            .slice(0, party.partySize)
            .map((s, i) => (i === hideSeat ? null : <Guest key={`g${i}`} seat={s} index={i + table.capacity} />))}
      </group>

      <Label3D position={[0, 1.7, 0]} center zIndexRange={[30, 0]}>
        <div className={`t3-anchor ${showLabel ? '' : 'is-hidden'}`}>
          <button
            type="button"
            className={`t3-label t3-${status} ${selected ? 'is-selected' : ''}`}
            onClick={() => onSelect(table.id)}
            disabled={blocked}
            aria-pressed={selected}
            aria-label={`Table ${table.id}, seats ${table.capacity}, ${statusLabel}. Bookings: ${slot.label}.`}
          >
            <span className="t3-id">{table.id}</span>
            <span className="t3-cap">
              <Users size={11} aria-hidden="true" /> {table.capacity}
            </span>
            <span className="t3-status">
              <Icon size={11} aria-hidden="true" /> {statusLabel}
            </span>
          </button>
          {!guestOption && (
            <span className={`t3-tag ${slot.free ? '' : 'is-held'}`} aria-hidden="true">
              {slot.label}
            </span>
          )}
        </div>
      </Label3D>
    </group>
  );
}

interface Viewpoint {
  seat: number;
  eye: THREE.Vector3;
  dir: THREE.Vector3;
}

/**
 * Camera pose for one chair at this table. With no seat index, picks the chair
 * that faces most into the room.
 */
function seatViewpoint(table: Table, seatIndex?: number): Viewpoint {
  const c = tableWorld(table);
  const base = table.floor === 'upper' ? UP_Y : 0;
  const poses = seatsFor(table).map((s, i) => {
    const sx = c.x + s.x;
    const sz = c.z + s.z;
    const toTable = new THREE.Vector2(-s.x, -s.z).normalize();
    const toRoom = new THREE.Vector2(LOOK_AT.x - sx, LOOK_AT.z - sz).normalize();
    return {
      seat: i,
      score: toTable.dot(toRoom),
      // Sit back in the chair so the table and the chair opposite fit in the frame.
      eye: new THREE.Vector3(sx - toTable.x * 0.3, base + EYE_Y, sz - toTable.y * 0.3),
      dir: new THREE.Vector3(toTable.x, 0, toTable.y),
    };
  });
  if (poses.length === 0) return { seat: 0, eye: new THREE.Vector3(c.x, base + EYE_Y, c.z + 1.4), dir: new THREE.Vector3(0, 0, -1) };
  if (seatIndex !== undefined && poses[seatIndex]) return poses[seatIndex];
  return poses.reduce((best, p) => (p.score > best.score ? p : best), poses[0]);
}

/** Puts the camera in the chosen chair and looks slowly around the room. */
function SeatCam({ view }: { view: Viewpoint }) {
  const look = useMemo(() => new THREE.Vector3(), []);
  const camera = useThree((s) => s.camera);
  // A wider lens while seated, closer to what a person actually sees.
  useEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return;
    const previous = { fov: camera.fov, near: camera.near };
    camera.fov = 62;
    // Seated, the table edge is very close: don't clip it.
    camera.near = 0.05;
    camera.updateProjectionMatrix();
    return () => {
      camera.fov = previous.fov;
      camera.near = previous.near;
      camera.updateProjectionMatrix();
    };
  }, [camera]);
  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.05);
    // Glide into the chair, then hold still like a real seated view.
    camera.position.lerp(view.eye, 1 - Math.exp(-dt * 3));
    // Look across the table at the chair opposite (chair-back height); the room shows behind it.
    look.set(view.eye.x + view.dir.x * 2.6, view.eye.y - EYE_Y + 0.7, view.eye.z + view.dir.z * 2.6);
    camera.lookAt(look);
  });
  return null;
}

/** Walking route from the front door to the selected table, marked on the floor like wayfinding tape. */
function RoutePath({ route, color }: { route: Route; color: string }) {
  const points = useMemo(() => route.points.map((p) => new THREE.Vector3(p.x, 0.02, p.z)), [route]);
  const start = points[0];
  const end = points[points.length - 1];
  return (
    <group>
      <Line points={points} color={C.gold} lineWidth={9} transparent opacity={0.28} depthWrite={false} />
      <Line points={points} color={color} lineWidth={2.5} dashed dashSize={0.3} gapSize={0.22} transparent opacity={0.85} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[start.x, 0.015, start.z]}>
        <circleGeometry args={[0.16, 32]} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[end.x, 0.015, end.z]}>
        <ringGeometry args={[0.1, 0.17, 40]} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      <Label3D position={[start.x, 0.3, start.z + 0.15]} center zIndexRange={[25, 0]}>
        <span className="t3-start">Start · entrance</span>
      </Label3D>
    </group>
  );
}

/** Soft studio reflections so materials shade like real surfaces (no network: built procedurally). */
function StudioEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.6;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

/** Frames the whole building, then pans slowly like a walk-through reel. */
function CameraRig({ active, focusY, homeKey }: { active: boolean; focusY: number; homeKey: number }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  // Narrow screens need the camera further back to keep the building in frame.
  const fit = Math.max(1, 1.6 / (size.width / Math.max(1, size.height)));
  const t = useRef(0);
  const target = useMemo(() => new THREE.Vector3(), []);
  const focus = useMemo(() => new THREE.Vector3(LOOK_AT.x, focusY, LOOK_AT.z), [focusY]);

  // Overview pose: on mount, on resize, when the floor changes and when leaving the seated view.
  useEffect(() => {
    camera.position.set(focus.x, focus.y + CAM_HEIGHT * fit, focus.z + CAM_RADIUS * fit);
    camera.lookAt(focus);
  }, [camera, fit, focus, homeKey]);

  useFrame(({ camera: cam }, delta) => {
    if (!active) return;
    const dt = Math.min(delta, 0.05);
    t.current += dt;
    const az = Math.sin(t.current * 0.09) * 0.4;
    const radius = (CAM_RADIUS + Math.sin(t.current * 0.05) * 0.6) * fit;
    const height = (CAM_HEIGHT + Math.sin(t.current * 0.04) * 0.4) * fit;
    target.set(focus.x + Math.sin(az) * radius, focus.y + height, focus.z + Math.cos(az) * radius);
    cam.position.lerp(target, 1 - Math.exp(-dt * 2.5));
    cam.lookAt(focus);
  });
  return null;
}

function Lights() {
  const sun = useRef<THREE.DirectionalLight>(null);
  useEffect(() => {
    const l = sun.current;
    if (!l) return;
    l.target.position.set(LOOK_AT.x, 0, LOOK_AT.z);
    l.target.updateMatrixWorld();
    l.shadow.mapSize.set(2048, 2048);
    l.shadow.bias = -0.0004;
    l.shadow.normalBias = 0.02;
    const cam = l.shadow.camera;
    cam.left = -15;
    cam.right = 15;
    cam.top = 12;
    cam.bottom = -12;
    cam.near = 1;
    cam.far = 60;
    cam.updateProjectionMatrix();
  }, []);
  return (
    <>
      <hemisphereLight args={['#fff7ea', '#3a3328', 0.45]} />
      <directionalLight
        ref={sun}
        position={[LOOK_AT.x - 7, 20, LOOK_AT.z + 9]}
        intensity={2.0}
        color="#fff1dc"
        castShadow
      />
      <pointLight position={[6.05, 1.8, -1.4]} intensity={6} distance={5} color="#ffc677" />
    </>
  );
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function FloorPlan3D({
  state,
  selectedId,
  onSelect,
  guestAvailability,
  activeFloor,
  onFloorChange,
}: {
  state: AppState;
  selectedId: string | null;
  onSelect: (id: string) => void;
  guestAvailability?: Record<string, GuestOption>;
  activeFloor?: 'ground' | 'upper';
  onFloorChange?: (floor: 'ground' | 'upper') => void;
}) {
  const reduced = useMemo(prefersReducedMotion, []);
  const [touring, setTouring] = useState(() => !reduced);
  const [internalFloor, setInternalFloor] = useState<'ground' | 'upper'>('ground');
  const floor = activeFloor ?? internalFloor;
  const setFloor = (value: 'ground' | 'upper') => { setInternalFloor(value);onFloorChange?.(value); };
  const [seatView, setSeatView] = useState(false);
  /** Which chair the seated view uses; undefined = the chair facing most into the room. */
  const [seatIndex, setSeatIndex] = useState<number | undefined>(undefined);
  const [homeKey, setHomeKey] = useState(0);
  const down = useRef<{ x: number; y: number } | null>(null);
  const selected = selectedId ? state.tables.find((t) => t.id === selectedId) : undefined;
  const groundTables = state.tables.filter((t) => t.floor !== 'upper');
  const upperTables = state.tables.filter((t) => t.floor === 'upper');
  const selectedFloor = selected?.floor === 'upper' ? 'upper' : 'ground';
  const route = selected && floor === 'ground' && selectedFloor === 'ground' ? routeTo(groundTables, selected.id) : null;
  const seated = seatView && !!selected && floor === selectedFloor;

  // Picking a table shows the floor it is on.
  const selectedKey = selected ? `${selected.id}:${selectedFloor}` : '';
  useEffect(() => {
    setSeatIndex(undefined);
    if (selectedKey) setFloor(selectedKey.endsWith(':upper') ? 'upper' : 'ground');
  }, [selectedKey]);
  const viewpoint = useMemo(
    () => (seated && selected ? seatViewpoint(selected, seatIndex) : null),
    [seated, selected, seatIndex],
  );
  const seatCount = selected ? seatsFor(selected).length : 0;

  // Coming out of the seated view (button, new floor or no table) returns to the overview.
  const wasSeated = useRef(false);
  useEffect(() => {
    if (wasSeated.current && !seated) setHomeKey((k) => k + 1);
    wasSeated.current = seated;
  }, [seated]);

  useEffect(() => () => {
    document.body.style.cursor = '';
  }, []);

  return (
    <div
      className={`t3-stage ${seated ? 'is-seated' : ''}`}
      onPointerDownCapture={(e) => {
        down.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMoveCapture={(e) => {
        // A real drag (not a click) hands the camera to the user.
        if (down.current && e.buttons && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) > 6) {
          setTouring(false);
        }
      }}
      onPointerUpCapture={() => {
        down.current = null;
      }}
      onWheelCapture={() => setTouring(false)}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [LOOK_AT.x, CAM_HEIGHT, LOOK_AT.z + CAM_RADIUS], fov: 34, near: 0.5, far: 220 }}
        onPointerMissed={() => {
          document.body.style.cursor = '';
        }}
      >
        <color attach="background" args={[C.night]} />
        <StudioEnvironment />
        <Lights />
        <Building upper={floor === 'upper'} />
        {floor === 'upper' && <UpperFloor decor={false} />}
        {groundTables.map((t) => (
          <DiningTable
            key={t.id}
            state={state}
            table={t}
            selected={selectedId === t.id}
            onSelect={onSelect}
            guestOption={guestAvailability?.[t.id]}
            showLabel={floor === 'ground'}
            hideSeat={viewpoint && selected?.id === t.id ? viewpoint.seat : -1}
          />
        ))}
        {floor === 'upper' && (
          <group position={[0, UP_Y, 0]}>
            {upperTables.map((t) => (
              <DiningTable
                key={t.id}
                state={state}
                table={t}
                selected={selectedId === t.id}
                onSelect={onSelect}
                guestOption={guestAvailability?.[t.id]}
                hideSeat={viewpoint && selected?.id === t.id ? viewpoint.seat : -1}
              />
            ))}
          </group>
        )}
        {route && selected && !seated && (
          <RoutePath key={selected.id} route={route} color={C.ink} />
        )}
        {viewpoint ? (
          <SeatCam view={viewpoint} />
        ) : (
          <>
            <CameraRig active={touring} focusY={floor === 'upper' ? UP_Y : 0} homeKey={homeKey} />
            <OrbitControls
              makeDefault
              target={[LOOK_AT.x, floor === 'upper' ? UP_Y : 0, LOOK_AT.z]}
              enablePan={false}
              minDistance={7}
              maxDistance={56}
              minPolarAngle={0.25}
              maxPolarAngle={1.2}
            />
          </>
        )}
      </Canvas>
      <div className="t3-hud">
        {selected && route && !seated && (
          <span className="t3-route-chip">
            <Navigation size={13} aria-hidden="true" /> {selected.id} · about {formatMetres(route.distance)} from the door
          </span>
        )}
        <div className="t3-floors" role="group" aria-label="Floor">
          <button
            type="button"
            className="t3-hud-btn"
            aria-pressed={floor === 'ground'}
            onClick={() => setFloor('ground')}
          >
            <Layers size={14} aria-hidden="true" /> Ground
          </button>
          <button type="button" className="t3-hud-btn" aria-pressed={floor === 'upper'} onClick={() => setFloor('upper')}>
            Upper
          </button>
        </div>
        {selected && floor === selectedFloor && (
          <button
            type="button"
            className="t3-hud-btn"
            aria-pressed={seatView}
            onClick={() => {
              setSeatIndex(undefined);
              setSeatView((v) => !v);
            }}
          >
            {seatView ? <X size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            {seatView ? 'Leave seat' : `View from ${selected.id}`}
          </button>
        )}
        {seated && viewpoint && seatCount > 1 && (
          <button
            type="button"
            className="t3-hud-btn"
            onClick={() => setSeatIndex((viewpoint.seat + 1) % seatCount)}
            aria-label={`Next seat at ${selected?.id}: seat ${((viewpoint.seat + 1) % seatCount) + 1} of ${seatCount}`}
          >
            <Users size={14} aria-hidden="true" /> Next seat ({viewpoint.seat + 1}/{seatCount})
          </button>
        )}
        {!seated && (
          <button type="button" className="t3-hud-btn" onClick={() => setTouring((v) => !v)} aria-pressed={touring}>
            {touring ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            {touring ? 'Pause tour' : 'Resume tour'}
          </button>
        )}
      </div>
      <p className="t3-hint">
        {seated
          ? `Seated at ${selected?.id}: this is the view a guest gets from this chair. Use Next seat to try the other chairs.`
          : floor === 'upper'
            ? upperTables.length
              ? 'Upper floor: select a table to reserve it. Access is via the outside staircase.'
              : 'No upper-floor tables are currently accepting bookings.'
            : 'Drag to look around · scroll to zoom · pick a table for the way from the door and the view from its seat'}
      </p>
    </div>
  );
}

/**
 * drei's Html mounts before r3f connects its pointer events, then re-targets and
 * re-creates its React root on the same node; under React 19 the deferred unmount
 * of the old root can throw "removeChild … not a child". Mounting labels only once
 * events are connected keeps the target stable from the first render.
 */
function Label3D(props: Parameters<typeof Html>[0]) {
  const connected = useThree((s) => s.events.connected);
  return connected ? <Html {...props} /> : null;
}
