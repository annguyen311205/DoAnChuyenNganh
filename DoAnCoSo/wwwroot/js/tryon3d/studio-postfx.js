import * as THREE from 'three';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const GTAO_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform mat4 uProj;
uniform mat4 uProjInv;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
uniform float uIntensity;
varying vec2 vUv;

vec3 reconstructViewPos( vec2 uv, float depth ) {
  float zNdc = depth * 2.0 - 1.0;
  vec4 clipPos = vec4( uv * 2.0 - 1.0, zNdc, 1.0 );
  vec4 viewPos = uProjInv * clipPos;
  return viewPos.xyz / viewPos.w;
}

void main() {
  float depth = texture2D( tDepth, vUv ).r;
  if ( depth >= 0.9999 ) {
    gl_FragColor = vec4( 1.0, 1.0, 0.0, 1.0 );
    return;
  }

  vec3 viewPos = reconstructViewPos( vUv, depth );
  vec3 rawN = texture2D( tNormal, vUv ).xyz * 2.0 - 1.0;
  float nLenSq = dot( rawN, rawN );
  if ( nLenSq < 0.001 ) {
    gl_FragColor = vec4( 1.0, clamp( -viewPos.z / uFar, 0.0, 1.0 ), 0.0, 1.0 );
    return;
  }
  vec3 viewN = rawN * inversesqrt( nLenSq );

  float ign = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
  float baseAngle = ign * 6.283185307;
  float jitterStep = fract( ign * 13.37 );

  float viewDist = max( -viewPos.z, 0.35 );
  float projScale = abs( uProj[1][1] ) * 0.5 / viewDist;
  vec2 aspectVec = vec2( uResolution.y / max( uResolution.x, 1.0 ), 1.0 );

  float occSum = 0.0;
  float weightSum = 0.0;

  // Dual-radius GTAO: fine crease radius (0.085m) + broad body/pedestal contact radius (0.28m)
  for ( int passIdx = 0; passIdx < 2; passIdx++ ) {
    float radiusWorld = ( passIdx == 0 ) ? 0.085 : 0.28;
    float passWeight = ( passIdx == 0 ) ? 0.62 : 0.38;
    float radiusUv = clamp( radiusWorld * projScale, 0.006, 0.14 );

    float passOcc = 0.0;
    for ( int d = 0; d < 4; d++ ) {
      float ang = baseAngle + float( d ) * 1.570796326 + float( passIdx ) * 0.392699;
      vec2 dir = vec2( cos( ang ), sin( ang ) ) * aspectVec;

      for ( int s = 1; s <= 3; s++ ) {
        float t = ( float( s ) - 0.35 + jitterStep * 0.55 ) / 3.0;
        vec2 suv = vUv + dir * ( radiusUv * t );
        if ( suv.x <= 0.001 || suv.x >= 0.999 || suv.y <= 0.001 || suv.y >= 0.999 ) continue;

        float sd = texture2D( tDepth, suv ).r;
        if ( sd >= 0.9999 ) continue;

        vec3 sPos = reconstructViewPos( suv, sd );
        vec3 diff = sPos - viewPos;
        float dist = length( diff );
        if ( dist < 0.0015 || dist > radiusWorld * 1.45 ) continue;

        vec3 dirV = diff / dist;
        float nDot = dot( viewN, dirV ) - 0.025;
        if ( nDot > 0.0 ) {
          float rangeAtten = 1.0 - smoothstep( radiusWorld * 0.45, radiusWorld * 1.40, dist );
          passOcc += clamp( nDot * 1.35, 0.0, 1.0 ) * rangeAtten;
        }
      }
    }

    float normOcc = clamp( passOcc / 6.5, 0.0, 1.0 );
    occSum += normOcc * passWeight;
    weightSum += passWeight;
  }

  float ao = 1.0 - clamp( ( occSum / max( weightSum, 0.001 ) ) * uIntensity, 0.0, 0.44 );
  float normDepth = clamp( -viewPos.z / uFar, 0.0, 1.0 );
  gl_FragColor = vec4( ao, normDepth, 0.0, 1.0 );
}
`;

const BILATERAL_BLUR_FRAG = /* glsl */ `
uniform sampler2D tAO;
uniform vec2 uAoTexelSize;
varying vec2 vUv;

void main() {
  vec2 center = texture2D( tAO, vUv ).rg;
  float centerAo = center.r;
  float centerD = center.g;

  float sumAo = centerAo * 2.0;
  float sumW = 2.0;

  for ( int y = -1; y <= 1; y++ ) {
    for ( int x = -1; x <= 1; x++ ) {
      if ( x == 0 && y == 0 ) continue;
      vec2 suv = vUv + vec2( float( x ), float( y ) ) * ( uAoTexelSize * 1.45 );
      vec2 sampleVal = texture2D( tAO, suv ).rg;
      float spatialW = ( x == 0 || y == 0 ) ? 1.0 : 0.7;
      float depthW = exp( -abs( sampleVal.g - centerD ) * 220.0 );
      float w = spatialW * depthW;
      sumAo += sampleVal.r * w;
      sumW += w;
    }
  }

  gl_FragColor = vec4( sumAo / max( sumW, 0.001 ), centerD, 0.0, 1.0 );
}
`;

const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tBeauty;
uniform sampler2D tAO;
uniform vec2 uTexelSize;
uniform float uBloomStrength;
uniform float uBloomThreshold;
varying vec2 vUv;

vec3 sampleHighlight( vec2 uv ) {
  vec3 c = texture2D( tBeauty, uv ).rgb;
  float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  float knee = smoothstep( uBloomThreshold - 0.25, uBloomThreshold + 0.65, luma );
  return min( c * knee, vec3( 4.0 ) );
}

void main() {
  vec3 baseCol = texture2D( tBeauty, vUv ).rgb;
  float ao = texture2D( tAO, vUv ).r;

  // Jimenez multi-bounce colored AO avoids muddy charcoal shadows on warm skin & pastel fabrics
  vec3 albedoApprox = clamp( baseCol / ( baseCol + vec3( 0.35 ) ), 0.04, 0.92 );
  vec3 a = 2.0404 * albedoApprox - 0.3324;
  vec3 b = -4.7951 * albedoApprox + 0.6417;
  vec3 c = 2.7552 * albedoApprox + 0.6903;
  vec3 multiBounceAO = max( vec3( ao ), ( ( ao * a + b ) * ao + c ) * ao );
  vec3 litColor = baseCol * mix( vec3( 1.0 ), multiBounceAO, 0.36 );

  // Subtle high-threshold specular micro-bloom (9-tap wide tent on eye catchlights, brass & silver trim)
  vec2 s1 = uTexelSize * 2.6;
  vec2 s2 = uTexelSize * 4.8;
  vec3 bloom = sampleHighlight( vUv ) * 0.20;
  bloom += (
    sampleHighlight( vUv + vec2( s1.x, 0.0 ) ) +
    sampleHighlight( vUv - vec2( s1.x, 0.0 ) ) +
    sampleHighlight( vUv + vec2( 0.0, s1.y ) ) +
    sampleHighlight( vUv - vec2( 0.0, s1.y ) )
  ) * 0.12;
  bloom += (
    sampleHighlight( vUv + vec2( s2.x, s2.y ) ) +
    sampleHighlight( vUv + vec2( -s2.x, s2.y ) ) +
    sampleHighlight( vUv + vec2( s2.x, -s2.y ) ) +
    sampleHighlight( vUv + vec2( -s2.x, -s2.y ) )
  ) * 0.08;

  litColor += bloom * uBloomStrength;

  gl_FragColor = vec4( max( litColor, vec3( 0.0 ) ), 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <dithering_fragment>
}
`;

export class StudioPostPipeline {
  constructor(renderer, scene, camera, options = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.enabled = Boolean(renderer?.capabilities?.isWebGL2);
    this.excludeFromAO = new Set((options.excludeFromAO || []).filter(Boolean));

    this._fsScene = new THREE.Scene();
    this._fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._fsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
    this._fsQuad.frustumCulled = false;
    this._fsScene.add(this._fsQuad);

    this.normalMaterial = new THREE.MeshNormalMaterial();
    this._projInv = new THREE.Matrix4();

    const maxSamples = renderer?.capabilities?.maxSamples || 0;
    const msaaSamples = this.enabled ? Math.min(4, maxSamples) : 0;

    this.beautyTarget = new THREE.WebGLRenderTarget(2, 2, {
      samples: msaaSamples,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false
    });

    this.depthTex = new THREE.DepthTexture(2, 2, THREE.UnsignedIntType);
    this.depthNormalTarget = new THREE.WebGLRenderTarget(2, 2, {
      samples: 0,
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: this.depthTex
    });

    this.aoTarget = new THREE.WebGLRenderTarget(2, 2, {
      samples: 0,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false
    });

    this.aoBlurTarget = new THREE.WebGLRenderTarget(2, 2, {
      samples: 0,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false
    });

    this.aoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: this.depthTex },
        tNormal: { value: this.depthNormalTarget.texture },
        uProj: { value: new THREE.Matrix4() },
        uProjInv: { value: new THREE.Matrix4() },
        uResolution: { value: new THREE.Vector2(2, 2) },
        uNear: { value: camera.near },
        uFar: { value: camera.far },
        uIntensity: { value: 0.88 }
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: GTAO_FRAG,
      toneMapped: false,
      depthTest: false,
      depthWrite: false
    });

    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tAO: { value: this.aoTarget.texture },
        uAoTexelSize: { value: new THREE.Vector2(0.5, 0.5) }
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BILATERAL_BLUR_FRAG,
      toneMapped: false,
      depthTest: false,
      depthWrite: false
    });

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tBeauty: { value: this.beautyTarget.texture },
        tAO: { value: this.aoBlurTarget.texture },
        uTexelSize: { value: new THREE.Vector2(0.5, 0.5) },
        uBloomStrength: { value: 0.065 },
        uBloomThreshold: { value: 1.35 }
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      toneMapped: true,
      depthTest: false,
      depthWrite: false
    });
  }

  setSize(width, height, pixelRatio = 1) {
    const pw = Math.max(2, Math.round(width * pixelRatio));
    const ph = Math.max(2, Math.round(height * pixelRatio));
    const aoW = Math.max(2, Math.round(pw * 0.6));
    const aoH = Math.max(2, Math.round(ph * 0.6));

    this.beautyTarget.setSize(pw, ph);
    this.depthTex.image.width = aoW;
    this.depthTex.image.height = aoH;
    this.depthTex.dispose();
    this.depthNormalTarget.setSize(aoW, aoH);
    this.aoTarget.setSize(aoW, aoH);
    this.aoBlurTarget.setSize(aoW, aoH);

    this.aoMaterial.uniforms.uResolution.value.set(aoW, aoH);
    this.blurMaterial.uniforms.uAoTexelSize.value.set(1 / aoW, 1 / aoH);
    this.compositeMaterial.uniforms.uTexelSize.value.set(1 / pw, 1 / ph);
  }

  render() {
    if (!this.enabled) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      return;
    }

    try {
      // 1. Main MSAA linear HDR beauty pass
      this.renderer.setRenderTarget(this.beautyTarget);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);

      // 2. 0.6x Depth + View-Normal pre-pass (non-MSAA for WebGL2 DepthTexture completeness)
      const hiddenStates = [];
      this.scene.traverse((obj) => {
        if (this.excludeFromAO.has(obj)) {
          hiddenStates.push([obj, obj.visible]);
          obj.visible = false;
          return;
        }
        if (obj.isMesh && obj.visible && obj.material) {
          const m = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          if (m && m.transparent && !m.alphaToCoverage) {
            hiddenStates.push([obj, obj.visible]);
            obj.visible = false;
          }
        }
      });

      const prevBg = this.scene.background;
      const prevOverride = this.scene.overrideMaterial;
      try {
        this.scene.background = null;
        this.scene.overrideMaterial = this.normalMaterial;
        this.renderer.setRenderTarget(this.depthNormalTarget);
        this.renderer.clear(true, true, false);
        this.renderer.render(this.scene, this.camera);
      } finally {
        this.scene.overrideMaterial = prevOverride;
        this.scene.background = prevBg;
        for (let i = 0; i < hiddenStates.length; i++) {
          hiddenStates[i][0].visible = hiddenStates[i][1];
        }
      }

      // 3. Dual-radius GTAO + depth-guided bilateral filter
      this._projInv.copy(this.camera.projectionMatrix).invert();
      this.aoMaterial.uniforms.uProj.value.copy(this.camera.projectionMatrix);
      this.aoMaterial.uniforms.uProjInv.value.copy(this._projInv);
      this.aoMaterial.uniforms.uNear.value = this.camera.near;
      this.aoMaterial.uniforms.uFar.value = this.camera.far;

      this._fsQuad.material = this.aoMaterial;
      this.renderer.setRenderTarget(this.aoTarget);
      this.renderer.render(this._fsScene, this._fsCam);

      this._fsQuad.material = this.blurMaterial;
      this.renderer.setRenderTarget(this.aoBlurTarget);
      this.renderer.render(this._fsScene, this._fsCam);

      // 4. Jimenez multi-bounce AO + micro-bloom + single-pass AgX tone mapping
      this._fsQuad.material = this.compositeMaterial;
      this.renderer.setRenderTarget(null);
      this.renderer.render(this._fsScene, this._fsCam);
    } catch (err) {
      console.warn('StudioPostPipeline fallback to direct render:', err);
      this.enabled = false;
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
  }

  dispose() {
    this.beautyTarget.dispose();
    this.depthNormalTarget.dispose();
    this.depthTex.dispose();
    this.aoTarget.dispose();
    this.aoBlurTarget.dispose();
    this.aoMaterial.dispose();
    this.blurMaterial.dispose();
    this.compositeMaterial.dispose();
    this.normalMaterial.dispose();
    this._fsQuad.geometry.dispose();
  }
}
