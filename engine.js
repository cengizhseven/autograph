'use strict';
(function () {
const cv = document.getElementById('c');
const gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
const errBox = document.getElementById('err');
function fail(msg) { errBox.style.display = 'flex'; errBox.textContent = msg; }
if (!gl) { fail('Bu tarayıcı WebGL2 desteklemiyor. Lütfen Chrome kullan.'); return; }
const TOUCH = matchMedia('(pointer: coarse)').matches || location.hash.includes('mobil');      // telefon/tablet: dokunmatik kontrol + hafif kalite
if (TOUCH) document.body.classList.add('touch');
cv.addEventListener('webglcontextlost', e => { e.preventDefault(); fail('Cihazın grafik belleği doldu. Sayfayı yenileyip tekrar dene.'); });
const HALF = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
gl.getExtension('OES_texture_float_linear');
const COLOR_FMT = HALF ? gl.RGBA16F : gl.RGBA8;
const COLOR_TYPE = HALF ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

// ------------------------------------------------------------------ math
const M = {
  persp(fovy, asp, n, f) { const t = 1 / Math.tan(fovy / 2); const o = new Float32Array(16);
    o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = 2 * f * n / (n - f); return o; },
  look(e, c, u) {
    let z = [e[0] - c[0], e[1] - c[1], e[2] - c[2]]; let l = Math.hypot(...z); z = z.map(v => v / l);
    let x = [u[1] * z[2] - u[2] * z[1], u[2] * z[0] - u[0] * z[2], u[0] * z[1] - u[1] * z[0]]; l = Math.hypot(...x); x = x.map(v => v / l);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
      -(x[0] * e[0] + x[1] * e[1] + x[2] * e[2]), -(y[0] * e[0] + y[1] * e[1] + y[2] * e[2]), -(z[0] * e[0] + z[1] * e[1] + z[2] * e[2]), 1]);
  },
  mul(a, b) { const o = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; }
    return o; },
  ident() { const o = new Float32Array(16); o[0] = o[5] = o[10] = o[15] = 1; return o; },
};
const MIRROR = (() => { const m = M.ident(); m[10] = -1; return m; })();

// ------------------------------------------------------------------ data decode
function b64u8(s) { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
let BIN = window.BIN || null;
function unshuffle(r, n, w) { const src = BIN.subarray(r.o, r.o + n * w), out = new Uint8Array(n * w); for (let p = 0; p < w; p++) for (let i = 0, q = p * n; i < n; i++) out[i * w + p] = src[q + i]; return out.buffer; }
function f32(s) {
  if (typeof s === 'string') return new Float32Array(b64u8(s).buffer);
  if (s.t === 'n') { const a = new Int16Array(unshuffle(s, s.n, 2)), o = new Float32Array(s.n); for (let i = 0; i < s.n; i++) o[i] = a[i] / 32767; return o; }
  return new Float32Array(unshuffle(s, s.n, 4)); }
function u32(s) { if (typeof s === 'string') return new Uint32Array(b64u8(s).buffer);
  const a = new Int32Array(unshuffle(s, s.n, 4)); for (let i = 1; i < a.length; i++) a[i] += a[i - 1]; return new Uint32Array(a.buffer); }

// ------------------------------------------------------------------ shaders
function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function prog(vs, fs) { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const inf = gl.getActiveUniform(p, i); u[inf.name.replace('[0]', '')] = gl.getUniformLocation(p, inf.name); }
  return { p, u }; }

const NL = Math.min(DATA.lights.length, TOUCH ? 14 : 48);
const SKY_FN = `
uniform sampler2D uSky; uniform float uSkyStr;
vec2 eq(vec3 d){ d=normalize(d); return vec2(atan(d.y,d.x)*0.15915494+0.5, 0.5-asin(clamp(d.z,-1.,1.))*0.31830989); }
vec3 sky(vec3 d,float lod){ return textureLod(uSky,eq(d),lod).rgb*uSkyStr; }`;

const SURF_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec2 aUv;
uniform mat4 uVP; uniform mat4 uModel;
out vec3 vPos; out vec3 vNrm; out vec2 vUv;
void main(){ vec4 w=uModel*vec4(aPos,1.); vPos=w.xyz; vNrm=mat3(uModel)*aNrm; vUv=aUv; gl_Position=uVP*w; }`;

const SURF_FS = `#version 300 es
precision highp float; precision highp sampler2D;
in vec3 vPos; in vec3 vNrm; in vec2 vUv;
${SKY_FN}
uniform sampler2D uEm; uniform sampler2D uNM; uniform int uHasNM; uniform vec4 uBase; uniform sampler2D uTex; uniform int uHasTex; uniform sampler2D uMR; uniform int uHasMR;
uniform float uMetal; uniform float uRough; uniform vec3 uEmis; uniform int uKind;
uniform vec3 uCam; uniform sampler2D uRefl; uniform vec2 uRes; uniform float uClip; uniform float uTime; uniform float uK;
uniform vec3 uLP[${NL}]; uniform vec3 uLC[${NL}];
uniform vec3 uFog;
out vec4 o;
// aracin boyasinda gorunen studyo isiklari: tepede uzun softbox, yanlarda ince seritler, altta platformun turkuazi
vec3 studio(vec3 R,float w){ float up=smoothstep(0.30-w,0.55+w,R.z); float t=(R.x*0.7071+R.y*0.7071)/max(R.z,0.15);
  float top=up*(1.-smoothstep(0.42-w,0.50+w*2.,abs(t))); float side=1.-smoothstep(0.02,0.05+w,abs(R.z-0.20)); float low=1.-smoothstep(0.03,0.08+w,abs(R.z+0.16));
  return vec3(1.,0.96,0.92)*top*1.25+vec3(0.80,0.88,1.)*side*0.42+vec3(0.08,0.75,0.95)*low*0.10; }
void main(){
  if(vPos.z < uClip) discard;
  vec3 N=normalize(vNrm); vec3 V=normalize(uCam-vPos);
  if(uHasNM==1){ vec3 q0=dFdx(vPos),q1=dFdy(vPos); vec2 s0=dFdx(vUv),s1=dFdy(vUv); vec3 a=cross(q1,N),b=cross(N,q0); vec3 T=a*s0.x+b*s1.x, B=a*s0.y+b*s1.y;      // kabartma dokusu (glTF: +Y yukari)
    float m=max(dot(T,T),dot(B,B)); if(m>0.){ m=inversesqrt(m); vec3 t=texture(uNM,vUv).xyz*2.-1.; vec3 M=normalize(T*m*t.x-B*m*t.y+N*max(t.z,0.05)); if(dot(N,V)<0.) M=-M; N=dot(M,V)<0.02?normalize(M+V*(0.02-dot(M,V))):M; } }
  if(dot(N,V)<0.) N=-N;
  vec4 bc=uBase; if(uHasTex==1) bc*=texture(uTex,vUv);
  float metal=uMetal, rough=uRough;
  if(uHasMR==1){ vec4 mr=texture(uMR,vUv); rough*=mr.g; metal*=mr.b; }
  rough=clamp(rough,0.05,1.);
  vec3 alb=bc.rgb;
  vec3 F0=mix(vec3(0.04),alb,metal);
  float NV=max(dot(N,V),1e-3);
  vec3 F=F0+(1.-F0)*pow(1.-NV,5.)*(1.-rough*0.8);
  vec3 R=reflect(-V,N);
  vec3 spec=sky(R, rough*8.);
  if(uKind==1){
    vec2 suv=gl_FragCoord.xy/uRes;
    spec=textureLod(uRefl,suv,rough*5.${TOUCH ? '+1.7' : ''}).rgb; if(uRough>2.){ spec=vec3(0.); float ws=0.; vec2 px=9./uRes;                    // galeri zemini: yumusak, saten yansima
      for(int i=-1;i<=1;i++) for(int j=-2;j<=2;j++){ float w=exp(-float(i*i)*0.7-float(j*j)*0.35); spec+=min(textureLod(uRefl,suv+vec2(float(i),float(j))*0.85*px,2.7).rgb,vec3(4.))*w; ws+=w; } spec*=0.7/ws; }
    F=max(F0+(1.-F0)*pow(1.-NV,5.), vec3(0.42));
  }
  vec3 diffEnv=sky(N,9.)*0.55+vec3(0.03,0.022,0.06);
  vec3 dl=vec3(0.), sl=vec3(0.);
  for(int i=0;i<${NL};i++){
    vec3 L=uLP[i]-vPos; float d2=dot(L,L); L*=inversesqrt(d2);
    float att=1./(1.+d2*0.5); float nl=max(dot(N,L),0.);
    dl+=uLC[i]*nl*att;
    vec3 H=normalize(L+V); float sp=pow(max(dot(N,H),0.), 2./(rough*rough+0.002));
    sl+=uLC[i]*sp*att*nl;
  }
  vec3 col=alb*(1.-metal)*(diffEnv+dl) + F*spec + F0*sl*0.06*(1.-rough) + alb*metal*dl*0.18 + uEmis;
  float a=bc.a;
  if(uKind==4){ float k=1.-NV; vec3 flip=mix(alb,vec3(0.75,0.10,0.62),smoothstep(0.15,0.55,k)*0.55); flip=mix(flip,vec3(0.05,0.62,0.95),smoothstep(0.5,0.95,k)*0.8);
    float cf=0.05+0.95*pow(k,5.); vec3 coat=sky(R,4.5)*cf*1.3+sl*0.10;
    col=flip*(diffEnv*1.5+dl*0.55)+flip*sky(R,5.5)*0.9+coat; }
  if(uKind==8){ float cc=texture(uMR,vUv).r; float cf=(0.04+0.96*pow(1.-NV,5.))*cc;                      // sergi araci: metalik boya + vernik + isik dokusu
    col=alb*(1.-metal)*(diffEnv*1.2+dl*0.55)+F0*metal*(diffEnv*0.45+dl*0.13+sky(R,4.+rough*5.)*0.9+studio(R,0.05+rough*0.45)*1.15)+F0*sl*0.08*(1.-rough)
      +(sky(R,4.)*1.2+studio(R,0.03)*1.2+sl*0.25)*cf+texture(uEm,vUv).rgb*3.; }
  if(uKind==9){ vec2 q=max(abs(vUv)-vec2(0.62,0.50),0.)/vec2(0.38,0.50); float k=1.-clamp(length(q),0.,1.); col=vec3(0.004,0.004,0.008); a=0.88*k*k*(3.-2.*k); }      // temas golgesi
  if(uKind==2){ float fr=pow(1.-NV,3.); col=F*spec*1.4+alb*dl*0.03+vec3(0.01,0.015,0.03)+uEmis*(0.35+fr); a=0.10+0.65*fr; }
  if(uKind==3){ float fr=pow(1.-NV,1.6); float scan=0.75+0.25*sin(uTime*2.5+vPos.z*28.);
    col=uEmis*(0.02+1.5*fr*fr+0.25*step(0.92,fract(vPos.z*6.+uTime*0.6)))*scan; a=1.; }
  if(uKind==5){ float fr=pow(1.-NV,5.); col=F*spec*0.5+vec3(0.012,0.02,0.035); a=0.10+0.30*fr; }
  if(uKind==6){ float on=step(vUv.x,uK); col=mix(vec3(0.1,0.85,1.),vec3(1.,0.40,0.06),smoothstep(0.15,0.8,vUv.x))*(0.22+3.6*on); }
  if(uKind==7){ float f=pow(1.-vUv.y,1.6)*(0.85+0.15*sin(uTime*37.+vPos.x*9.+vPos.y*7.)); col=mix(vec3(0.45,0.2,1.),vec3(1.,0.55,0.18),pow(1.-vUv.y,2.))*f*uK*2.6; a=1.; }
  if(uKind==10||uKind==11){ vec3 y=min(bc.rgb,vec3(uKind==11?0.90:0.80)); vec3 A=2.43*y-2.51,B=0.59*y-0.03;                         // calisma: ton eslemesinin tersi, ekranda gorselin kendi rengi cikar
    col=(-B-sqrt(max(B*B-0.56*A*y,0.)))/(2.*A)/1.05; float l=max(bc.r,max(bc.g,bc.b)); a=uKind==11?clamp(0.92+l*1.2,0.,1.):1.; }
  if(uKind==12){ col=bc.rgb*uEmis; a=1.; }
  float dist=length(uCam-vPos); float fg=1.-exp(-dist*0.0032);
  if(uKind>=10) col*=1.-fg*0.35; else if(uKind!=3&&uKind!=7) col=mix(col,uFog,fg*0.75); else col*=1.-fg;
  o=vec4(col,a);
}`;

const FS_TRI = `#version 300 es
out vec2 vUv; void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); vUv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;

const SKY_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 vUv; ${SKY_FN}
uniform vec3 uF; uniform vec3 uR; uniform vec3 uU; uniform vec2 uTan; uniform float uMir; out vec4 o;
void main(){ vec2 c=vUv*2.-1.; vec3 d=normalize(uF+c.x*uTan.x*uR+c.y*uTan.y*uU); d.z*=uMir; o=vec4(sky(d,0.),1.); }`;

const BRIGHT_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 vUv; uniform sampler2D uSrc; uniform float uThr; out vec4 o;
void main(){ vec3 c=texture(uSrc,vUv).rgb; float l=max(c.r,max(c.g,c.b)); float k=max(l-uThr,0.)/max(l,1e-4); o=vec4(min(c*k,vec3(30.)),1.); }`;

const BLUR_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 vUv; uniform sampler2D uSrc; uniform vec2 uDir; out vec4 o;
void main(){ vec3 c=texture(uSrc,vUv).rgb*0.227027;
  c+=(texture(uSrc,vUv+uDir*1.3846).rgb+texture(uSrc,vUv-uDir*1.3846).rgb)*0.316216;
  c+=(texture(uSrc,vUv+uDir*3.2308).rgb+texture(uSrc,vUv-uDir*3.2308).rgb)*0.070270; o=vec4(c,1.); }`;

const COMP_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 vUv; uniform sampler2D uScene; uniform sampler2D uB0; uniform sampler2D uB1; uniform sampler2D uB2; uniform sampler2D uB3;
uniform float uExp; uniform float uFade; out vec4 o;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.,1.); }
void main(){
  vec3 c=texture(uScene,vUv).rgb;
  vec3 b=texture(uB0,vUv).rgb*0.5+texture(uB1,vUv).rgb*0.6+texture(uB2,vUv).rgb*0.8+texture(uB3,vUv).rgb*1.0;
  c=c+b*0.32;
  c=aces(c*uExp);
  vec2 q=vUv-0.5; c*=1.-dot(q,q)*0.55;
  c=pow(c,vec3(1./2.2));
  c*=1.-uFade;
  o=vec4(c,1.);
}`;

let P_SURF, P_SKY, P_BRIGHT, P_BLUR, P_COMP;
try {
  P_SURF = prog(SURF_VS, SURF_FS); P_SKY = prog(FS_TRI, SKY_FS); P_BRIGHT = prog(FS_TRI, BRIGHT_FS);
  P_BLUR = prog(FS_TRI, BLUR_FS); P_COMP = prog(FS_TRI, COMP_FS);
} catch (e) { fail('Gölgelendirici hatası: ' + e.message); console.error(e); return; }

// ------------------------------------------------------------------ geometry
function vao(pos, nrm, uv, idx) {
  const v = gl.createVertexArray(); gl.bindVertexArray(v);
  [[pos, 3], [nrm, 3], [uv, 2]].forEach(([arr, n], i) => {
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 0, 0);
  });
  if (idx) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); }
  gl.bindVertexArray(null); return v;
}
const batches = DATA.geo.map(g => ({ mat: DATA.mats[g.mat], key: g.mat, n: g.n, idx: !!g.idx, vao: vao(f32(g.pos), f32(g.nrm), f32(g.uv), g.idx ? u32(g.idx) : null) }));
if (HALF === false) console.warn('HDR yok');
const LF = DATA.lift, LC0 = LF.cfg;
const liftParts = LF.parts.map(g => ({ role: g.role, mat: DATA.mats[g.mat], key: g.mat, n: g.n, vao: vao(f32(g.pos), f32(g.nrm), f32(g.uv)) }));
const holoPos = f32(DATA.holo.pos), holoNrm = f32(DATA.holo.nrm);
const holoVao = vao(holoPos, holoNrm, new Float32Array(DATA.holo.n * 2));
const emptyVao = gl.createVertexArray();
const DUMMY = (() => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255])); return t; })();

// ------------------------------------------------------------------ textures
const TEX = {};
function loadTex(name, url, srgb) {
  return new Promise((res) => { const im = new Image(); im.onload = () => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, im);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wrap = name === 'sky' ? gl.CLAMP_TO_EDGE : gl.REPEAT;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, name === 'sky' ? gl.REPEAT : wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    const af = gl.getExtension('EXT_texture_filter_anisotropic');
    if (af && name !== 'sky') gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    TEX[name] = t; im.onload = im.onerror = null; im.src = ''; res(); }; im.onerror = () => res(); im.src = url; });
}
const LINEAR_TEX = new Set(['metal_mr', 'dark_mr', 'floor_mr']);

// ------------------------------------------------------------------ framebuffers
function makeTarget(w, h, depth, mips) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, COLOR_FMT, w, h, 0, gl.RGBA, COLOR_TYPE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (depth) { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r); }
  return { t, f, w, h, r: depth ? gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) : null };
}
function makeMSAA(w, h) {
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  const c = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, c);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, COLOR_FMT, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
  const d = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, d);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (!ok) { gl.deleteFramebuffer(f); gl.deleteRenderbuffer(c); gl.deleteRenderbuffer(d); }
  return ok ? { f, w, h, c, d } : null;
}
let W = 0, H = 0, T = {}, QS = 1, REFL = true;      // QS: uyarlanir cozunurluk carpani, REFL: zemin yansimasi
function dispose() { for (const t of [T.scene, T.refl, T.bright, ...(T.b || []).flat()]) if (t) { gl.deleteTexture(t.t); gl.deleteFramebuffer(t.f); if (t.r) gl.deleteRenderbuffer(t.r); }
  if (T.msaa) { gl.deleteFramebuffer(T.msaa.f); gl.deleteRenderbuffer(T.msaa.c); gl.deleteRenderbuffer(T.msaa.d); } T = {}; }
function resize() {
  const LOWQ = location.hash.includes('low');
  const dpr = LOWQ ? 0.5 : Math.min(window.devicePixelRatio || 1, 1.5) * QS;
  const w = Math.max(320, Math.floor(innerWidth * dpr)), h = Math.max(200, Math.floor(innerHeight * dpr));
  if (w === W && h === H) return; dispose(); W = w; H = h; cv.width = w; cv.height = h;
  T.msaa = LOWQ ? null : makeMSAA(w, h);
  T.scene = makeTarget(w, h, !T.msaa, false);
  const rd = TOUCH ? 3 : 2; T.refl = makeTarget(Math.max(1, Math.floor(w / rd)), Math.max(1, Math.floor(h / rd)), true, true);
  T.bright = makeTarget(w >> 1, h >> 1, false, false);
  T.b = []; let bw = w >> 1, bh = h >> 1;
  for (let i = 0; i < 4; i++) { bw = Math.max(1, bw >> (i ? 1 : 0)); bh = Math.max(1, bh >> (i ? 1 : 0));
    T.b.push([makeTarget(bw, bh, false, false), makeTarget(bw, bh, false, false)]); if (i === 0) { bw >>= 0; bh >>= 0; } }
}

// ------------------------------------------------------------------ collision data
const CELL = 4;
function grid(flat) {
  const g = new Map(); const n = flat.length / 9;
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const x0 = Math.min(flat[o], flat[o + 3], flat[o + 6]), x1 = Math.max(flat[o], flat[o + 3], flat[o + 6]);
    const y0 = Math.min(flat[o + 1], flat[o + 4], flat[o + 7]), y1 = Math.max(flat[o + 1], flat[o + 4], flat[o + 7]);
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        const k = cx * 100003 + cy; let a = g.get(k); if (!a) { a = []; g.set(k, a); } a.push(o);
      }
  }
  return g;
}
const WALK = f32(DATA.walk), OBST = f32(DATA.obst);
const GW = grid(WALK), GO = grid(OBST);

function groundStatic(x, y, zMax) {
  const a = GW.get(Math.floor(x / CELL) * 100003 + Math.floor(y / CELL)); let best = -Infinity;
  if (!a) return best;
  for (const o of a) {
    const ax = WALK[o], ay = WALK[o + 1], az = WALK[o + 2], bx = WALK[o + 3], by = WALK[o + 4], bz = WALK[o + 5], cx = WALK[o + 6], cy = WALK[o + 7], cz = WALK[o + 8];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy); if (Math.abs(d) < 1e-9) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, l3 = 1 - l1 - l2;
    if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
    const z = l1 * az + l2 * bz + l3 * cz;
    if (z <= zMax && z > best) best = z;
  }
  return best;
}
// ------------------------------------------------------------------ gaz pedali: basinca yukselen platform
const lift = { h: 0, v: 0, a: LC0.a0, on: false, off: 99, thr: 0 };
const pedalLocal = (x, y) => { const lx = (x - LC0.c[0] - LC0.hinge[0]) / Math.cos(lift.a), hw = LC0.w0 + (LC0.w1 - LC0.w0) * lx / LC0.len;
  return lx >= 0 && lx <= LC0.len && Math.abs(y - LC0.c[1]) <= hw ? LC0.rest + lift.h + LC0.hinge[1] + lx * Math.sin(lift.a) + 0.13 : -Infinity; };
const inDisk = (x, y, r) => Math.hypot(x - LC0.c[0], y - LC0.c[1]) < r;
function groundAt(x, y, zMax) {
  let g = groundStatic(x, y, zMax);
  if (inDisk(x, y, LC0.r)) { const d = LC0.rest + lift.h; if (d <= zMax && d > g) g = d; const p = pedalLocal(x, y); if (p <= zMax && p > g) g = p; }
  return g;
}
function updateLift(dt) {
  const p = pl.p, inR = inDisk(p[0], p[1], LC0.r), top = LC0.rest + lift.h, riding = inR && p[2] > top - 0.3 && p[2] < top + 4;
  const s = pedalLocal(p[0], p[1]); lift.on = locked && inR && s > -Infinity && p[2] > s - 0.25 && p[2] < s + 0.35;
  lift.off = lift.on ? 0 : lift.off + dt;
  const wasA = lift.a; lift.a += ((lift.on ? LC0.a1 : LC0.a0) - lift.a) * Math.min(1, dt * (lift.on ? 5 : 3));
  const under = inR && !riding && lift.h > 0.05 && lift.h < 3.2;                                   // altinda biri varken inmez
  const goal = lift.on ? LC0.h : (lift.off < 3 && lift.h > 1 ? lift.h + Math.max(0, lift.v) * 0.4 : 0), d = goal - lift.h;
  const vmax = lift.on ? 6 : 5; let want = Math.sign(d) * Math.min(vmax, Math.sqrt(2 * 1.7 * Math.abs(d))); if (under && want < 0) want = 0;
  lift.v += Math.max(-3.4 * dt, Math.min(2.0 * dt, want - lift.v)); if (Math.abs(d) < 0.01 && Math.abs(lift.v) < 0.12) lift.v = 0;
  const h0 = lift.h; lift.h = Math.max(0, Math.min(LC0.h, lift.h + lift.v * dt)); if (lift.h === 0 && lift.v < 0) lift.v = 0;
  lift.thr += ((lift.on ? 1 : lift.h > 0.05 ? 0.35 : 0.0) - lift.thr) * Math.min(1, dt * 4);
  if (riding) { p[2] += lift.h - h0; if (lift.on && pl.ground) { const s1 = pedalLocal(p[0], p[1]); if (s1 > -Infinity) p[2] = s1; } }
  return riding;
}
function liftWalls(p, ox, oy, riding) {                                                            // korkuluk + pedalin yanlari
  if (riding && lift.h > 0.15) { const dx = p[0] - LC0.c[0], dy = p[1] - LC0.c[1], r = Math.hypot(dx, dy), m = LC0.r - 0.5; if (r > m) { p[0] = LC0.c[0] + dx / r * m; p[1] = LC0.c[1] + dy / r * m; } }
  const s = pedalLocal(p[0], p[1]); if (s > p[2] + STEP && s < p[2] + 2.2) { if (pedalLocal(p[0], oy) <= p[2] + STEP) p[1] = oy; else if (pedalLocal(ox, p[1]) <= p[2] + STEP) p[0] = ox; else { p[0] = ox; p[1] = oy; } }
}
function closestOnTri(p, a, b, c) {      // Ericson, Real-Time Collision Detection 5.1.5
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return a;
  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]]; const d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]; }
  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]; const d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]; }
  const va = d3 * d6 - d5 * d4; if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]; }
  const den = 1 / (va + vb + vc); const v = vb * den, w = vc * den;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}
const RAD = 0.35;
function pushOut(pos) {
  for (let it = 0; it < 2; it++) {
    const seen = new Set();
    for (let cx = Math.floor((pos[0] - 1) / CELL); cx <= Math.floor((pos[0] + 1) / CELL); cx++)
      for (let cy = Math.floor((pos[1] - 1) / CELL); cy <= Math.floor((pos[1] + 1) / CELL); cy++) {
        const a = GO.get(cx * 100003 + cy); if (!a) continue;
        for (const o of a) {
          if (seen.has(o)) continue; seen.add(o);
          const A = [OBST[o], OBST[o + 1], OBST[o + 2]], B = [OBST[o + 3], OBST[o + 4], OBST[o + 5]], C = [OBST[o + 6], OBST[o + 7], OBST[o + 8]];
          for (const hh of [0.75, 1.2, 1.65]) {
            const p = [pos[0], pos[1], pos[2] + hh];
            const q = closestOnTri(p, A, B, C);
            const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
            const d = Math.hypot(dx, dy, dz);
            if (d < RAD) {
              let hx = dx, hy = dy; let hl = Math.hypot(hx, hy);
              if (hl < 1e-4) { const nx = (B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]);
                const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]); hx = nx; hy = ny; hl = Math.hypot(hx, hy); if (hl < 1e-6) continue; }
              const k = (RAD - d) / hl; pos[0] += hx * k; pos[1] += hy * k;
            }
          }
        }
      }
  }
}

// ------------------------------------------------------------------ player
const Z = DATA.zones;
const pl = { p: Z[0].p.slice(), vz: 0, yaw: Z[0].yaw, pitch: Z[0].pitch || 0, ground: true, safe: Z[0].p.slice(), safeT: 0 };
const keys = {};
let locked = false, started = false, fade = 0, fadeTarget = 0, pendingTP = null;
addEventListener('keydown', e => { keys[e.code] = true;
  if (e.code >= 'Digit1' && e.code <= 'Digit8') teleport(+e.code.slice(5) - 1);
  if (e.code === 'Space') e.preventDefault(); });
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
const ov = document.getElementById('ov');
const stick = [0, 0]; let stickId = null, lookId = null, so = [0, 0], lo = [0, 0], touchOn = false;
const joy = document.getElementById('joy'), knob = document.getElementById('knob');
function startTouch() {
  touchOn = locked = started = true; ov.classList.add('hide'); document.body.classList.add('touch', 'geziyor');
  if (!TOUCH) return; const el = document.documentElement;                      // Android: tam ekran + yatay; iPhone desteklemez, sessizce gecilir
  try { const f = el.requestFullscreen && el.requestFullscreen({ navigationUI: 'hide' }); if (f) f.then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape')).catch(() => {}); } catch (e) {}
}
ov.addEventListener('click', e => { if (!ready) return; if (TOUCH || e.pointerType === 'touch' || !cv.requestPointerLock) startTouch(); else cv.requestPointerLock(); });
cv.addEventListener('click', () => { if (started && !locked) cv.requestPointerLock(); });
cv.addEventListener('pointerdown', e => { if (!touchOn) return; closeMenu(); try { cv.setPointerCapture(e.pointerId); } catch (x) {}
  if (e.clientX < innerWidth * 0.45 && stickId === null) { stickId = e.pointerId; so = [e.clientX, e.clientY]; joy.style.transform = `translate(${so[0]}px,${so[1]}px)`; joy.classList.add('on'); knob.style.transform = ''; }
  else if (lookId === null) { lookId = e.pointerId; lo = [e.clientX, e.clientY]; } });
cv.addEventListener('pointermove', e => { if (!touchOn) return;
  if (e.pointerId === stickId) { const dx = e.clientX - so[0], dy = e.clientY - so[1], d = Math.hypot(dx, dy), k = d > 52 ? 52 / d : 1; knob.style.transform = `translate(${dx * k}px,${dy * k}px)`;
    const m = d < 7 ? 0 : d > 84 ? RUN_SPEED / WALK_SPEED : Math.min(1, (d - 7) / 40); stick[0] = d ? dx / d * m : 0; stick[1] = d ? -dy / d * m : 0; joy.classList.toggle('kos', d > 84); }
  else if (e.pointerId === lookId) { const k = 2.6 / Math.max(420, Math.min(innerWidth, 900)); pl.yaw -= (e.clientX - lo[0]) * k; pl.pitch = Math.max(-1.45, Math.min(1.45, pl.pitch - (e.clientY - lo[1]) * k)); lo = [e.clientX, e.clientY]; } });
function relPointer(e) { if (e.pointerId === stickId) { stickId = null; stick[0] = stick[1] = 0; joy.classList.remove('on', 'kos'); } if (e.pointerId === lookId) lookId = null; }
for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) cv.addEventListener(n, relPointer);
const menu = document.getElementById('menu'), bJump = document.getElementById('bzip'), bMenu = document.getElementById('bmenu');
function closeMenu() { menu.classList.remove('on'); }
bJump.addEventListener('pointerdown', e => { e.preventDefault(); keys.Space = true; }); for (const n of ['pointerup', 'pointercancel', 'pointerleave']) bJump.addEventListener(n, () => { keys.Space = false; });
bMenu.addEventListener('click', () => menu.classList.toggle('on'));
Z.forEach((z, i) => { const b = document.createElement('button'); b.innerHTML = `<i>${i + 1}</i>${z.name}`; b.addEventListener('click', () => { closeMenu(); teleport(i); }); menu.appendChild(b); });
document.addEventListener('contextmenu', e => { if (touchOn) e.preventDefault(); }); for (const n of ['gesturestart', 'dblclick']) document.addEventListener(n, e => { if (touchOn) e.preventDefault(); });
document.addEventListener('pointerlockchange', () => { if (touchOn) return; locked = document.pointerLockElement === cv;
  ov.classList.toggle('hide', locked); if (locked) started = true; });
document.addEventListener('mousemove', e => { if (!locked || touchOn) return;
  pl.yaw -= e.movementX * 0.0022; pl.pitch = Math.max(-1.45, Math.min(1.45, pl.pitch - e.movementY * 0.0022)); });
function teleport(i) { if (!Z[i]) return; pendingTP = i; fadeTarget = 1; }
function doTeleport(i) { pl.p = Z[i].p.slice(); pl.yaw = Z[i].yaw; pl.pitch = Z[i].pitch || 0; pl.vz = 0; pl.safe = pl.p.slice(); }

const zoneEl = document.getElementById('zone'); let curZone = '', zoneTimer = 0;
function zoneOf(p) {
  const [x, y] = p;
  if (x < -44) return 'GİRİŞ IŞIK TÜNELİ';
  if (x > 78) return 'TASARIM GALERİSİ';
  if (x > -37 && x < -3 && Math.abs(y) < 17) return 'GAZ PEDALI';
  if (Math.abs(x - 10) < 6 && Math.abs(y) < 41) return 'ARA TÜNEL';
  if (x > 17 && x < 78 && Math.abs(y) < 18) return 'DEV ARAÇ';
  if (y > 40 && x > -28 && x < 49) return 'SERGİ A';
  if (y < -40 && x > -28 && x < 49) return 'SERGİ B';
  return 'KÖPRÜ';
}

const WALK_SPEED = 6.0, RUN_SPEED = 12.5, EYE = 1.7, STEP = 0.55, GRAV = 20, JUMP = 5.6;
let vel = [0, 0];
function update(dt) {
  const riding = updateLift(dt);
  const fw = [Math.cos(pl.yaw), Math.sin(pl.yaw)], rt = [Math.sin(pl.yaw), -Math.cos(pl.yaw)];
  let mx = 0, my = 0;
  if (keys.KeyW || keys.ArrowUp) { mx += fw[0]; my += fw[1]; }
  if (keys.KeyS || keys.ArrowDown) { mx -= fw[0]; my -= fw[1]; }
  if (keys.KeyD || keys.ArrowRight) { mx += rt[0]; my += rt[1]; }
  if (keys.KeyA || keys.ArrowLeft) { mx -= rt[0]; my -= rt[1]; }
  const ml = Math.hypot(mx, my); const sp = (keys.ShiftLeft || keys.ShiftRight) ? RUN_SPEED : WALK_SPEED;
  let tx = ml > 0 ? mx / ml * sp : 0, ty = ml > 0 ? my / ml * sp : 0;
  if (stick[0] || stick[1]) { tx = (fw[0] * stick[1] + rt[0] * stick[0]) * WALK_SPEED; ty = (fw[1] * stick[1] + rt[1] * stick[0]) * WALK_SPEED; }
  const acc = pl.ground ? 12 : 3; vel[0] += (tx - vel[0]) * Math.min(1, acc * dt); vel[1] += (ty - vel[1]) * Math.min(1, acc * dt);
  const sub = Math.max(1, Math.ceil(Math.hypot(vel[0], vel[1]) * dt / 0.25));
  for (let s = 0; s < sub; s++) {
    const ox = pl.p[0], oy = pl.p[1];
    pl.p[0] += vel[0] * dt / sub; pl.p[1] += vel[1] * dt / sub;
    if (!(riding && lift.h > 0.15)) pushOut(pl.p);
    liftWalls(pl.p, ox, oy, riding);
    // do not walk up onto something taller than a step
    const g = groundAt(pl.p[0], pl.p[1], pl.p[2] + STEP);
    if (pl.ground && g === -Infinity && false) { pl.p[0] = ox; pl.p[1] = oy; }
  }
  if (pl.ground && (keys.Space)) { pl.vz = JUMP; pl.ground = false; }
  const g = groundAt(pl.p[0], pl.p[1], pl.p[2] + STEP);
  if (pl.vz <= 0 && g > -Infinity && pl.p[2] <= g + 0.06) {
    pl.p[2] += (g - pl.p[2]) * Math.min(1, dt * 18); if (Math.abs(g - pl.p[2]) < 0.01) pl.p[2] = g;
    pl.vz = 0; pl.ground = true;
  } else {
    pl.vz -= GRAV * dt; pl.p[2] += pl.vz * dt; pl.ground = false;
    if (g > -Infinity && pl.p[2] < g) { pl.p[2] = g; pl.vz = 0; pl.ground = true; }
  }
  // remember a safe spot (well inside a walkable surface)
  pl.safeT += dt;
  if (pl.ground && pl.safeT > 0.3 && !(riding && lift.h > 0.15)) { pl.safeT = 0; const r = 1.4; let ok = true;
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]]) if (groundAt(pl.p[0] + dx, pl.p[1] + dy, pl.p[2] + STEP) < pl.p[2] - 1) { ok = false; break; }
    if (ok) pl.safe = pl.p.slice(); }
  if (pl.p[2] < -30 && fadeTarget === 0) { pendingTP = -1; fadeTarget = 1; }
  const zn = zoneOf(pl.p);
  if (zn !== curZone) { curZone = zn; zoneEl.textContent = zn; zoneEl.style.opacity = 1; zoneTimer = 2.6; }
  if (zoneTimer > 0) { zoneTimer -= dt; if (zoneTimer <= 0) zoneEl.style.opacity = 0; }
}

// ------------------------------------------------------------------ render
const LP = new Float32Array(NL * 3), LC = new Float32Array(NL * 3), LA = DATA.lights.map(l => l.slice());
function pickLights(e) {
  LA[LF.light][2] = LC0.rest + lift.h + 5.8;
  if (LA.length <= NL) { LA.forEach((l, i) => { LP.set(l.slice(0, 3), i * 3); LC.set(l.slice(3, 6), i * 3); }); return; }
  const s = LA.map(l => ({ l, s: Math.max(l[3], l[4], l[5]) / (40 + (l[0] - e[0]) ** 2 + (l[1] - e[1]) ** 2 + (l[2] - e[2]) ** 2) })).sort((a, b) => b.s - a.s), cut = s[NL].s;
  for (let i = 0; i < NL; i++) { const w = Math.min(1, (s[i].s / cut - 1) * 1.6); LP.set(s[i].l.slice(0, 3), i * 3); LC.set([s[i].l[3] * w, s[i].l[4] * w, s[i].l[5] * w], i * 3); }
}
const FOG = [0.10, 0.045, 0.16];
let tNow = 0;

function drawFS() { gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
function bindTex(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }

function drawSky(cam, mir) {
  gl.useProgram(P_SKY.p); gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
  bindTex(0, TEX.sky); gl.uniform1i(P_SKY.u.uSky, 0); gl.uniform1f(P_SKY.u.uSkyStr, 1.25);
  gl.uniform3fv(P_SKY.u.uF, cam.f); gl.uniform3fv(P_SKY.u.uR, cam.r); gl.uniform3fv(P_SKY.u.uU, cam.u);
  gl.uniform2f(P_SKY.u.uTan, cam.tanX, cam.tanY); gl.uniform1f(P_SKY.u.uMir, mir ? -1 : 1);
  drawFS(); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
}
let MZ = 0;      // yansima duzlemi: 0 adalar, galeride kendi zemini
function drawScene(VP, camPos, reflPass, res) {
  const u = P_SURF.u; gl.useProgram(P_SURF.p);
  gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniformMatrix4fv(u.uModel, false, M.ident());
  gl.uniform3fv(u.uCam, camPos); gl.uniform1f(u.uClip, reflPass ? MZ - 0.03 : -1e9); gl.uniform1f(u.uTime, tNow);
  gl.uniform3fv(u.uLP, LP); gl.uniform3fv(u.uLC, LC); gl.uniform3fv(u.uFog, FOG); gl.uniform2f(u.uRes, res[0], res[1]);
  bindTex(0, TEX.sky); gl.uniform1i(u.uSky, 0); gl.uniform1f(u.uSkyStr, 1.25);
  bindTex(3, reflPass ? DUMMY : T.refl.t); gl.uniform1i(u.uRefl, 3);
  gl.uniform1i(u.uTex, 1); gl.uniform1i(u.uMR, 2); gl.uniform1i(u.uEm, 4); bindTex(4, DUMMY); gl.uniform1i(u.uNM, 5); bindTex(5, DUMMY);
  gl.disable(gl.CULL_FACE);
  const drawB = b => {
    const m = b.mat;
    if (reflPass && (m.kind === 1 || m.kind === 8 || m.kind === 9)) return;      // araclar yansimaya cizilmez (platformlari altlarini kapatiyor)
    const tr = m.kind === 2 || m.kind === 5 || m.kind === 9 || m.kind >= 11;
    if (tr) { gl.enable(gl.BLEND); if (m.kind === 12) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
    gl.uniform4fv(u.uBase, m.base); gl.uniform1f(u.uMetal, m.metal); gl.uniform1f(u.uRough, m.rough);
    gl.uniform3fv(u.uEmis, m.emis); gl.uniform1i(u.uKind, m.kind === 1 && (!REFL || (m.mz || 0) !== MZ) ? 0 : m.kind);
    gl.uniform1i(u.uHasTex, m.tex && TEX[m.tex] ? 1 : 0); if (m.tex && TEX[m.tex]) bindTex(1, TEX[m.tex]);
    gl.uniform1i(u.uHasMR, m.mr && TEX[m.mr] ? 1 : 0); if (m.mr && TEX[m.mr]) bindTex(2, TEX[m.mr]);
    if (m.em && TEX[m.em]) bindTex(4, TEX[m.em]);
    gl.uniform1i(u.uHasNM, m.nm && TEX[m.nm] ? 1 : 0); if (m.nm && TEX[m.nm]) bindTex(5, TEX[m.nm]);
    if (m.bob) { const o = M.ident(); o[14] = m.bob * Math.sin(tNow * 0.9); gl.uniformMatrix4fv(u.uModel, false, o); }
    gl.bindVertexArray(b.vao); if (b.idx) gl.drawElements(gl.TRIANGLES, b.n, gl.UNSIGNED_INT, 0); else gl.drawArrays(gl.TRIANGLES, 0, b.n);
    if (m.bob) gl.uniformMatrix4fv(u.uModel, false, M.ident());
    if (tr) { gl.disable(gl.BLEND); gl.depthMask(true); }
  };
  const X = LC0.c[0], Y = LC0.c[1], Zt = LC0.rest + lift.h, rise = Math.min(1, lift.h / 2.5), c = Math.cos(lift.a), s = Math.sin(lift.a);
  const MD = { disk: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, X, Y, Zt, 1], pedal: [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, X + LC0.hinge[0], Y, Zt + LC0.hinge[1], 1],
    rail: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, rise, 0, X, Y, Zt, 1], flame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.3 + 3.2 * lift.thr, 0, X, Y, Zt - 0.55, 1] }; MD.gauge = MD.disk;
  const drawLift = glass => { for (const b of liftParts) { const tr = b.mat.kind === 5 || b.mat.kind === 7; if (tr !== glass || (b.role === 'rail' && rise < 0.02) || (b.role === 'flame' && lift.thr < 0.02)) continue;
      gl.uniformMatrix4fv(u.uModel, false, new Float32Array(MD[b.role])); gl.uniform1f(u.uK, b.role === 'gauge' ? lift.h / LC0.h : lift.thr);
      if (b.mat.kind === 7) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false); drawB(b); gl.disable(gl.BLEND); gl.depthMask(true); } else drawB(b); }
    gl.uniformMatrix4fv(u.uModel, false, M.ident()); };
  drawLift(false); for (const b of batches) drawB(b); drawLift(true);
  // hologram cars (additive)
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  gl.uniform1i(u.uKind, 3); gl.uniform3fv(u.uEmis, [0.25, 1.6, 2.2]); gl.uniform1i(u.uHasTex, 0); gl.uniform1i(u.uHasMR, 0);
  gl.uniform4fv(u.uBase, [1, 1, 1, 1]);
  gl.bindVertexArray(holoVao);
  for (const c of DATA.cars) {
    const a = c[3] + tNow * 0.25; const ca = Math.cos(a), sa = Math.sin(a);
    const mdl = new Float32Array([ca, sa, 0, 0, -sa, ca, 0, 0, 0, 0, 1, 0, c[0], c[1], c[2], 1]);
    gl.uniformMatrix4fv(u.uModel, false, mdl); gl.drawArrays(gl.TRIANGLES, 0, DATA.holo.n);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);
}

function camera() {
  const e = [pl.p[0], pl.p[1], pl.p[2] + EYE];
  const cp = Math.cos(pl.pitch);
  const f = [Math.cos(pl.yaw) * cp, Math.sin(pl.yaw) * cp, Math.sin(pl.pitch)];
  let r = [f[1], -f[0], 0]; const rl = Math.hypot(r[0], r[1]); r = [r[0] / rl, r[1] / rl, 0];
  const uu = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const asp = W / H, fov = Math.min(92 * Math.PI / 180, Math.max(74 * Math.PI / 180, 2 * Math.atan(0.62 / asp)));
  const proj = M.persp(fov, asp, 0.08, 1800);
  const view = M.look(e, [e[0] + f[0], e[1] + f[1], e[2] + f[2]], [0, 0, 1]);
  return { e, f, r, u: uu, tanY: Math.tan(fov / 2), tanX: Math.tan(fov / 2) * asp, VP: M.mul(proj, view), VPm: M.mul(M.mul(proj, view), MIRROR) };
}

function blit(src, dst, w, h) {
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
  gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
}
function pass(prg, target, setup) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.f : null);
  gl.viewport(0, 0, target ? target.w : W, target ? target.h : H);
  gl.useProgram(prg.p); setup(prg.u); drawFS();
}

function frame(cam) {
  MZ = pl.p[0] > 84 && pl.p[2] > 1.6 ? 3 : 0; MIRROR[14] = 2 * MZ; cam.VPm = M.mul(cam.VP, MIRROR);
  pickLights(cam.e);
  // 1) planar reflection of everything above z=0
  if (REFL) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, T.refl.f); gl.viewport(0, 0, T.refl.w, T.refl.h);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawSky(cam, true);
  drawScene(cam.VPm, [cam.e[0], cam.e[1], 2 * MZ - cam.e[2]], true, [T.refl.w, T.refl.h]);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.refl.t); gl.generateMipmap(gl.TEXTURE_2D); }
  // 2) main HDR pass
  const main = T.msaa || T.scene;
  gl.bindFramebuffer(gl.FRAMEBUFFER, main.f); gl.viewport(0, 0, W, H);
  gl.enable(gl.DEPTH_TEST); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawSky(cam, false);
  drawScene(cam.VP, cam.e, false, [W, H]);
  if (T.msaa) blit(T.msaa.f, T.scene.f, W, H);
  gl.disable(gl.DEPTH_TEST);
  // 3) bloom
  pass(P_BRIGHT, T.bright, u => { bindTex(0, T.scene.t); gl.uniform1i(u.uSrc, 0); gl.uniform1f(u.uThr, 1.25); });
  let src = T.bright;
  for (let i = 0; i < 4; i++) {
    const [a, b] = T.b[i];
    pass(P_BLUR, a, u => { bindTex(0, src.t); gl.uniform1i(u.uSrc, 0); gl.uniform2f(u.uDir, 1 / a.w, 0); });
    pass(P_BLUR, b, u => { bindTex(0, a.t); gl.uniform1i(u.uSrc, 0); gl.uniform2f(u.uDir, 0, 1 / b.h); });
    src = b;
  }
  // 4) composite to screen
  pass(P_COMP, null, u => {
    bindTex(0, T.scene.t); gl.uniform1i(u.uScene, 0);
    for (let i = 0; i < 4; i++) { bindTex(1 + i, T.b[i][1].t); gl.uniform1i(u['uB' + i], 1 + i); }
    gl.uniform1f(u.uExp, 1.05); gl.uniform1f(u.uFade, fade);
  });
  gl.enable(gl.DEPTH_TEST);
}

// ------------------------------------------------------------------ main loop
let ready = false, last = performance.now(), fpsT = 0, fpsN = 0, fps = 0;
const hud = document.getElementById('hud');
let qN = 0, qT = 0, qSkip = 3;
function adapt(raw) {                                                         // yavas cihazda once cozunurluk, en son zemin yansimasi kisilir
  if (raw > 0.4 || !started) { qN = qT = 0; return; } qN++; qT += raw; if (qT < 1.6) return; const f = qN / qT; qN = qT = 0; if (qSkip-- > 0) return; qSkip = 0;
  const lo = TOUCH ? 0.62 : 0.6; if (f < 27) { if (QS > lo) QS = Math.max(lo, QS * (f < 18 ? 0.75 : 0.87)); else if (f < 21 && REFL) REFL = false; qSkip = 1; }
}
function loop(now) {
  const raw = (now - last) / 1000, dt = Math.min(0.1, raw); last = now; adapt(raw); tNow += dt;
  resize();
  if (locked) update(dt);
  if (fadeTarget > 0) { fade = Math.min(1, fade + dt * 4); if (fade >= 1) {
      if (pendingTP === -1) { pl.p = pl.safe.slice(); pl.vz = 0; } else if (pendingTP !== null) doTeleport(pendingTP);
      pendingTP = null; fadeTarget = 0; } }
  else fade = Math.max(0, fade - dt * 2.5);
  frame(camera());
  fpsN++; fpsT += dt; if (fpsT > 0.5) { fps = Math.round(fpsN / fpsT); fpsN = 0; fpsT = 0;
    hud.textContent = `WASD yürü · Shift koş · Boşluk zıpla · 1–8 bölgeler · Esc menü   |   ${fps} fps`; }
  requestAnimationFrame(loop);
}
BIN = null; window.BIN = null;
const todo = Object.entries(DATA.tex), total = todo.length, lt = document.getElementById('load'), bar = document.getElementById('bar'); let done = 0;
const worker = async () => { while (todo.length) { const [k, v] = todo.shift(), url = v.startsWith('data:') ? v : DATA.kok + v, lin = !LINEAR_TEX.has(k) && !k.endsWith('_mr') && !k.endsWith('_nrm');
  await loadTex(k, url, lin); if (!TEX[k]) await loadTex(k, url + (url.startsWith('data:') ? '' : '&t=1'), lin); done++;
  const p = DATA.kok ? 45 + 55 * done / total : 100 * done / total; lt.textContent = `Yükleniyor… %${Math.round(p)}`; if (bar) bar.style.width = p + '%'; } };
Promise.all(Array.from({ length: TOUCH ? 3 : 8 }, worker)).then(() => { if (!TEX.sky) { fail('Görseller yüklenemedi. Bağlantını kontrol edip sayfayı yenile.'); return; }
  document.body.classList.add('hazir');
  ready = true; document.getElementById('load').textContent = `${DATA.tris.toLocaleString('tr-TR')} üçgen · hazır`;
  resize(); requestAnimationFrame(loop);
});
window.__vr = { stick, info: () => ({ W, H, QS, REFL, NL, HALF, msaa: !!T.msaa, fps }), pl, lift, teleport: i => doTeleport(i), keys, setLocked: v => { locked = v; started = v; ov.classList.toggle('hide', v); }, groundAt };
})();
