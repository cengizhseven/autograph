'use strict';
(function () {
const cv = document.getElementById('c');
const GOZLUK = /OculusBrowser|Quest|Pico|Wolvic|VIVE/i.test(navigator.userAgent);      // tek basina calisan VR gozluk tarayicisi
const gl = cv.getContext('webgl2', { xrCompatible: GOZLUK, antialias: false, alpha: false, powerPreference: 'high-performance' });
const errBox = document.getElementById('err');
function fail(msg) { errBox.style.display = 'flex'; errBox.textContent = msg; }
if (!gl) { fail('Bu tarayıcı WebGL2 desteklemiyor. Lütfen Chrome kullan.'); return; }
const TOUCH = GOZLUK || matchMedia('(pointer: coarse)').matches || location.hash.includes('mobil');      // telefon/tablet: dokunmatik kontrol + hafif kalite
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

// XR surumu ayni goruntuyu verir: gereksiz discard yok (erken derinlik testi calisir), isigin degmedigi yuzeyde hesap atlanir
const surfFS = (NL, XR, KIND) => `#version 300 es
precision highp float; precision highp sampler2D;
in vec3 vPos; in vec3 vNrm; in vec2 vUv;
${SKY_FN}
uniform sampler2D uEm; uniform sampler2D uNM; uniform int uHasNM; uniform vec4 uBase; uniform sampler2D uTex; uniform int uHasTex; uniform sampler2D uMR; uniform int uHasMR;
uniform float uMetal; uniform float uRough; uniform vec3 uEmis; ${KIND === undefined ? 'uniform int uKind;' : 'const int uKind=' + KIND + ';'}
uniform vec3 uCam; uniform sampler2D uRefl; uniform vec2 uRes; uniform float uClip; uniform float uTime; uniform float uK;
uniform vec3 uLP[${NL}]; uniform vec3 uLC[${NL}];
uniform vec3 uFog;${XR ? ` uniform float uLR[${NL}];` : ''}
out vec4 o;
// aracin boyasinda gorunen studyo isiklari: tepede uzun softbox, yanlarda ince seritler, altta platformun turkuazi
vec3 studio(vec3 R,float w){ float up=smoothstep(0.30-w,0.55+w,R.z); float t=(R.x*0.7071+R.y*0.7071)/max(R.z,0.15);
  float top=up*(1.-smoothstep(0.42-w,0.50+w*2.,abs(t))); float side=1.-smoothstep(0.02,0.05+w,abs(R.z-0.20)); float low=1.-smoothstep(0.03,0.08+w,abs(R.z+0.16));
  return vec3(1.,0.96,0.92)*top*1.25+vec3(0.80,0.88,1.)*side*0.42+vec3(0.08,0.75,0.95)*low*0.10; }
void main(){
  ${XR ? '' : 'if(vPos.z < uClip) discard;'}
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
    ${XR && TOUCH ? 'float rl=rough*5.+1.; vec2 re=0.5*exp2(rl)/vec2(textureSize(uRefl,0)); spec=0.25*(textureLod(uRefl,suv+re,rl).rgb+textureLod(uRefl,suv-re,rl).rgb+textureLod(uRefl,suv+vec2(re.x,-re.y),rl).rgb+textureLod(uRefl,suv+vec2(-re.x,re.y),rl).rgb);' : `spec=textureLod(uRefl,suv,rough*5.${TOUCH ? '+1.7' : ''}).rgb;`} if(uRough>2.){ spec=vec3(0.); float ws=0.; vec2 px=9./uRes;                    // galeri zemini: yumusak, saten yansima
      for(int i=-1;i<=1;i++) for(int j=-2;j<=2;j++){ float w=exp(-float(i*i)*0.7-float(j*j)*0.35); spec+=min(textureLod(uRefl,suv+vec2(float(i),float(j))*0.85*px,2.7).rgb,vec3(4.))*w; ws+=w; } spec*=0.7/ws; }
    F=max(F0+(1.-F0)*pow(1.-NV,5.), vec3(0.42));
  }
  vec3 diffEnv=sky(N,9.)*0.55+vec3(0.03,0.022,0.06);
  vec3 dl=vec3(0.), sl=vec3(0.);${XR ? ' float nv0=dot(N,V), us=2./(rough*rough+0.002);' : ''}
  for(int i=0;i<${NL};i++){
    vec3 L=uLP[i]-vPos; float d2=dot(L,L);${XR ? ' if(d2>uLR[i]) continue;' : ''} L*=inversesqrt(d2);
    float att=1./(1.+d2*0.5); float nl=max(dot(N,L),0.);${XR ? ' if(nl<=0.) continue;' : ''}
    dl+=uLC[i]*nl*att;
    ${XR ? 'float sp=pow(max((nl+nv0)*inversesqrt(max(2.+2.*dot(L,V),1e-8)),0.),us);' : 'vec3 H=normalize(L+V); float sp=pow(max(dot(N,H),0.), 2./(rough*rough+0.002));'}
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

const compFS = XR => `#version 300 es
precision highp float; precision highp sampler2D; in vec2 vUv; uniform sampler2D uScene; uniform sampler2D uB0; uniform sampler2D uB1; uniform sampler2D uB2; uniform sampler2D uB3;
${XR ? 'uniform vec2 uMrk; ' : ''}uniform float uExp; uniform float uFade; out vec4 o;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.,1.); }
void main(){
  vec3 c=texture(uScene,vUv).rgb;
  vec3 b=texture(uB0,vUv).rgb*0.5+texture(uB1,vUv).rgb*0.6+texture(uB2,vUv).rgb*0.8+texture(uB3,vUv).rgb*1.0;
  c=c+b*0.32;
  c=aces(c*uExp);
  vec2 q=vUv-0.5${XR ? '+uMrk' : ''}; c*=1.-dot(q,q)*0.55;
  c=pow(c,vec3(1./2.2));
  c*=1.-uFade;
  o=vec4(c,1.);
}`;

let P_XS = {}, P_XCOMP = null, P_SURF, P_SKY, P_BRIGHT, P_BLUR, P_COMP;
try {
  P_SURF = prog(SURF_VS, surfFS(NL, false)); P_SKY = prog(FS_TRI, SKY_FS); P_BRIGHT = prog(FS_TRI, BRIGHT_FS);
  P_BLUR = prog(FS_TRI, BLUR_FS); P_COMP = prog(FS_TRI, compFS(false));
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
const sinir = p => { const k = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (let i = 0; i < p.length; i += 3) for (let j = 0; j < 3; j++) { const v = p[i + j]; if (v < k[j]) k[j] = v; if (v > k[j + 3]) k[j + 3] = v; } return k; };
function gorunur(k, m) {                                                       // kutu gorus alaninin tamamen disindaysa false
  const d = [0, 0, 0, 0, 0]; for (let i = 0; i < 8; i++) { const x = k[i & 1 ? 3 : 0], y = k[i & 2 ? 4 : 1], z = k[i & 4 ? 5 : 2], X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13], w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (X < -w) d[0]++; if (X > w) d[1]++; if (Y < -w) d[2]++; if (Y > w) d[3]++; if (w < 0) d[4]++; } return !d.includes(8); }
// gozlukte 55 m'den uzaktaki sergi araclari: 5 cm'lik ayrinti orada bir pikselden kucuk, ayni gorunur ama cok daha az ucgen
const uzakta = (k, e) => Math.hypot(e[0] - (k[0] + k[3]) / 2, e[1] - (k[1] + k[4]) / 2, e[2] - (k[2] + k[5]) / 2) > 55;
function uzakLod(P, N, U, I, k) { const h = Math.max(0.05, (k[3] - k[0]) / 127, (k[4] - k[1]) / 127, (k[5] - k[2]) / 127), nv = P.length / 3, yer = new Int32Array(nv), m = new Map(), p = [], n = [], u = [], ix = [];
  for (let i = 0; i < nv; i++) { const uv = (Math.floor(U[i * 2] * 16) & 15) * 16 + (Math.floor(U[i * 2 + 1] * 16) & 15), a = ((((P[i * 3] - k[0]) / h | 0) * 128 + ((P[i * 3 + 1] - k[1]) / h | 0)) * 128 + ((P[i * 3 + 2] - k[2]) / h | 0)) * 256 + uv; let j = m.get(a);
    if (j === undefined) { j = p.length / 3; m.set(a, j); p.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); n.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]); u.push(U[i * 2], U[i * 2 + 1]); } yer[i] = j; }
  for (let i = 0; i < I.length; i += 3) { const a = yer[I[i]], b = yer[I[i + 1]], c = yer[I[i + 2]]; if (a !== b && b !== c && a !== c) ix.push(a, b, c); }
  return { n: ix.length, vao: vao(new Float32Array(p), new Float32Array(n), new Float32Array(u), new Uint32Array(ix)) }; }
const batches = DATA.geo.map(g => { const P = f32(g.pos); const N3 = f32(g.nrm), U2 = f32(g.uv), I3 = g.idx ? u32(g.idx) : null, k = sinir(P); return { mat: DATA.mats[g.mat], key: g.mat, n: g.n, idx: !!g.idx, kutu: k, uzak: GOZLUK && I3 && DATA.mats[g.mat].kind === 8 ? uzakLod(P, N3, U2, I3, k) : null, vao: vao(P, N3, U2, I3) }; });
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
const XR = { on: false, var: false, bekle: false, goz: [], a: 0, ang: 0 };      // VR oturumu (asagida)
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
ov.addEventListener('click', e => { if (!ready) return; if (GOZLUK && XR.var && !XR.hata && !(XR.bekle && performance.now() - XR.bas > 6000)) vrBasla(); else if (TOUCH || e.pointerType === 'touch' || !cv.requestPointerLock) startTouch(); else cv.requestPointerLock(); });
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
function doTeleport(i) { pl.p = Z[i].p.slice(); pl.yaw = Z[i].yaw; pl.pitch = Z[i].pitch || 0; pl.vz = 0; pl.safe = pl.p.slice(); if (XR.on) { XR.a = pl.yaw - XR.ang; vel = [0, 0]; } }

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
    if (XR.on && !riding) kenarTut(pl.p, ox, oy);
    // do not walk up onto something taller than a step
    const g = groundAt(pl.p[0], pl.p[1], pl.p[2] + STEP);
    if (pl.ground && g === -Infinity && false) { pl.p[0] = ox; pl.p[1] = oy; }
  }
  if (pl.ground && (keys.Space)) { pl.vz = JUMP; pl.ground = false; }
  const g = groundAt(pl.p[0], pl.p[1], pl.p[2] + STEP);
  if (XR.on && g < pl.p[2] - 1.3 && !inDisk(pl.p[0], pl.p[1], LC0.r)) { pl.vz = 0; pl.ground = true; }      // VR: kenardan sarkinca dusulmez
  else if (pl.vz <= 0 && g > -Infinity && pl.p[2] <= g + 0.06) {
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
  if (zn !== curZone) { curZone = zn; zoneEl.textContent = zn; zoneEl.style.opacity = 1; zoneTimer = 2.6; if (XR.on) bolgeGoster(zn); }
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
const LR = new Float32Array(NL), FOG = [0.10, 0.045, 0.16];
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
function drawScene(VP, camPos, reflPass, res, xr) {
  let u, S0 = null, mdl = M.ident(), uk = 0, gok = false; const ozel = xr && !reflPass, ortak = S => { S0 = S; u = S.u; gl.useProgram(S.p);
  gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniformMatrix4fv(u.uModel, false, mdl); gl.uniform1f(u.uK, uk); if (u.uLR) gl.uniform1fv(u.uLR, LR);
  gl.uniform3fv(u.uCam, camPos); gl.uniform1f(u.uClip, reflPass ? MZ - 0.03 : -1e9); gl.uniform1f(u.uTime, tNow);
  gl.uniform3fv(u.uLP, LP); gl.uniform3fv(u.uLC, LC); gl.uniform3fv(u.uFog, FOG); gl.uniform2f(u.uRes, res[0], res[1]);
  bindTex(0, TEX.sky); gl.uniform1i(u.uSky, 0); gl.uniform1f(u.uSkyStr, 1.25);
  bindTex(3, reflPass ? DUMMY : T.refl.t); gl.uniform1i(u.uRefl, 3);
  gl.uniform1i(u.uTex, 1); gl.uniform1i(u.uMR, 2); gl.uniform1i(u.uEm, 4); bindTex(4, DUMMY); gl.uniform1i(u.uNM, 5); bindTex(5, DUMMY); };
  ortak(ozel ? xsProg(0) : P_SURF);
  gl.disable(gl.CULL_FACE);
  const drawB = b => {
    const m = b.mat;
    if (reflPass && (m.kind === 1 || m.kind === 8 || m.kind === 9)) return;      // araclar yansimaya cizilmez (platformlari altlarini kapatiyor)
    const kind = m.kind === 1 && (!REFL || (m.mz || 0) !== MZ) ? 0 : m.kind; if (ozel) { const S = xsProg(kind); if (S !== S0) ortak(S); }
    const tr = m.kind === 2 || m.kind === 5 || m.kind === 9 || m.kind >= 11;
    if (tr) { gl.enable(gl.BLEND); if (m.kind === 12) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
    gl.uniform4fv(u.uBase, m.base); gl.uniform1f(u.uMetal, m.metal); gl.uniform1f(u.uRough, m.rough);
    gl.uniform3fv(u.uEmis, m.emis); gl.uniform1i(u.uKind, kind);
    gl.uniform1i(u.uHasTex, m.tex && TEX[m.tex] ? 1 : 0); if (m.tex && TEX[m.tex]) bindTex(1, TEX[m.tex]);
    gl.uniform1i(u.uHasMR, m.mr && TEX[m.mr] ? 1 : 0); if (m.mr && TEX[m.mr]) bindTex(2, TEX[m.mr]);
    if (m.em && TEX[m.em]) bindTex(4, TEX[m.em]);
    gl.uniform1i(u.uHasNM, m.nm && TEX[m.nm] ? 1 : 0); if (m.nm && TEX[m.nm]) bindTex(5, TEX[m.nm]);
    if (m.bob) { const o = M.ident(); o[14] = m.bob * Math.sin(tNow * 0.9); gl.uniformMatrix4fv(u.uModel, false, o); }
    if (xr && b.uzak && !XR.isit && uzakta(b.kutu, camPos)) { gl.bindVertexArray(b.uzak.vao); gl.drawElements(gl.TRIANGLES, b.uzak.n, gl.UNSIGNED_INT, 0); return; }
    gl.bindVertexArray(b.vao); if (b.idx) gl.drawElements(gl.TRIANGLES, b.n, gl.UNSIGNED_INT, 0); else gl.drawArrays(gl.TRIANGLES, 0, b.n);
    if (m.bob) gl.uniformMatrix4fv(u.uModel, false, M.ident());
    if (tr) { gl.disable(gl.BLEND); gl.depthMask(true); }
  };
  const X = LC0.c[0], Y = LC0.c[1], Zt = LC0.rest + lift.h, rise = Math.min(1, lift.h / 2.5), c = Math.cos(lift.a), s = Math.sin(lift.a);
  const MD = { disk: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, X, Y, Zt, 1], pedal: [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, X + LC0.hinge[0], Y, Zt + LC0.hinge[1], 1],
    rail: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, rise, 0, X, Y, Zt, 1], flame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.3 + 3.2 * lift.thr, 0, X, Y, Zt - 0.55, 1] }; MD.gauge = MD.disk;
  const drawLift = glass => { for (const b of liftParts) { const tr = b.mat.kind === 5 || b.mat.kind === 7; if (tr !== glass || (b.role === 'rail' && rise < 0.02) || (b.role === 'flame' && lift.thr < 0.02)) continue;
      mdl = new Float32Array(MD[b.role]); uk = b.role === 'gauge' ? lift.h / LC0.h : lift.thr; gl.uniformMatrix4fv(u.uModel, false, mdl); gl.uniform1f(u.uK, uk);
      if (b.mat.kind === 7) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false); drawB(b); gl.disable(gl.BLEND); gl.depthMask(true); } else drawB(b); }
    mdl = M.ident(); gl.uniformMatrix4fv(u.uModel, false, mdl); };
  drawLift(false); for (const b of batches) { if (ozel && !gok && (b.mat.kind === 9 || b.mat.kind === 2 || b.mat.kind >= 11)) { gok = true; gokArka(xr); ortak(S0); } if (!xr || XR.isit || b.mat.bob || gorunur(b.kutu, VP)) drawB(b); } drawLift(true);
  if (!DATA.cars.length) return;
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
  pickLights(cam.lp || cam.e);
  // 1) planar reflection of everything above z=0
  if (REFL && (!cam.xr || batches.some(b => b.mat.kind === 1 && (b.mat.mz || 0) === MZ && gorunur(b.kutu, cam.VP)))) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, T.refl.f); gl.viewport(0, 0, T.refl.w, T.refl.h);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawSky(cam, true);
  drawScene(cam.VPm, [cam.e[0], cam.e[1], 2 * MZ - cam.e[2]], true, [T.refl.w, T.refl.h], cam.xr);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.refl.t); gl.generateMipmap(gl.TEXTURE_2D); }
  // 2) main HDR pass
  const main = T.msaa || T.scene;
  gl.bindFramebuffer(gl.FRAMEBUFFER, main.f); gl.viewport(0, 0, W, H);
  gl.enable(gl.DEPTH_TEST); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (cam.xr) { for (let i = 0; i < NL; i++) LR[i] = 2 * (Math.max(LC[i * 3], LC[i * 3 + 1], LC[i * 3 + 2]) / 0.01 - 1); } else drawSky(cam, false);      // LR: katkisi gorulemeyecek kadar azalan isigin menzili (kare)
  drawScene(cam.VP, cam.e, false, [W, H], cam.xr && cam); if (cam.xr) sahneUI(cam);
  if (T.msaa) { blit(T.msaa.f, T.scene.f, W, H); if (cam.xr) gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]); }
  else if (cam.xr) gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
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
  // 4) composite to screen (VR: iki goz bitince xrKare yapar)
  if (!cam.xr) pass(P_COMP, null, u => sonKur(u, T));
  gl.enable(gl.DEPTH_TEST);
}
function sonKur(u, T) {
  bindTex(0, T.scene.t); gl.uniform1i(u.uScene, 0);
  for (let i = 0; i < 4; i++) { bindTex(1 + i, T.b[i][1].t); gl.uniform1i(u['uB' + i], 1 + i); }
  gl.uniform1f(u.uExp, 1.05); gl.uniform1f(u.uFade, fade);
}

// ------------------------------------------------------------------ VR gozluk (WebXR)
// XR uzayi: metre, Y yukari, -Z ileri. rig matrisi onu haritaya (Z yukari) tasir; pl.p her zaman ziyaretcinin basinin altindaki zemin noktasidir.
const VR_YURU = 3.2, VR_KOS = 7, UIP = {};
const xsProg = k => P_XS[k] || (P_XS[k] = prog(SURF_VS, surfFS(NL, true, k)));      // her yuzey turune ayri, dallanmasiz golgelendirici (sonuc ayni)
let P_XSKY = null;
function gokArka(cam) {                                                              // gokyuzu kati yuzeylerden sonra, yalniz gorundugu yere cizilir
  const u = P_XSKY.u; gl.useProgram(P_XSKY.p); gl.depthMask(false); gl.depthFunc(gl.LEQUAL); bindTex(0, TEX.sky); gl.uniform1i(u.uSky, 0); gl.uniform1f(u.uSkyStr, 1.25); gl.uniform3fv(u.uF, cam.f); gl.uniform3fv(u.uR, cam.r); gl.uniform3fv(u.uU, cam.u);
  gl.uniform2f(u.uTan, cam.tanX, cam.tanY); gl.uniform1f(u.uMir, 1); drawFS(); gl.depthFunc(gl.LESS); gl.depthMask(true);
}
function uiHazirla() {
  if (UIP.p) return;
  P_XCOMP = prog(FS_TRI, compFS(true)); P_XSKY = prog(FS_TRI.replace('0.,1.); }', '1.,1.); }'), SKY_FS);
  Object.assign(UIP, prog(`#version 300 es
layout(location=0) in vec3 aPos; layout(location=2) in vec2 aUv; uniform mat4 uVP; uniform mat4 uModel; out vec2 vUv;
void main(){ vUv=aUv; gl_Position=uVP*uModel*vec4(aPos,1.); }`, `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uTex; uniform int uMode; uniform vec3 uCol; uniform float uFade; uniform float uTime; out vec4 o;
void main(){ vec4 c=vec4(uCol,1.);
  if(uMode==1) c=texture(uTex,vUv);
  if(uMode==2){ float r=length(vUv-0.5)*2.; float h=smoothstep(0.70,0.78,r)*(1.-smoothstep(0.92,1.,r)); float d=1.-smoothstep(0.16,0.22,r); c.a=max(max(h,d),0.22*(1.-smoothstep(0.9,1.,r))); }
  if(uMode==3) c.a=(0.55+0.45*step(0.5,fract(vUv.y*2.-uTime*2.)))*(1.-smoothstep(0.55,1.,abs(vUv.x*2.-1.)));
  if(uMode==4) c.rgb=mix(uCol,vec3(0.07,0.06,0.13),smoothstep(0.12,0.3,vUv.y))*(0.75+0.5*vUv.x);
  o=vec4(c.rgb*(1.-uFade),c.a); }`));
  const Q = [[-.5, -.5, 0, 1], [.5, -.5, 1, 1], [.5, .5, 1, 0], [-.5, -.5, 0, 1], [.5, .5, 1, 0], [-.5, .5, 0, 0]];
  UIP.kare = vao(new Float32Array(Q.flatMap(q => [q[0], q[1], 0])), new Float32Array(18), new Float32Array(Q.flatMap(q => [q[2], q[3]])));
  const kp = [], ku = [], hal = [[0.007, -0.05], [0.017, -0.02], [0.019, 0.09]].map(([r, z]) => Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4) * r, Math.sin(i * Math.PI / 4) * r, z]));      // kumanda: ucu isikli kisa cubuk
  const uc = [[0, 0, -0.058], [0, 0, 0.096]], ek = (...v) => v.forEach(a => { kp.push(...a); ku.push(0.5 + a[1] * 20, (a[2] + 0.06) / 0.16); });
  for (let i = 0; i < 8; i++) { const j = (i + 1) % 8; ek(uc[0], hal[0][i], hal[0][j]); for (let k = 0; k < 2; k++) ek(hal[k][i], hal[k + 1][i], hal[k + 1][j], hal[k][i], hal[k + 1][j], hal[k][j]); ek(hal[2][i], uc[1], hal[2][j]); }
  UIP.cubuk = vao(new Float32Array(kp), new Float32Array(kp.length), new Float32Array(ku)); UIP.cubukN = kp.length / 3;
  UIP.yay = gl.createVertexArray(); gl.bindVertexArray(UIP.yay); UIP.yayB = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, UIP.yayB); gl.bufferData(gl.ARRAY_BUFFER, 4 * 5 * 520, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 20, 12); gl.bindVertexArray(null);
}
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vnorm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mpt = (m, p, w = 1) => [0, 1, 2].map(i => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i] * w);

// ---- gozluk icindeki yazili paneller (canvas -> doku)
function panel(w, h, en) { const c = document.createElement('canvas'); c.width = w; c.height = h; return { c, x: c.getContext('2d'), t: gl.createTexture(), en, boy: en * h / w, acik: false, m: null, son: 0 }; }
function panelYukle(p) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, p.t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, p.c); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); }
function kutu(x, a, b, w, h, r, dol, ciz) { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath();
  if (dol) { x.fillStyle = dol; x.fill(); } if (ciz) { x.strokeStyle = ciz; x.lineWidth = 3; x.stroke(); } }
const YAZI = '"Segoe UI", Roboto, system-ui, sans-serif';
function yaz(x, s, a, b, boy, renk, hiza = 'left', kalin = 600) { x.font = `${kalin} ${boy}px ${YAZI}`; x.fillStyle = renk; x.textAlign = hiza; x.textBaseline = 'middle'; x.fillText(s, a, b); }
const MENU = Array.from({ length: 9 }, (_, i) => i < 8 ? [36 + (i % 2) * 482, 108 + (i >> 1) * 104, 470, 90] : [36, 532, 952, 70]);      // dugme yerleri (piksel)
function menuCiz(ust) { const p = XR.menu, x = p.x; x.clearRect(0, 0, 1024, 720); kutu(x, 4, 4, 1016, 712, 34, 'rgba(10,6,28,0.94)', 'rgba(255,140,50,0.7)'); yaz(x, 'BÖLGELER', 512, 58, 40, '#ffb27a', 'center');
  MENU.forEach(([a, b, w, h], i) => { const u = i === ust; kutu(x, a, b, w, h, 18, u ? '#48deff' : 'rgba(255,255,255,0.09)');
    if (i < 8) { x.beginPath(); x.arc(a + 48, b + h / 2, 27, 0, 7); x.fillStyle = '#ff8a38'; x.fill(); yaz(x, String(i + 1), a + 48, b + h / 2 + 2, 32, '#1a0d05', 'center', 700); yaz(x, Z[i].name, a + 92, b + h / 2 + 2, 31, u ? '#06041a' : '#ece8ff'); }
    else yaz(x, 'VR modundan çık', 512, b + h / 2 + 2, 30, u ? '#06041a' : '#a9a0d8', 'center'); });
  if (XR.tuslu) { yaz(x, 'Sol kol: yürü (yan tuşla koş)   ·   Sağ kol: yana dön, ileri itip ışınlan', 512, 640, 25, '#a9a0d8', 'center', 400); yaz(x, 'Tetik: ışınlan   ·   A veya X: bu menü', 512, 678, 25, '#a9a0d8', 'center', 400); }
  else yaz(x, 'Gitmek istediğin zemini göster, sıkıştır ve bırak: ışınlanırsın', 512, 658, 25, '#a9a0d8', 'center', 400);
  p.ust = ust; panelYukle(p); }
function ipucuCiz() { const p = XR.ipucu, x = p.x; x.clearRect(0, 0, 1024, 320); kutu(x, 4, 4, 1016, 312, 34, 'rgba(10,6,28,0.88)', 'rgba(72,222,255,0.6)');
  const s = XR.tuslu ? [['Sol kol', 'Yürü (yan tuşa basarsan koşar)'], ['Sağ kol', 'Yana it: dön  ·  ileri itip bırak: ışınlan'], ['Tetik', 'Basılı tut, zemini göster, bırak: ışınlan'], ['A veya X', 'Bölgeler menüsü']]
    : [['Işınlan', 'Zemini göster, sıkıştır (veya bas) ve bırak'], ['Dön', 'Başını ve bedenini çevir'], ['Yürü', 'Gerçekten adım atabilirsin'], ['Bölgeler', 'Aşağı bak, düğmeyi seç']];
  s.forEach(([a, b], i) => { yaz(x, a, 48, 62 + i * 66, 34, '#7fe8ff'); yaz(x, b, 250, 62 + i * 66, 32, '#ece8ff', 'left', 400); }); panelYukle(p); }
function panelKoy(p, uzak, alt) { const h = XR.h, d = [Math.cos(XR.ang), 0, -Math.sin(XR.ang)], q = [h[0] + d[0] * uzak, h[1] + alt, h[2] + d[2] * uzak], n = vnorm([h[0] - q[0], h[1] - q[1], h[2] - q[2]]), X = [-d[2], 0, d[0]], Y = vcross(n, X);
  Object.assign(p, { acik: true, q, n, X, Y, ang: XR.ang, m: new Float32Array([...X.map(v => v * p.en), 0, ...Y.map(v => v * p.boy), 0, ...n, 0, ...q, 1]) }); }
function panelVur(p, o, d) { if (!p.acik) return null; const k = vdot(d, p.n); if (k > -1e-3) return null; const t = vdot([p.q[0] - o[0], p.q[1] - o[1], p.q[2] - o[2]], p.n) / k; if (t < 0) return null;
  const r = [0, 1, 2].map(i => o[i] + d[i] * t - p.q[i]), u = vdot(r, p.X) / p.en + 0.5, v = 0.5 - vdot(r, p.Y) / p.boy; return u < 0 || u > 1 || v < 0 || v > 1 ? null : { t, x: u * p.c.width, y: v * p.c.height }; }
const menuNo = v => v ? MENU.findIndex(([a, b, w, h]) => v.x >= a && v.x <= a + w && v.y >= b && v.y <= b + h) : -1;
function menuAc(ac) { XR.menu.acik = false; if (ac) { XR.ipucu.acik = false; XR.dugme.acik = false; menuCiz(-1); panelKoy(XR.menu, 1.5, -0.12); } }

// ---- isinlanma: isaret edilen yaydan zemine
function duvarVar(a, b) { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], hc = new Set([Math.floor(a[0] / CELL) * 100003 + Math.floor(a[1] / CELL), Math.floor(b[0] / CELL) * 100003 + Math.floor(b[1] / CELL)]);
  for (const k of hc) for (const o of GO.get(k) || []) { const A = [OBST[o], OBST[o + 1], OBST[o + 2]], e1 = [OBST[o + 3] - A[0], OBST[o + 4] - A[1], OBST[o + 5] - A[2]], e2 = [OBST[o + 6] - A[0], OBST[o + 7] - A[1], OBST[o + 8] - A[2]];
    const n = vcross(e1, e2); if (Math.abs(n[2]) > 0.6 * Math.hypot(n[0], n[1], n[2])) continue; const p = vcross(d, e2), det = vdot(e1, p); if (Math.abs(det) < 1e-9) continue;
    const s = [a[0] - A[0], a[1] - A[1], a[2] - A[2]], u = vdot(s, p) / det; if (u < 0 || u > 1) continue; const q = vcross(s, e1), v = vdot(d, q) / det; if (v < 0 || u + v > 1) continue; const t = vdot(e2, q) / det; if (t >= 0 && t <= 1) return true; }
  return false; }
function isinCiz(o, d, duz) { const v0 = duz ? 34 : 10.5, dt = 0.35 / v0, v = d.map(k => k * v0), pts = [o.slice()]; let a = o.slice(), yol = 0;
  for (let i = 0; i < 230 && yol < (duz ? 30 : 60); i++) { v[2] -= 9.8 * dt; const b = [a[0] + v[0] * dt, a[1] + v[1] * dt, a[2] + v[2] * dt], g = groundAt(b[0], b[1], a[2] + 0.01); yol += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (g > -Infinity && b[2] <= g) { const q = [b[0], b[1], g]; pts.push(q.slice()); pushOut(q); const g2 = groundAt(q[0], q[1], g + STEP); return { pts, yer: g2 > g - 0.6 ? [q[0], q[1], g2] : null }; }
    if (duvarVar(a, b)) return { pts, yer: null }; pts.push(b); a = b; }
  return { pts, yer: null }; }
function isin(fr, src) { const p = fr.getPose(src.targetRaySpace, XR.ref); if (!p) return null; const m = p.transform.matrix; return { m, o: [m[12], m[13], m[14]], d: vnorm([-m[8], -m[9], -m[10]]) }; }
function nisanAl(fr, src) { const r = isin(fr, src); if (!r || !XR.rig) return; Object.assign(XR.nisan, isinCiz(mpt(XR.rig, r.o), mpt(XR.rig, r.d, 0), src.targetRayMode !== 'tracked-pointer')); }
function nisanBitir() { const n = XR.nisan; XR.nisan = null; if (n && n.yer && !fadeTarget) { pendingTP = n.yer; fadeTarget = 1; titret(n.src); } }
function titret(src) { try { const h = src.gamepad && src.gamepad.hapticActuators && src.gamepad.hapticActuators[0]; if (h && h.pulse) h.pulse(0.35, 35); } catch (e) {} }
function secBasla(e) { if (!XR.rig || e.frame.session !== XR.ses) return; const src = e.inputSource, r = isin(e.frame, src);
  if (XR.menu.acik) { const v = r && panelVur(XR.menu, r.o, r.d), i = menuNo(v); if (i >= 0) { titret(src); menuAc(false); if (i < 8) teleport(i); else XR.ses.end(); } else if (!v) menuAc(false); return; }
  if (r && panelVur(XR.dugme, r.o, r.d)) { titret(src); menuAc(true); return; }
  XR.nisan = { src, cubuk: false, pts: [], yer: null }; nisanAl(e.frame, src); }
function secBitir(e) { if (XR.nisan && XR.nisan.src === e.inputSource && !XR.nisan.cubuk) nisanBitir(); }

function girdi(fr) {
  stick[0] = stick[1] = 0; let tuslu = false; XR.isinlar = [];
  for (const src of XR.ses.inputSources) { const gp = src.gamepad, el = src.handedness; if (src.targetRayMode === 'tracked-pointer') { const r = isin(fr, src); if (r) XR.isinlar.push({ ...r, el, hand: !!src.hand }); }
    if (!gp || src.hand) continue; const b = gp.buttons, a = gp.axes, kol = a.length >= 4 && !!b[3], bas = i => !!(b[i] && b[i].pressed); if (b.length >= 5) tuslu = true;
    let x = kol ? a[2] : bas(2) ? a[0] || 0 : 0, y = kol ? a[3] : bas(2) ? a[1] || 0 : 0; const k = XR.tus[el] || (XR.tus[el] = {});
    if (el === 'left') { const d = Math.hypot(x, y); if (d > 0.15) { const m = Math.min(1, (d - 0.15) / 0.8) * (bas(1) || bas(3) ? VR_KOS : VR_YURU) / WALK_SPEED; stick[0] = x / d * m; stick[1] = -y / d * m; } }
    else { if (Math.abs(x) > 0.65 && Math.abs(x) > Math.abs(y) && !XR.nisan) { if (!k.don) { XR.a -= Math.sign(x) * Math.PI / 6; k.don = true; } } else if (Math.abs(x) < 0.35) k.don = false;
      if (y < -0.65 && Math.abs(y) > Math.abs(x) && !XR.nisan && !XR.menu.acik) XR.nisan = { src, cubuk: true, pts: [], yer: null }; else if (XR.nisan && XR.nisan.cubuk && XR.nisan.src === src && Math.hypot(x, y) < 0.35) nisanBitir(); }
    const m = bas(4) || bas(5); if (m && !k.m) { titret(src); menuAc(!XR.menu.acik); } k.m = m; }
  if (tuslu !== XR.tuslu) { XR.tuslu = tuslu; if (XR.ipucu.acik) ipucuCiz(); if (XR.menu.acik) menuCiz(-1); }
  if (XR.nisan) { if (![...XR.ses.inputSources].includes(XR.nisan.src)) XR.nisan = null; else nisanAl(fr, XR.nisan.src); }
  if (XR.menu.acik) { if (stick[0] || stick[1]) menuAc(false); else { let ust = -1; for (const r of XR.isinlar) { const v = panelVur(XR.menu, r.o, r.d); r.t = v ? v.t : 0; const i = menuNo(v); if (i >= 0) ust = i; } if (ust !== XR.menu.ust) menuCiz(ust); } }
  // kumandasi olmayan (el takibi, bakisla secme): asagida duran Bolgeler dugmesi
  const D = XR.dugme; if (tuslu || XR.menu.acik || XR.sure < 1.5) D.acik = false; else if (!D.acik || Math.cos(D.ang - XR.ang) < 0.72 || Math.hypot(D.bas[0] - XR.h[0], D.bas[1] - XR.h[2]) > 0.35) { panelKoy(D, 0.75, -0.62); D.bas = [XR.h[0], XR.h[2]]; }
}
const yakinZemin = (x, y, z) => groundAt(x, y, z + STEP) > z - 1.3;
function kenarTut(p, ox, oy) {                                                       // VR'da bosluga dusulmez: yakin zemin yoksa adim iptal
  const l = Math.hypot(vel[0], vel[1]); if (l < 0.05 || inDisk(p[0], p[1], LC0.r)) return; const ok = (x, y) => [0, 0.3, 0.6, 0.9].some(k => yakinZemin(x + vel[0] / l * k, y + vel[1] / l * k, p[2]));
  if (ok(p[0], p[1])) return; if (yakinZemin(p[0], oy, p[2])) p[1] = oy; else if (yakinZemin(ox, p[1], p[2])) p[0] = ox; else { p[0] = ox; p[1] = oy; vel[0] = vel[1] = 0; }
}

const kur = (mod, m, renk) => { const u = UIP.u; gl.uniform1i(u.uMode, mod); gl.uniformMatrix4fv(u.uModel, false, m); gl.uniform3fv(u.uCol, renk); }, uiAc = (cam, f) => { const u = UIP.u; gl.useProgram(UIP.p); gl.uniformMatrix4fv(u.uVP, false, cam.VP); gl.uniform1f(u.uFade, f); gl.uniform1f(u.uTime, tNow); gl.uniform1i(u.uTex, 0); };
function serit(pts, w, renk) { if (pts.length < 2) return; const s = pts.slice(0, 256), a = new Float32Array(s.length * 10), y = [s[s.length - 1][0] - s[0][0], s[s.length - 1][1] - s[0][1]], l = Math.hypot(...y) || 1, n = [y[1] / l * w, -y[0] / l * w];
  s.forEach((p, i) => a.set([p[0] - n[0], p[1] - n[1], p[2], 0, i * 0.35, p[0] + n[0], p[1] + n[1], p[2], 1, i * 0.35], i * 10)); gl.bindVertexArray(UIP.yay); gl.bindBuffer(gl.ARRAY_BUFFER, UIP.yayB); gl.bufferSubData(gl.ARRAY_BUFFER, 0, a); kur(3, M.ident(), renk); gl.drawArrays(gl.TRIANGLE_STRIP, 0, s.length * 2); }
function sahneUI(cam) { const N = XR.nisan; if (!N && !XR.isinlar.length) return; uiAc(cam, 0);      // kumandalar, isinlanma yayi ve hedef halkasi: sahnenin icinde
  for (const r of XR.isinlar) if (!r.hand) { kur(4, M.mul(XR.rig, r.m), r.el === 'left' ? [1.6, 0.7, 0.2] : [0.25, 1.2, 1.6]); gl.bindVertexArray(UIP.cubuk); gl.drawArrays(gl.TRIANGLES, 0, UIP.cubukN); }
  if (!N) return; gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); const renk = N.yer ? [0.2, 1.3, 1.8] : [1.8, 0.25, 0.15];
  if (N.src.targetRayMode === 'tracked-pointer') serit(N.pts, 0.022, renk);
  if (N.yer) { kur(2, new Float32Array([1.1, 0, 0, 0, 0, 1.1, 0, 0, 0, 0, 1, 0, N.yer[0], N.yer[1], N.yer[2] + 0.03, 1]), renk); gl.bindVertexArray(UIP.kare); gl.drawArrays(gl.TRIANGLES, 0, 6); }
  gl.disable(gl.BLEND); gl.depthMask(true); }
function panelCiz(cam) { const ps = [XR.isim, XR.ipucu, XR.dugme, XR.menu].filter(p => p.acik); if (!ps.length) return; uiAc(cam, fade); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  for (const p of ps) { bindTex(0, p.t); kur(1, M.mul(XR.rig, p.m), [1, 1, 1]); gl.bindVertexArray(UIP.kare); gl.drawArrays(gl.TRIANGLES, 0, 6); }
  if (XR.menu.acik || XR.dugme.acik) for (const r of XR.isinlar) { const v = panelVur(XR.menu.acik ? XR.menu : XR.dugme, r.o, r.d); if (v) serit([0.05, 1].map(k => mpt(XR.rig, r.o.map((c, i) => c + r.d[i] * v.t * k))), 0.004, [0.5, 0.95, 1]); }
  gl.disable(gl.BLEND); }

// ---- her goz icin ekrandakiyle ayni hedef takimi (HDR sahne, yansima, parlama)
let ORTAK = null;
function gozSil() { for (const t of XR.goz) for (const k of [t.scene, t.refl, t.bright, ...t.b.flat()]) { gl.deleteTexture(k.t); gl.deleteFramebuffer(k.f); if (k.r) gl.deleteRenderbuffer(k.r); } XR.goz = []; if (ORTAK) { gl.deleteFramebuffer(ORTAK.f); gl.deleteRenderbuffer(ORTAK.c); gl.deleteRenderbuffer(ORTAK.d); ORTAK = null; } }
function gozSahne(w, h) {                                                             // gozluk GPU'su: kenar yumusatma karo belleginde cozulur (ayni goruntu, daha ucuz)
  const X = gl.getExtension('WEBGL_multisampled_render_to_texture'); if (!X || !X.framebufferTexture2DMultisampleEXT || !X.renderbufferStorageMultisampleEXT) return null;
  const s = makeTarget(w, h, false, false), n = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), r = gl.createRenderbuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, s.f); X.framebufferTexture2DMultisampleEXT(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.t, 0, n);
  gl.bindRenderbuffer(gl.RENDERBUFFER, r); X.renderbufferStorageMultisampleEXT(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r); s.r = r;
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && !gl.getError()) return s; gl.deleteTexture(s.t); gl.deleteFramebuffer(s.f); gl.deleteRenderbuffer(r); return null; }
function gozKur(n, w, h) { if (XR.goz.length === n && XR.goz[0].w === w && XR.goz[0].h === h) return; gozSil(); while (gl.getError()); const rd = TOUCH ? 3 : 2;
  for (let i = 0; i < n; i++) { let sc = gozSahne(w, h); if (!sc && !ORTAK) ORTAK = makeMSAA(w, h); const t = { w, h, msaa: sc ? null : ORTAK, scene: sc || makeTarget(w, h, !ORTAK, false), refl: makeTarget(Math.max(1, Math.floor(w / rd)), Math.max(1, Math.floor(h / rd)), true, true), bright: makeTarget(w >> 1, h >> 1, false, false), b: [] };
    for (let k = 0; k < 4; k++) t.b.push([0, 1].map(() => makeTarget(Math.max(1, w >> (k + 1)), Math.max(1, h >> (k + 1)), false, false))); XR.goz.push(t); } }

function xrKare(t, fr) {                                                               // cizim hata verirse gozlukte siyah ekranda birakma: VR'dan cik, pencerede gezdir
  try { xrCiz(t, fr); } catch (e) { console.error(e); if (++XR.hataN > 5 && XR.on) { vrOlmadi(); XR.ses.end().catch(() => {}); } }
}
function xrCiz(t, fr) {
  const ses = fr.session; if (!XR.on || ses !== XR.ses) return; ses.requestAnimationFrame(xrKare);
  const raw = Math.max(0, (t - XR.t) / 1000), dt = Math.min(0.05, raw); XR.t = t; const pose = fr.getViewerPose(XR.ref); if (!pose) return;
  tNow += dt; XR.sure += dt; const hm = pose.transform.matrix, h = [hm[12], hm[13], hm[14]]; XR.h = h;
  if (Math.abs(hm[9]) < 0.95) XR.ang = Math.atan2(hm[10], -hm[8]);
  if (XR.ilk) { XR.ilk = false; XR.hp = h; XR.a = pl.yaw - XR.ang; XR.boy = h[1] < 1.35 ? 1.6 - h[1] : 0; }      // oturan ziyaretci de ayakta durus yuksekliginde gezer
  if (XR.boy > 0 && h[1] + XR.boy > 2.15) XR.boy = 0;
  // odada atilan gercek adimlar
  const dx = h[0] - XR.hp[0], dz = h[2] - XR.hp[2]; let c = Math.cos(XR.a), s = Math.sin(XR.a); XR.hp = h;
  if (Math.hypot(dx, dz) < 1) { pl.p[0] += c * dx + s * dz; pl.p[1] += s * dx - c * dz; if (!inDisk(pl.p[0], pl.p[1], LC0.r) || lift.h < 0.15) pushOut(pl.p); }
  girdi(fr); pl.yaw = XR.ang + XR.a; pl.pitch = 0; adim(dt, 7, 5); if (!XR.on) return;
  if (XR.sure > 1.2 && !XR.gosterildi) { XR.gosterildi = true; ipucuCiz(); if (!XR.menu.acik) { panelKoy(XR.ipucu, 1.35, -0.5); XR.ipucu.son = XR.sure + 14; } }
  for (const p of [XR.ipucu, XR.isim]) if (p.acik && XR.sure > p.son) p.acik = false;
  c = Math.cos(XR.a); s = Math.sin(XR.a);
  const T0 = [pl.p[0] - (c * h[0] + s * h[2]), pl.p[1] - (s * h[0] - c * h[2]), pl.p[2] + XR.boy], R = XR.rig = new Float32Array([c, s, 0, 0, 0, 0, 1, 0, s, -c, 0, 0, ...T0, 1]);
  const RI = new Float32Array([c, 0, s, 0, s, 0, -c, 0, 0, 1, 0, 0, -(c * T0[0] + s * T0[1]), -T0[2], -(s * T0[0] - c * T0[1]), 1]);
  // yavaslarsa yalniz cozunurluk azalir; isik, yansima ve parlama hep ayni kalir
  XR.qn++; XR.qt += raw; if (raw > 0.3) XR.qn = XR.qt = 0; else if (XR.qt > 1) { const f = XR.qn / XR.qt, hedef = Math.min(ses.frameRate || 72, 90); XR.fps = f; XR.qn = XR.qt = 0; XR.kotu = XR.sure > 3 && f < hedef * 0.92 ? XR.kotu + 1 : 0;
    if (XR.kotu > 1 && !XR.sabit) { XR.kotu = 0; if (!XR.f0) XR.f0 = f; if (XR.sc > 0.55) XR.sc = Math.max(0.55, XR.sc * (f < hedef * 0.6 ? 0.82 : 0.9)); else { XR.sabit = true; if (f < XR.f0 * 1.15) XR.sc = XR.sc0; } } }      // en dusukte de hizlanmadiysa sorun cozunurluk degil: netligi geri ver
  const L = ses.renderState.baseLayer, cams = [], lp = mpt(R, h);
  for (const v of pose.views) { const vp = L.getViewport(v); if (!vp || !vp.width) continue;
    const P = v.projectionMatrix, Wm = M.mul(R, v.transform.matrix), r = Wm.slice(0, 3), u = Wm.slice(4, 7), f = [-Wm[8], -Wm[9], -Wm[10]];
    cams.push({ xr: true, vp, lp, mrk: [P[8], P[9]], e: [Wm[12], Wm[13], Wm[14]], r, u, f: f.map((q, i) => q + r[i] * P[8] / P[0] + u[i] * P[9] / P[5]), tanX: 1 / P[0], tanY: 1 / P[5], VP: M.mul(P, M.mul(v.transform.inverse.matrix, RI)) }); }
  if (!cams.length) return; gozKur(cams.length, Math.max(64, Math.round(cams[0].vp.width * XR.sc)), Math.max(64, Math.round(cams[0].vp.height * XR.sc)));
  const T_ = T, W_ = W, H_ = H; try { cams.forEach((cam, i) => { T = XR.goz[i]; W = T.w; H = T.h; frame(cam); }); } finally { T = T_; W = W_; H = H_; }
  XR.isit = false;      // ilk karede her sey bir kez cizilir: dokular ekran karti bellegine girer, sonradan takilma olmaz
 
  gl.bindFramebuffer(gl.FRAMEBUFFER, L.framebuffer); gl.disable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 0); gl.colorMask(true, true, true, false);
  cams.forEach((cam, i) => { const v = cam.vp; gl.viewport(v.x, v.y, v.width, v.height); gl.useProgram(P_XCOMP.p); sonKur(P_XCOMP.u, XR.goz[i]); gl.uniform2f(P_XCOMP.u.uMrk, cam.mrk[0] / 2, cam.mrk[1] / 2); drawFS(); panelCiz(cam); });
  gl.colorMask(true, true, true, true); gl.enable(gl.DEPTH_TEST);
}

function bolgeGoster(ad) { if (ad === 'KÖPRÜ' || !XR.rig || XR.menu.acik) return; const p = XR.isim, x = p.x; x.clearRect(0, 0, 1024, 128); x.shadowColor = '#ff7a28'; x.shadowBlur = 24; yaz(x, ad.split('').join('\u200a'), 512, 66, 64, '#ffd6b0', 'center'); x.shadowBlur = 0; panelYukle(p); panelKoy(p, 2.4, 0.5); p.son = XR.sure + 2.6; }
function vrOlmadi() { XR.hata = true; document.body.classList.remove('gozluk'); document.getElementById('load').textContent = GOZLUK ? 'VR açılamadı. Galeriyi pencerede gezmek için bu karta bas.' : 'VR başlatılamadı. Gözlüğün bağlı ve uyanık olduğundan emin olup tekrar dene.'; }      // yedek yol
async function vrBasla() {
  if (!ready || XR.on || XR.bekle) return; XR.bekle = true; XR.bas = performance.now(); let ses = null;
  try {
    ses = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
    if (gl.makeXRCompatible && !(gl.getContextAttributes() || {}).xrCompatible) await gl.makeXRCompatible();
    uiHazirla(); if (!XR.menu) { XR.menu = panel(1024, 720, 1.15); XR.ipucu = panel(1024, 320, 0.95); XR.isim = panel(1024, 128, 1.5); XR.dugme = panel(512, 128, 0.3); const x = XR.dugme.x; kutu(x, 4, 4, 504, 120, 58, 'rgba(10,6,28,0.9)', '#ff8a38'); yaz(x, 'BÖLGELER', 256, 66, 52, '#ffb27a', 'center'); panelYukle(XR.dugme); }
    const L = new XRWebGLLayer(ses, gl, { antialias: false, depth: false, stencil: false });
    await ses.updateRenderState({ baseLayer: L, depthNear: 0.08, depthFar: 1200 });
    let ref; try { ref = await ses.requestReferenceSpace('local-floor'); } catch (e) { ref = await ses.requestReferenceSpace('local'); }
    ref.addEventListener('reset', () => { XR.ilk = true; });
    if (GOZLUK && ses.updateTargetFrameRate && ses.supportedFrameRates && [...ses.supportedFrameRates].includes(72)) ses.updateTargetFrameRate(72).catch(() => {});
    for (const p of [XR.menu, XR.ipucu, XR.isim, XR.dugme]) p.acik = false;
    XR.sc = /Quest 2/.test(navigator.userAgent) ? 0.8 : 1;
    Object.assign(XR, { on: true, ses, ref, ilk: true, rig: null, nisan: null, isinlar: [], tus: {}, tuslu: false, sure: 0, gosterildi: false, kotu: 0, hata: false, hataN: 0, sabit: false, f0: 0, isit: true, sc0: /Quest 2/.test(navigator.userAgent) ? 0.8 : 1, qn: 0, qt: 0, t: performance.now() }); REFL = true;
    ses.addEventListener('selectstart', secBasla); ses.addEventListener('selectend', secBitir); ses.addEventListener('end', vrBitti);
    if (document.pointerLockElement) document.exitPointerLock(); cancelAnimationFrame(rafId); locked = started = true; vel = [0, 0]; ov.classList.add('hide'); ses.requestAnimationFrame(xrKare);
  } catch (e) { console.error(e); if (ses) ses.end().catch(() => {}); vrOlmadi(); }
  XR.bekle = false;
}
function vrBitti() { if (!XR.on) return; Object.assign(XR, { on: false, ses: null, rig: null, nisan: null }); gozSil(); gl.colorMask(true, true, true, true); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 0);
  stick[0] = stick[1] = 0; vel = [0, 0]; pl.pitch = 0; locked = touchOn; ov.classList.toggle('hide', touchOn); gl.bindFramebuffer(gl.FRAMEBUFFER, null); last = performance.now(); cancelAnimationFrame(rafId); rafId = requestAnimationFrame(loop); }
function vrVarMi() { navigator.xr.isSessionSupported('immersive-vr').then(v => { XR.var = v; document.body.classList.toggle('vr', v); document.body.classList.toggle('gozluk', v && GOZLUK && !XR.hata); }).catch(() => {}); }
document.getElementById('vrgir').addEventListener('click', e => { e.stopPropagation(); vrBasla(); });
if (navigator.xr) { vrVarMi(); if (navigator.xr.addEventListener) navigator.xr.addEventListener('devicechange', vrVarMi); }


// ------------------------------------------------------------------ main loop
let ready = false, last = performance.now(), fpsT = 0, fpsN = 0, fps = 0;
const hud = document.getElementById('hud');
let qN = 0, qT = 0, qSkip = 3;
function adapt(raw) {                                                         // yavas cihazda once cozunurluk, en son zemin yansimasi kisilir
  if (raw > 0.4 || !started) { qN = qT = 0; return; } qN++; qT += raw; if (qT < 1.6) return; const f = qN / qT; qN = qT = 0; if (qSkip-- > 0) return; qSkip = 0;
  const lo = TOUCH ? 0.62 : 0.6; if (f < 27) { if (QS > lo) QS = Math.max(lo, QS * (f < 18 ? 0.75 : 0.87)); else if (f < 21 && REFL) REFL = false; qSkip = 1; }
}
let rafId = 0;
function loop(now) {
  if (XR.on) return;
  const raw = (now - last) / 1000, dt = Math.min(0.1, raw); last = now; adapt(raw); tNow += dt;
  resize();
  adim(dt, 4, 2.5);
  frame(camera());
  fpsN++; fpsT += dt; if (fpsT > 0.5) { fps = Math.round(fpsN / fpsT); fpsN = 0; fpsT = 0;
    hud.textContent = `WASD yürü · Shift koş · Boşluk zıpla · 1–8 bölgeler · Esc menü   |   ${fps} fps`; }
  rafId = requestAnimationFrame(loop);
}
function adim(dt, kapan, acil) {
  if (locked) update(dt);
  if (fadeTarget > 0) { fade = Math.min(1, fade + dt * kapan); if (fade >= 1) {
      if (pendingTP === -1) { pl.p = pl.safe.slice(); pl.vz = 0; } else if (Array.isArray(pendingTP)) { pl.p = pendingTP.slice(); pl.vz = 0; vel = [0, 0]; } else if (pendingTP !== null) doTeleport(pendingTP);
      pendingTP = null; fadeTarget = 0; } }
  else fade = Math.max(0, fade - dt * acil);
}
BIN = null; window.BIN = null;
const todo = Object.entries(DATA.tex), total = todo.length, lt = document.getElementById('load'), bar = document.getElementById('bar'); let done = 0;
const worker = async () => { while (todo.length) { const [k, v] = todo.shift(), url = v.startsWith('data:') ? v : DATA.kok + v, lin = !LINEAR_TEX.has(k) && !k.endsWith('_mr') && !k.endsWith('_nrm');
  await loadTex(k, url, lin); if (!TEX[k]) await loadTex(k, url + (url.startsWith('data:') ? '' : '&t=1'), lin); done++;
  const p = DATA.kok ? 45 + 55 * done / total : 100 * done / total; lt.textContent = `Yükleniyor… %${Math.round(p)}`; if (bar) bar.style.width = p + '%'; } };
Promise.all(Array.from({ length: TOUCH ? 3 : 8 }, worker)).then(() => { if (!TEX.sky) { fail('Görseller yüklenemedi. Bağlantını kontrol edip sayfayı yenile.'); return; }
  document.body.classList.add('hazir');
  ready = true; document.getElementById('load').textContent = `${DATA.tris.toLocaleString('tr-TR')} üçgen · hazır`;
  resize(); rafId = requestAnimationFrame(loop); setTimeout(() => { if (XR.var) uiHazirla(); }, 200); [...new Set([...batches, ...liftParts].map(b => b.mat.kind))].forEach((k, i) => setTimeout(() => { if (XR.var) xsProg(k); }, 400 + i * 150));
});
window.__vr = { XR, vrBasla, stick, info: () => ({ W, H, QS, REFL, NL, HALF, msaa: !!T.msaa, fps }), pl, lift, teleport: i => doTeleport(i), keys, setLocked: v => { locked = v; started = v; ov.classList.toggle('hide', v); }, groundAt };
})();
