import * as THREE from 'three';

const hdrBufferCache = new Map();

function readHeaderLine(bytes, state) {
  let line = '';
  while (state.pos < bytes.length) {
    const ch = bytes[state.pos++];
    if (ch === 10) break;
    if (ch !== 13) line += String.fromCharCode(ch);
  }
  return line;
}

function parseRadianceHdr(buffer) {
  const bytes = new Uint8Array(buffer);
  const state = { pos: 0 };
  const magic = readHeaderLine(bytes, state);
  if (!magic.startsWith('#?RADIANCE') && !magic.startsWith('#?RGBE')) {
    throw new Error(`Invalid Radiance HDR signature: ${magic}`);
  }

  let format = '';
  while (state.pos < bytes.length) {
    const line = readHeaderLine(bytes, state);
    if (line === '') break;
    if (line.startsWith('FORMAT=')) {
      format = line.slice(7).trim();
    }
  }
  if (format && format !== '32-bit_rle_rgbe' && format !== '32-bit_rle_xyze') {
    throw new Error(`Unsupported HDR format: ${format}`);
  }

  const resLine = readHeaderLine(bytes, state).trim();
  const resMatch = resLine.match(/^([+-][XY])\s+(\d+)\s+([+-][XY])\s+(\d+)$/);
  if (!resMatch) {
    throw new Error(`Invalid HDR resolution header: ${resLine}`);
  }

  const axisY = resMatch[1];
  const height = Number(resMatch[2]);
  const width = Number(resMatch[4]);
  const topDown = axisY === '-Y';

  const halfData = new Uint16Array(width * height * 4);
  const scanline = new Uint8Array(width * 4);
  const oneHalf = THREE.DataUtils.toHalfFloat(1.0);
  const zeroHalf = THREE.DataUtils.toHalfFloat(0.0);

  for (let y = 0; y < height; y++) {
    const b0 = bytes[state.pos++];
    const b1 = bytes[state.pos++];
    const b2 = bytes[state.pos++];
    const b3 = bytes[state.pos++];

    if (b0 === 2 && b1 === 2 && ((b2 << 8) | b3) === width && width >= 8 && width <= 32767) {
      // Adaptive RLE scanline per channel (R, G, B, E)
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < width) {
          const code = bytes[state.pos++];
          if (code > 128) {
            const count = code - 128;
            const val = bytes[state.pos++];
            for (let k = 0; k < count && x < width; k++) {
              scanline[x * 4 + c] = val;
              x++;
            }
          } else {
            const count = code;
            for (let k = 0; k < count && x < width; k++) {
              scanline[x * 4 + c] = bytes[state.pos++];
              x++;
            }
          }
        }
      }
    } else {
      // Uncompressed RGBE scanline
      scanline[0] = b0;
      scanline[1] = b1;
      scanline[2] = b2;
      scanline[3] = b3;
      for (let x = 1; x < width; x++) {
        scanline[x * 4 + 0] = bytes[state.pos++];
        scanline[x * 4 + 1] = bytes[state.pos++];
        scanline[x * 4 + 2] = bytes[state.pos++];
        scanline[x * 4 + 3] = bytes[state.pos++];
      }
    }

    const rowBase = y * width * 4;
    for (let x = 0; x < width; x++) {
      const si = x * 4;
      const di = rowBase + si;
      const e = scanline[si + 3];
      if (e > 0) {
        const scale = Math.pow(2, e - 136);
        const r = Math.min(32.0, scanline[si + 0] * scale);
        const g = Math.min(32.0, scanline[si + 1] * scale);
        const b = Math.min(32.0, scanline[si + 2] * scale);
        halfData[di + 0] = THREE.DataUtils.toHalfFloat(r);
        halfData[di + 1] = THREE.DataUtils.toHalfFloat(g);
        halfData[di + 2] = THREE.DataUtils.toHalfFloat(b);
      } else {
        halfData[di + 0] = zeroHalf;
        halfData[di + 1] = zeroHalf;
        halfData[di + 2] = zeroHalf;
      }
      halfData[di + 3] = oneHalf;
    }
  }

  const tex = new THREE.DataTexture(halfData, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.flipY = topDown;
  tex.needsUpdate = true;
  return tex;
}

export async function loadStudioHdrEnvironment(pmrem, url = '/textures/env/studio_small_1k.hdr') {
  if (!pmrem) return null;
  let promise = hdrBufferCache.get(url);
  if (!promise) {
    promise = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} loading HDRI ${url}`);
      return res.arrayBuffer();
    });
    hdrBufferCache.set(url, promise);
  }
  const buffer = await promise;
  const equirectTex = parseRadianceHdr(buffer);
  try {
    return pmrem.fromEquirectangular(equirectTex).texture;
  } finally {
    equirectTex.dispose();
  }
}

const COTANGENT_DETAIL_GLSL = /* glsl */ `
vec3 perturbDetailNormalCotangent( vec3 N, vec3 surfViewPos, vec2 uv, sampler2D detailMap, float scale ) {
  if ( scale <= 0.0001 ) return N;
  vec3 mapN = texture2D( detailMap, uv ).xyz * 2.0 - 1.0;
  mapN.xy *= scale;
  vec3 q0 = dFdx( surfViewPos );
  vec3 q1 = dFdy( surfViewPos );
  vec2 st0 = dFdx( uv );
  vec2 st1 = dFdy( uv );
  vec3 Nsurf = normalize( N );
  vec3 q1perp = cross( q1, Nsurf );
  vec3 q0perp = cross( Nsurf, q0 );
  vec3 T = q1perp * st0.x + q0perp * st1.x;
  vec3 B = q1perp * st0.y + q0perp * st1.y;
  float det = max( dot( T, T ), dot( B, B ) );
  float invmax = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
  return normalize( T * ( mapN.x * invmax ) + B * ( mapN.y * invmax ) + Nsurf * mapN.z );
}
`;

function hash2D(ix, iy, seed = 1337) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function periodicSmoothNoise(px, py, cells, seed) {
  const gx = px * cells;
  const gy = py * cells;
  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);
  const fx = gx - ix0;
  const fy = gy - iy0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const ix1 = (ix0 + 1) % cells;
  const iy1 = (iy0 + 1) % cells;
  const cx0 = ((ix0 % cells) + cells) % cells;
  const cy0 = ((iy0 % cells) + cells) % cells;

  const v00 = hash2D(cx0, cy0, seed);
  const v10 = hash2D(ix1, cy0, seed);
  const v01 = hash2D(cx0, iy1, seed);
  const v11 = hash2D(ix1, iy1, seed);
  const a = v00 + (v10 - v00) * ux;
  const b = v01 + (v11 - v01) * ux;
  return a + (b - a) * uy;
}

function packHeightfieldToNormalRGBA(heights, size, slopeStrength) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * slopeStrength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * slopeStrength;
      const len = Math.hypot(-dx, -dy, 1.0) || 1.0;
      const nx = (-dx / len) * 0.5 + 0.5;
      const ny = (-dy / len) * 0.5 + 0.5;
      const nz = (1.0 / len) * 0.5 + 0.5;
      const hVal = Math.max(0, Math.min(1, heights[y * size + x] * 0.5 + 0.5));
      const idx = (y * size + x) * 4;
      data[idx + 0] = Math.round(nx * 255);
      data[idx + 1] = Math.round(ny * 255);
      data[idx + 2] = Math.round(nz * 255);
      data[idx + 3] = Math.round(hVal * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function createRealisticSkinDetailNormalTexture() {
  const size = 512;
  const cells = 32;
  const h = new Float32Array(size * size);

  const seedX = new Float32Array(cells * cells);
  const seedY = new Float32Array(cells * cells);
  const hasPore = new Float32Array(cells * cells);
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const idx = cy * cells + cx;
      seedX[idx] = cx + 0.18 + hash2D(cx, cy, 101) * 0.64;
      seedY[idx] = cy + 0.18 + hash2D(cx, cy, 202) * 0.64;
      hasPore[idx] = hash2D(cx, cy, 303) < 0.34 ? 1.0 : 0.0;
    }
  }

  for (let y = 0; y < size; y++) {
    const py = y / size;
    const gy = py * cells;
    const cy0 = Math.floor(gy);
    for (let x = 0; x < size; x++) {
      const px = x / size;
      const gx = px * cells;
      const cx0 = Math.floor(gx);

      let f1 = 99.0;
      let f2 = 99.0;
      let poreFlag = 0.0;

      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const ncx = ((cx0 + ox) % cells + cells) % cells;
          const ncy = ((cy0 + oy) % cells + cells) % cells;
          const cIdx = ncy * cells + ncx;
          const dx = (cx0 + ox >= 0 && cx0 + ox < cells)
            ? (seedX[cIdx] - gx)
            : ((seedX[cIdx] - ncx) + (cx0 + ox) - gx);
          const dy = (cy0 + oy >= 0 && cy0 + oy < cells)
            ? (seedY[cIdx] - gy)
            : ((seedY[cIdx] - ncy) + (cy0 + oy) - gy);
          const d = Math.hypot(dx, dy);
          if (d < f1) {
            f2 = f1;
            f1 = d;
            poreFlag = hasPore[cIdx];
          } else if (d < f2) {
            f2 = d;
          }
        }
      }

      // Epidermal plateau + delicate sulci cutis furrow between cells + soft follicular pore pit
      const edgeDist = Math.max(0, f2 - f1);
      const furrow = 1.0 - Math.exp(-edgeDist * edgeDist * 68.0);
      const pore = poreFlag * Math.exp(-(f1 * f1) * 55.0) * 0.58;
      const microGrain = (periodicSmoothNoise(px, py, 96, 404) - 0.5) * 0.16;
      h[y * size + x] = (furrow * 0.42 - 0.18 - pore + microGrain);
    }
  }

  return packHeightfieldToNormalRGBA(h, size, 1.35);
}

const SSS_DIRECT_DIFFUSE_REPLACEMENT = /* glsl */ `
float rawNL_sss = dot( geometryNormal, directLight.direction );
float effSss = uSssIntensity * g_aaaSkinMask;
// Broad epidermal portrait wrap keeps Vietnamese faces soft & gentle even under raking side-window cloth lighting!
vec3 wrapW_sss = vec3( 0.66, 0.46, 0.34 ) * effSss;
vec3 wrappedNL_sss = clamp( ( vec3( rawNL_sss ) + wrapW_sss ) / ( vec3( 1.0 ) + wrapW_sss ), 0.0, 1.0 );
float termBand_sss = exp( - rawNL_sss * rawNL_sss * 8.5 ) * smoothstep( -0.60, 0.14, rawNL_sss );
float backRim_sss = pow( clamp( dot( geometryViewDir, -directLight.direction ), 0.0, 1.0 ), 3.0 ) * ( 1.0 - dotNL );
vec3 sssBleed = uSssColor * ( ( termBand_sss * 0.22 + backRim_sss * 0.14 ) * effSss );
vec3 skinIrradiance = ( mix( vec3( dotNL ), wrappedNL_sss, 0.80 * effSss ) + vec3( 0.075 * effSss ) + sssBleed ) * directLight.color;
reflectedLight.directDiffuse += skinIrradiance * BRDF_Lambert( material.diffuseColor );
`;

export function applyAAASkinShader(material, detailNormalTex) {
  if (!material) return material;
  if (material.userData?.aaaSkinUniforms) {
    material.userData.aaaSkinUniforms.uDetailNormalMap.value = detailNormalTex;
    return material;
  }

  material.defines = { ...(material.defines || {}), USE_UV: '' };
  const uniforms = {
    uSssIntensity: { value: 0.58 },
    uSssColor: { value: new THREE.Color(0.90, 0.22, 0.11) },
    uDetailNormalMap: { value: detailNormalTex },
    uDetailNormalScale: { value: 0.15 },
    uDetailUvScale: { value: 30.0 },
    uSkinToRoot: { value: new THREE.Matrix4() },
    uRootToSkin: { value: new THREE.Matrix4() },
    uCoverTop: { value: 0.0 },
    uCoverTopMinY: { value: 0.96 },
    uCoverBotMinY: { value: 99.0 },
    uCoverBotMaxY: { value: 0.985 },
    uCoverFull: { value: 0.0 },
    uBodyRetractMeters: { value: 0.0 }
  };
  material.userData.aaaSkinUniforms = uniforms;
  material.customProgramCacheKey = () => 'aaa-skin-sss-v3-nopoke';

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    const vertHeaderGlsl = /* glsl */ `
uniform mat4 uSkinToRoot;
uniform mat4 uRootToSkin;
uniform float uCoverTop;
uniform float uCoverTopMinY;
uniform float uCoverBotMinY;
uniform float uCoverBotMaxY;
uniform float uCoverFull;
uniform float uBodyRetractMeters;
`;

    const vertRetractGlsl = /* glsl */ `
#include <morphtarget_vertex>
if ( uBodyRetractMeters > 0.00005 ) {
  vec3 rPos_aaa = ( uSkinToRoot * vec4( transformed, 1.0 ) ).xyz;
  float ry_aaa = rPos_aaa.y;
  float absRx_aaa = abs( rPos_aaa.x );

  float topTorsoMask_aaa = 0.0;
  float topArmMask_aaa = 0.0;
  if ( uCoverTop > 0.5 ) {
    topTorsoMask_aaa = smoothstep( uCoverTopMinY - 0.012, uCoverTopMinY + 0.032, ry_aaa )
                     * ( 1.0 - smoothstep( 1.265, 1.315, ry_aaa ) )
                     * ( 1.0 - smoothstep( 0.155, 0.195, absRx_aaa ) );
    float armMinY_aaa = ( uCoverTop > 2.5 ) ? 0.995 : ( ( uCoverTop > 1.5 ) ? 1.215 : 1.305 );
    topArmMask_aaa = smoothstep( armMinY_aaa, armMinY_aaa + 0.045, ry_aaa )
                   * ( 1.0 - smoothstep( 1.385, 1.430, ry_aaa ) )
                   * smoothstep( 0.145, 0.175, absRx_aaa )
                   * ( ( ry_aaa > 1.05 ) ? 1.0 : ( 1.0 - smoothstep( 0.255, 0.295, absRx_aaa ) ) );
  }

  float botMask_aaa = 0.0;
  if ( uCoverBotMinY < 10.0 ) {
    float handExclude_aaa = ( ry_aaa > 0.68 ) ? ( 1.0 - smoothstep( 0.172, 0.198, absRx_aaa ) ) : 1.0;
    botMask_aaa = smoothstep( uCoverBotMinY + 0.008, uCoverBotMinY + 0.055, ry_aaa )
                * ( 1.0 - smoothstep( uCoverBotMaxY - 0.025, uCoverBotMaxY + 0.015, ry_aaa ) )
                * handExclude_aaa;
  }

  float dressMask_aaa = 0.0;
  if ( uCoverFull > 0.5 ) {
    dressMask_aaa = smoothstep( 0.60, 0.67, ry_aaa )
                  * ( 1.0 - smoothstep( 1.25, 1.30, ry_aaa ) )
                  * ( 1.0 - smoothstep( 0.160, 0.195, absRx_aaa ) );
  }

  float coverMask_aaa = clamp( max( max( topTorsoMask_aaa, topArmMask_aaa ), max( botMask_aaa, dressMask_aaa ) ), 0.0, 1.0 );
  if ( coverMask_aaa > 0.001 ) {
    float legSplit_aaa = 1.0 - smoothstep( 0.72, 0.84, ry_aaa );
    float armSplit_aaa = smoothstep( 0.165, 0.205, absRx_aaa );
    float axisX_aaa = mix( 0.0, sign( rPos_aaa.x ) * 0.092, legSplit_aaa * ( 1.0 - armSplit_aaa ) );
    axisX_aaa = mix( axisX_aaa, rPos_aaa.x, armSplit_aaa * 0.65 );
    vec2 rad2_aaa = vec2( rPos_aaa.x - axisX_aaa, rPos_aaa.z );
    float rLen_aaa = length( rad2_aaa );
    if ( rLen_aaa > 0.002 ) {
      rPos_aaa.xz -= ( rad2_aaa / rLen_aaa ) * ( uBodyRetractMeters * coverMask_aaa );
      transformed = ( uRootToSkin * vec4( rPos_aaa, 1.0 ) ).xyz;
    }
  }
}
`;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertHeaderGlsl}`)
      .replace('#include <morphtarget_vertex>', vertRetractGlsl);

    const headerGlsl = /* glsl */ `
uniform float uSssIntensity;
uniform vec3 uSssColor;
uniform sampler2D uDetailNormalMap;
uniform float uDetailNormalScale;
uniform float uDetailUvScale;
float g_aaaSkinMask = 1.0;
${COTANGENT_DETAIL_GLSL}
`;

    const patchedLightsChunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
      SSS_DIRECT_DIFFUSE_REPLACEMENT
    );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', `${headerGlsl}\n${patchedLightsChunk}`)
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
#include <normal_fragment_maps>
float lumSkin_aaa = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
float warmSkin_aaa = diffuseColor.r - max( diffuseColor.b, 0.0 );
g_aaaSkinMask = clamp( smoothstep( 0.035, 0.115, lumSkin_aaa ) * smoothstep( 0.012, 0.055, warmSkin_aaa ), 0.0, 1.0 );
normal = perturbDetailNormalCotangent( normal, -vViewPosition, vUv * uDetailUvScale, uDetailNormalMap, uDetailNormalScale * g_aaaSkinMask );
`
      );
  };
  material.needsUpdate = true;
  return material;
}

export const FABRIC_ARCHETYPES = {
  cotton:  { roughness: 0.84, metalness: 0.00, sheen: 0.36, sheenRoughness: 0.76, sheenTintMix: 0.42, anisotropy: 0.00, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.25, uvScale: 46.0, roughMod: 0.06, clothFuzz: 0.16, foldShadow: 0.21 },
  pique:   { roughness: 0.85, metalness: 0.00, sheen: 0.32, sheenRoughness: 0.70, sheenTintMix: 0.38, anisotropy: 0.00, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.31, uvScale: 50.0, roughMod: 0.07, clothFuzz: 0.15, foldShadow: 0.22 },
  poplin:  { roughness: 0.66, metalness: 0.00, sheen: 0.18, sheenRoughness: 0.52, sheenTintMix: 0.30, anisotropy: 0.14, clearcoat: 0.00, clearcoatRoughness: 0.46, detailScale: 0.16, uvScale: 68.0, roughMod: 0.04, clothFuzz: 0.08, foldShadow: 0.16 },
  linen:   { roughness: 0.87, metalness: 0.00, sheen: 0.25, sheenRoughness: 0.78, sheenTintMix: 0.40, anisotropy: 0.08, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.32, uvScale: 40.0, roughMod: 0.08, clothFuzz: 0.13, foldShadow: 0.23 },
  denim:   { roughness: 0.88, metalness: 0.00, sheen: 0.32, sheenRoughness: 0.76, sheenTintMix: 0.58, anisotropy: 0.14, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.38, uvScale: 46.0, roughMod: 0.08, clothFuzz: 0.14, foldShadow: 0.25 },
  khaki:   { roughness: 0.75, metalness: 0.00, sheen: 0.22, sheenRoughness: 0.64, sheenTintMix: 0.34, anisotropy: 0.16, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.22, uvScale: 56.0, roughMod: 0.05, clothFuzz: 0.11, foldShadow: 0.19 },
  wool:    { roughness: 0.93, metalness: 0.00, sheen: 0.54, sheenRoughness: 0.86, sheenTintMix: 0.46, anisotropy: 0.00, clearcoat: 0.00, clearcoatRoughness: 0.50, detailScale: 0.39, uvScale: 34.0, roughMod: 0.09, clothFuzz: 0.24, foldShadow: 0.26 },
  silk:    { roughness: 0.28, metalness: 0.02, sheen: 0.46, sheenRoughness: 0.28, sheenTintMix: 0.26, anisotropy: 0.62, clearcoat: 0.06, clearcoatRoughness: 0.26, detailScale: 0.11, uvScale: 70.0, roughMod: 0.03, clothFuzz: 0.06, foldShadow: 0.12 },
  leather: { roughness: 0.38, metalness: 0.02, sheen: 0.04, sheenRoughness: 0.56, sheenTintMix: 0.20, anisotropy: 0.00, clearcoat: 0.28, clearcoatRoughness: 0.32, detailScale: 0.27, uvScale: 26.0, roughMod: 0.06, clothFuzz: 0.01, foldShadow: 0.18 }
};

function normText(s = '') {
  return String(s || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function resolveFabricArchetype(fabricType = 'cotton', productName = '', baseMeshCode = '', materialText = '') {
  const rawCombined = `${String(productName || '')} ${String(materialText || '')}`.toLowerCase();
  const ft = normText(fabricType).trim();
  const pn = normText(productName);
  const mt = normText(materialText);
  const combined = `${pn} ${mt}`.trim();
  const bm = String(baseMeshCode || '');

  // Distinguish Vietnamese "dạ" (brushed wool overcoat/felt) from "da" (leather) before accent stripping
  const isVietnameseWoolDa = /\b(áo|khoác|vải|chân váy|váy|đầm)\s+dạ\b/.test(rawCombined) || rawCombined.includes('dạ tweed') || rawCombined.includes('dạ ép') || rawCombined.includes('dạ lông cừu');
  if (isVietnameseWoolDa) return 'wool';

  // 1. Explicit leather / suede keywords (guard against "da cá" = French terry knit)
  if (!combined.includes('da ca') && (
    combined.includes('da lon') || combined.includes('da bo') || combined.includes('da that') ||
    combined.includes('da pu') || combined.includes('da cuu') || combined.includes('gia da') ||
    combined.includes('leather') || combined.includes('suede') || combined.includes('jacket da') ||
    /\b(ao|quan|vay|chan vay|khoac)\s+da\b/.test(combined) || mt === 'da' || ft === 'leather'
  )) {
    return 'leather';
  }

  // 2. Silk / satin / chiffon
  if (combined.includes('lua') || combined.includes('satin') || combined.includes('silk') || combined.includes('voan') || combined.includes('chiffon') || combined.includes('organza') || combined.includes('to tam') || ft === 'silk') {
    return 'silk';
  }

  // 3. Linen / airy flax slub weave (avoid matching "mát lạnh" -> "mat lanh")
  if (combined.includes('linen') || combined.includes('vai lanh') || combined.includes('soi lanh') || combined.includes('chat lanh') || combined.includes('ao lanh') || combined.includes('quan lanh') || combined.includes('dam lanh') || combined.includes('vai day') || mt === 'lanh' || ft === 'linen') {
    return 'linen';
  }

  // 4. Denim / 3x1 indigo twill
  if (bm === 'Bottom_Jeans' || bm === 'Bottom_Jeans_Wide' || combined.includes('jean') || combined.includes('denim') || combined.includes('quan bo') || combined.includes('vai bo') || ft === 'denim') {
    return 'denim';
  }

  // 5. Pique / polo honeycomb mesh
  if (bm === 'Top_Polo' || combined.includes('polo') || combined.includes('pique') || combined.includes('mat chim') || combined.includes('ca sau') || ft === 'pique') {
    return 'pique';
  }

  // 6. Wool / ribbed knit / brushed fleece / tweed / cardigan
  if (
    combined.includes('ao len') || combined.includes('vai len') || combined.includes('det kim') ||
    combined.includes('cardigan') || combined.includes('sweater') || combined.includes('sweatshirt') ||
    combined.includes('hoodie') || combined.includes('fleece') || combined.includes('ni bong') ||
    combined.includes('da ca') || combined.includes('cashmere') || combined.includes('wool') ||
    combined.includes('tweed') || combined.includes('flannel') || combined.includes('jogger') ||
    /\b(ao|quan|vay)\s+ni\b/.test(combined) || mt === 'len' || mt === 'ni' ||
    bm === 'Top_Hoodie' || bm === 'Top_Sweater' || bm === 'Bottom_Jogger'
  ) {
    return 'wool';
  }

  // 7. Poplin / crisp dress-shirt fine plain weave
  if (
    combined.includes('poplin') || combined.includes('oxford') || combined.includes('broadcloth') ||
    combined.includes('bamboo') || combined.includes('soi tre') || combined.includes('soi sen') ||
    combined.includes('kate') || ft === 'poplin'
  ) {
    return 'poplin';
  }

  // 8. Khaki / chino fine twill / tailored trousers & suiting
  if (
    combined.includes('khaki') || combined.includes('kaki') || combined.includes('chino') ||
    combined.includes('twill') || combined.includes('gabardine') || combined.includes('trench') ||
    combined.includes('tuyet mua') || combined.includes('quan tay') || combined.includes('quan au') ||
    ft === 'khaki' || ft === 'twill'
  ) {
    return 'khaki';
  }

  if (bm === 'Top_Shirt') return 'poplin';
  if (bm === 'Top_Blazer' || bm === 'Top_Jacket') return ft === 'wool' ? 'wool' : 'khaki';
  if (bm === 'Bottom_Trousers' || bm === 'Bottom_Pants' || bm === 'Bottom_Shorts' || bm === 'Bottom_Skirt') return 'khaki';
  if (bm === 'Top_TShirt' || bm === 'Top_TShirt_Oversize' || bm === 'Top_Tank') return 'cotton';

  if (FABRIC_ARCHETYPES[ft]) return ft;
  return 'cotton';
}

export function createRealisticFabricDetailTexture(archetype = 'cotton') {
  const size = 512;
  const h = new Float32Array(size * size);
  const TAU = Math.PI * 2;

  if (archetype === 'denim' || archetype === 'khaki' || archetype === 'twill') {
    const isDenim = archetype === 'denim';
    // Multiples of 4 ensure 3x1 diagonal twill phase wraps seamlessly across UV tile borders
    const threads = isDenim ? 32 : 52;
    const pitch = size / threads;
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const wy = y / pitch;
      const warpSlub = isDenim
        ? (periodicSmoothNoise(0.2, py, threads, 711) - 0.5) * 0.17
        : (periodicSmoothNoise(0.35, py, threads, 721) - 0.5) * 0.06;
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const wx = x / pitch;
        const fx = wx - Math.floor(wx);
        const fy = wy - Math.floor(wy);
        // 3x1 right-hand twill diagonal phase
        const diag = ((wx - wy) % 4 + 4) % 4;
        const warpEnv = Math.sin(Math.min(1, Math.max(0, fx)) * Math.PI);
        const weftEnv = Math.sin(Math.min(1, Math.max(0, fy)) * Math.PI);
        const warpLift = Math.cos(((diag - 1.5) / 4) * TAU) * (isDenim ? 0.36 : 0.28) + 0.55;
        const weftLift = 1.0 - warpLift;
        const yarn = Math.max(warpEnv * warpLift, weftEnv * weftLift);
        const twist = Math.sin((wx * 3.0 + wy * 3.0) * TAU) * (isDenim ? 0.085 : 0.045);
        const micro = (periodicSmoothNoise(px, py, 128, isDenim ? 712 : 722) - 0.5) * (isDenim ? 0.12 : 0.07);
        h[y * size + x] = (yarn - 0.55) * (isDenim ? 1.12 : 0.88) + warpSlub + twist + micro;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, isDenim ? 1.58 : 1.18);
  }

  if (archetype === 'poplin') {
    // Crisp high-thread-count 1x1 plain weave (higher warp density than weft, smooth mercerized crowns)
    const warpThreads = 64;
    const weftThreads = 56;
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const gy = py * weftThreads;
      const iy = Math.floor(gy);
      const fy = gy - iy;
      const weftCrown = Math.sin(fy * Math.PI);
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const gx = px * warpThreads;
        const ix = Math.floor(gx);
        const fx = gx - ix;
        const warpCrown = Math.sin(fx * Math.PI);
        const warpOver = ((ix + iy) & 1) === 0;
        const warpH = warpCrown * (warpOver ? 0.62 : 0.34);
        const weftH = weftCrown * (warpOver ? 0.32 : 0.56);
        const crisp = Math.max(warpH, weftH);
        const fineSheen = (periodicSmoothNoise(px, py, 128, 741) - 0.5) * 0.05;
        h[y * size + x] = (crisp - 0.44) * 0.92 + fineSheen;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 1.05);
  }

  if (archetype === 'linen') {
    // Airy flax plain cross-hatch weave with organic elongated warp & weft slub thickness swells
    const threads = 36;
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const gy = py * threads;
      const iy = Math.floor(gy);
      const fy = gy - iy;
      const weftCrown = Math.sin(fy * Math.PI);
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const gx = px * threads;
        const ix = Math.floor(gx);
        const fx = gx - ix;
        const warpCrown = Math.sin(fx * Math.PI);
        // Elongated anisotropic flax slubs along warp (vertical) and weft (horizontal)
        const warpSlub = 0.72 + 0.56 * periodicSmoothNoise(px * 1.0, py * 0.25 + 0.13, 36, 761);
        const weftSlub = 0.72 + 0.56 * periodicSmoothNoise(px * 0.25 + 0.37, py * 1.0, 36, 762);
        const warpOver = ((ix + iy) & 1) === 0;
        const warpH = Math.pow(warpCrown, 0.85) * warpSlub * (warpOver ? 0.66 : 0.30);
        const weftH = Math.pow(weftCrown, 0.85) * weftSlub * (warpOver ? 0.30 : 0.64);
        // Open airy pore valleys where neither thread crosses
        const poreGap = (1.0 - warpCrown) * (1.0 - weftCrown) * 0.28;
        const flaxFiber = (periodicSmoothNoise(px, py, 96, 763) - 0.5) * 0.14;
        h[y * size + x] = Math.max(warpH, weftH) - poreGap - 0.42 + flaxFiber;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 1.42);
  }

  if (archetype === 'pique') {
    const cols = 32;
    const rows = 32;
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const ry = py * rows;
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const rx = px * cols;
        // Staggered hexagonal honeycomb knit dimples
        const a = Math.cos(rx * TAU) * Math.cos(ry * TAU);
        const b = Math.cos((rx + 0.5) * TAU) * Math.cos((ry + 0.5) * TAU);
        const cell = Math.max(a, b);
        const rib = Math.sin(ry * TAU * 2.0) * 0.15;
        const fuzz = (periodicSmoothNoise(px, py, 96, 801) - 0.5) * 0.18;
        h[y * size + x] = cell * 0.54 + rib + fuzz;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 1.38);
  }

  if (archetype === 'wool') {
    // Tactile ribbed knit columns blended with lofty brushed fleece micro-fibers
    const ribs = 28;
    const loops = 40;
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const ly = py * loops;
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const rx = px * ribs;
        const fx = rx - Math.floor(rx);
        const chevron = Math.abs(fx - 0.5) * 2.0;
        const knitLoop = Math.sin((ly + chevron * 0.55) * TAU) * 0.22 + Math.cos(rx * TAU) * 0.26;
        const wx = px + (periodicSmoothNoise(px, py, 16, 901) - 0.5) * 0.05;
        const wy = py + (periodicSmoothNoise(px, py, 16, 902) - 0.5) * 0.05;
        const n1 = periodicSmoothNoise(((wx % 1) + 1) % 1, ((wy % 1) + 1) % 1, 32, 903);
        const n2 = periodicSmoothNoise(px, py, 64, 904);
        const n3 = periodicSmoothNoise(px, py, 128, 905);
        const fleece = (n1 - 0.5) * 0.56 + (n2 - 0.5) * 0.34 + (n3 - 0.5) * 0.22;
        h[y * size + x] = knitLoop * 0.62 + fleece;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 1.48);
  }

  if (archetype === 'silk') {
    for (let y = 0; y < size; y++) {
      const py = y / size;
      for (let x = 0; x < size; x++) {
        const px = x / size;
        // 4x1 satin long warp filaments with subtle cross weft luster
        const warp = Math.sin(px * TAU * 72) * 0.34;
        const weft = Math.sin(py * TAU * 48 + Math.sin(px * TAU * 18) * 0.45) * 0.14;
        const micro = (periodicSmoothNoise(px, py, 128, 851) - 0.5) * 0.03;
        h[y * size + x] = warp + weft + micro;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 0.82);
  }

  if (archetype === 'leather') {
    const cells = 24;
    const sx = new Float32Array(cells * cells);
    const sy = new Float32Array(cells * cells);
    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const idx = cy * cells + cx;
        sx[idx] = cx + 0.16 + hash2D(cx, cy, 501) * 0.68;
        sy[idx] = cy + 0.16 + hash2D(cx, cy, 502) * 0.68;
      }
    }
    for (let y = 0; y < size; y++) {
      const py = y / size;
      const gy = py * cells;
      const cy0 = Math.floor(gy);
      for (let x = 0; x < size; x++) {
        const px = x / size;
        const gx = px * cells;
        const cx0 = Math.floor(gx);
        let f1 = 99.0;
        let f2 = 99.0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const ncx = ((cx0 + ox) % cells + cells) % cells;
            const ncy = ((cy0 + oy) % cells + cells) % cells;
            const cIdx = ncy * cells + ncx;
            const dx = (cx0 + ox >= 0 && cx0 + ox < cells)
              ? (sx[cIdx] - gx)
              : ((sx[cIdx] - ncx) + (cx0 + ox) - gx);
            const dy = (cy0 + oy >= 0 && cy0 + oy < cells)
              ? (sy[cIdx] - gy)
              : ((sy[cIdx] - ncy) + (cy0 + oy) - gy);
            const d = Math.hypot(dx, dy);
            if (d < f1) { f2 = f1; f1 = d; }
            else if (d < f2) { f2 = d; }
          }
        }
        const edge = Math.max(0, f2 - f1);
        const pebble = 1.0 - Math.exp(-edge * edge * 36.0);
        const grain = (periodicSmoothNoise(px, py, 72, 503) - 0.5) * 0.12;
        h[y * size + x] = pebble * 0.72 - 0.32 + grain;
      }
    }
    return packHeightfieldToNormalRGBA(h, size, 1.50);
  }

  // Default: cotton combed jersey knit (interlocking V-wales)
  const wales = 36;
  const courses = 48;
  for (let y = 0; y < size; y++) {
    const py = y / size;
    const cy = py * courses;
    for (let x = 0; x < size; x++) {
      const px = x / size;
      const cx = px * wales;
      const fx = cx - Math.floor(cx);
      const chevron = Math.abs(fx - 0.5) * 2.0; // V-shaped wale offset
      const loopY = Math.sin((cy + chevron * 0.45) * TAU);
      const loopX = Math.cos((cx * 2.0) * TAU);
      const yarn = (loopY * 0.46 + loopX * 0.28) * 0.65;
      const staple = (periodicSmoothNoise(px, py, 96, 601) - 0.5) * 0.18;
      h[y * size + x] = yarn + staple;
    }
  }
  return packHeightfieldToNormalRGBA(h, size, 1.22);
}

export function applyAAAFabricShader(material, detailTex, cfg) {
  if (!material) return material;
  let targetMat = material;
  if (!targetMat.isMeshPhysicalMaterial) {
    const phys = new THREE.MeshPhysicalMaterial({
      name: targetMat.name || 'AAA_Fabric_Mat',
      color: targetMat.color ? targetMat.color.clone() : new THREE.Color('#ffffff'),
      map: targetMat.map || null,
      normalMap: targetMat.normalMap || null,
      normalScale: targetMat.normalScale ? targetMat.normalScale.clone() : new THREE.Vector2(1, 1),
      roughnessMap: targetMat.roughnessMap || null,
      metalnessMap: targetMat.metalnessMap || null,
      aoMap: targetMat.aoMap || null,
      aoMapIntensity: targetMat.aoMapIntensity ?? 1.0,
      roughness: targetMat.roughness ?? 0.85,
      metalness: targetMat.metalness ?? 0.0,
      side: targetMat.side ?? THREE.FrontSide
    });
    targetMat.dispose?.();
    targetMat = phys;
  }

  const clothFuzz = cfg.clothFuzz ?? 0.14;
  const foldShadow = cfg.foldShadow ?? 0.13;

  if (targetMat.userData?.aaaFabricUniforms) {
    const u = targetMat.userData.aaaFabricUniforms;
    u.uDetailNormalMap.value = detailTex;
    u.uDetailNormalScale.value = cfg.detailScale;
    u.uDetailUvScale.value = cfg.uvScale;
    u.uDetailRoughMod.value = cfg.roughMod;
    u.uClothFuzz.value = clothFuzz;
    u.uFoldShadow.value = foldShadow;
    return targetMat;
  }

  targetMat.defines = { ...(targetMat.defines || {}), USE_UV: '' };
  const uniforms = {
    uDetailNormalMap: { value: detailTex },
    uDetailNormalScale: { value: cfg.detailScale },
    uDetailUvScale: { value: cfg.uvScale },
    uDetailRoughMod: { value: cfg.roughMod },
    uClothFuzz: { value: clothFuzz },
    uFoldShadow: { value: foldShadow }
  };
  targetMat.userData.aaaFabricUniforms = uniforms;
  targetMat.customProgramCacheKey = () => 'aaa-fabric-detail-v3-charlie';

  targetMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const headerGlsl = /* glsl */ `
uniform sampler2D uDetailNormalMap;
uniform float uDetailNormalScale;
uniform float uDetailUvScale;
uniform float uDetailRoughMod;
uniform float uClothFuzz;
uniform float uFoldShadow;
float g_yarnHeight_aaa = 0.0;
${COTANGENT_DETAIL_GLSL}
`;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normalmap_pars_fragment>', `${headerGlsl}\n#include <normalmap_pars_fragment>`)
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
#include <normal_fragment_maps>
normal = perturbDetailNormalCotangent( normal, -vViewPosition, vUv * uDetailUvScale, uDetailNormalMap, uDetailNormalScale );
`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
#include <roughnessmap_fragment>
float yarnH_aaa = texture2D( uDetailNormalMap, vUv * uDetailUvScale ).a - 0.5;
g_yarnHeight_aaa = yarnH_aaa;
roughnessFactor = clamp( roughnessFactor - yarnH_aaa * uDetailRoughMod, 0.06, 1.0 );
`
      )
      .replace(
        '#include <aomap_fragment>',
        /* glsl */ `
#include <aomap_fragment>
// Direct-light & ambient cloth fold-valley self-occlusion (makes deep wrinkle valleys & seams shadow realistically even on white tees!)
float bakedFoldAO_aaa = 1.0;
#ifdef USE_AOMAP
  bakedFoldAO_aaa = clamp( ( texture2D( aoMap, vAoMapUv ).r - 1.0 ) * aoMapIntensity + 1.0, 0.34, 1.0 );
  reflectedLight.directDiffuse *= mix( 1.0, bakedFoldAO_aaa, 0.64 );
#endif
if ( uFoldShadow > 0.001 ) {
  float normalValley_aaa = 1.0 - clamp( dot( normal, nonPerturbedNormal ), 0.0, 1.0 );
  float yarnValley_aaa = clamp( -g_yarnHeight_aaa * 2.0, 0.0, 1.0 );
  float microFoldAO_aaa = 1.0 - clamp( ( yarnValley_aaa * 0.45 + sqrt( normalValley_aaa ) * 0.75 ) * uFoldShadow, 0.0, 0.38 );
  reflectedLight.indirectDiffuse *= microFoldAO_aaa;
  reflectedLight.indirectSpecular *= microFoldAO_aaa;
  reflectedLight.directDiffuse *= mix( 1.0, microFoldAO_aaa, 0.58 );
}
// Charlie/velvet grazing-angle cloth micro-fuzz scatter at (1.0 - max(dot(normal, viewDir), 0.0))^3
if ( uClothFuzz > 0.001 ) {
  vec3 clothViewDir_aaa = ( isOrthographic ) ? vec3( 0.0, 0.0, 1.0 ) : normalize( vViewPosition );
  float clothNdv_aaa = max( dot( normal, clothViewDir_aaa ), 0.0 );
  float charlieRim_aaa = pow( 1.0 - clothNdv_aaa, 3.0 );
  float crownLift_aaa = clamp( 0.78 + g_yarnHeight_aaa * 0.55, 0.45, 1.15 );
  vec3 localIllum_aaa = ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse ) / max( diffuseColor.rgb, vec3( 0.05 ) );
  vec3 fuzzTint_aaa = mix( diffuseColor.rgb, vec3( 0.97, 0.96, 0.94 ), 0.38 );
  reflectedLight.directDiffuse += fuzzTint_aaa * min( localIllum_aaa, vec3( 1.45 ) ) * ( charlieRim_aaa * crownLift_aaa * uClothFuzz );
}
`
      );
  };
  targetMat.needsUpdate = true;
  return targetMat;
}

export function createAAAEyeMaterial(oldMat, intrinsicMap, intrinsicNormalMap = null) {
  const mat = new THREE.MeshPhysicalMaterial({
    name: oldMat?.name || 'AAA_Eye_Mat',
    map: intrinsicMap || null,
    normalMap: intrinsicNormalMap || null,
    transparent: false,
    depthWrite: true,
    roughness: 0.08,
    metalness: 0.0,
    clearcoat: 0.42,
    clearcoatRoughness: 0.055,
    ior: 1.40,
    envMapIntensity: 0.78
  });
  mat.customProgramCacheKey = () => 'aaa-eye-lid-ao-v2';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vEyeLocalY_aaa;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvEyeLocalY_aaa = objectNormal.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vEyeLocalY_aaa;')
      .replace(
        '#include <map_fragment>',
        '#include <map_fragment>\ndiffuseColor.rgb *= mix( 1.0, 0.82, smoothstep( 0.22, 0.68, vEyeLocalY_aaa ) );'
      );
  };
  return mat;
}

export function createAAACorneaMaterial(oldMat) {
  // Subtle natural wet cornea catchlight without harsh pinpoint glare inside the pupil
  return new THREE.MeshPhysicalMaterial({
    name: oldMat?.name || 'AAA_EyeCornea_Mat',
    color: new THREE.Color('#020203'),
    transparent: true,
    premultipliedAlpha: true,
    opacity: 0.03,
    depthWrite: false,
    roughness: 0.045,
    metalness: 0.0,
    clearcoat: 0.46,
    clearcoatRoughness: 0.055,
    ior: 1.376,
    envMapIntensity: 0.95,
    side: THREE.FrontSide
  });
}

export function createAAATearlineMaterial(oldMat) {
  return new THREE.MeshPhysicalMaterial({
    name: oldMat?.name || 'AAA_EyeTearline_Mat',
    color: new THREE.Color('#140D0B'),
    transparent: true,
    premultipliedAlpha: true,
    opacity: 0.08,
    depthWrite: false,
    roughness: 0.012,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.008,
    ior: 1.336,
    envMapIntensity: 2.1,
    side: THREE.FrontSide
  });
}

export function createAAAEyeAOMaterial(oldMat, intrinsicMap = null) {
  return new THREE.MeshBasicMaterial({
    name: oldMat?.name || 'AAA_EyeAO_Mat',
    map: intrinsicMap || null,
    color: new THREE.Color('#FFFFFF'),
    transparent: true,
    opacity: 0.20,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.FrontSide
  });
}

export function createAAAHairMaterial(oldMat, intrinsicMap, intrinsicNormalMap = null, isWebGL2 = true, isScalp = false) {
  return new THREE.MeshPhysicalMaterial({
    name: oldMat?.name || (isScalp ? 'AAA_Scalp_Mat' : 'AAA_Hair_Mat'),
    map: intrinsicMap || null,
    normalMap: intrinsicNormalMap || null,
    alphaToCoverage: Boolean(isWebGL2) && !isScalp,
    transparent: !isWebGL2 && !isScalp,
    alphaTest: isScalp ? 0.0 : (isWebGL2 ? 0.0 : 0.10),
    depthWrite: true,
    side: isScalp ? THREE.FrontSide : THREE.DoubleSide,
    roughness: isScalp ? 0.72 : 0.66,
    metalness: 0.0,
    anisotropy: isScalp ? 0.08 : 0.10,
    anisotropyRotation: Math.PI * 0.5,
    sheen: 0.0,
    sheenRoughness: 0.70,
    sheenColor: new THREE.Color('#1A1614'),
    envMapIntensity: isScalp ? 0.14 : 0.16
  });
}
