#version 330 core
// GPU-only screen-space glass. The source is the CURRENT pre-glass scene,
// already including scrolled content and ambient background, without controls.
uniform sampler2D u_scene;
uniform vec2 u_screen;       // source and destination physical pixel dimensions
uniform vec4 u_rect;         // top-left x,y,w,h, physical pixels
uniform vec4 u_shape;        // cornerRadius px, zRadius px, blur radius px, refraction
uniform vec4 u_material;     // edgeHighlight, fresnel, opacity, logical-to-physical scale
uniform vec3 u_shadow;       // opacity, spread px, offset Y px
uniform int u_pass;          // 0: shadows, 1: glass bodies
out vec4 out_color;

float roundedSdf(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float bevelHeight(float inside, float z) {
    float t = clamp(inside / max(z, 0.001), 0.0, 1.0);
    return sqrt(max(0.0, 1.0 - (1.0-t)*(1.0-t))) * z;
}

vec3 sceneAt(vec2 screenPx) {
    // Top-left logical orientation; OpenGL texture rows begin at bottom-left.
    vec2 uv = vec2(screenPx.x, u_screen.y - screenPx.y) / u_screen;
    vec2 margin = 0.5 / u_screen;
    return texture(u_scene, clamp(uv, margin, 1.0-margin)).rgb;
}

// 3x3 binomial Gaussian approximation; tap spacing is 0.12 * 28 = 3.36
// logical px at the requested preset. No extra full-window blur pass.
vec3 softScene(vec2 samplePx, float r, vec2 normal, out vec3 edgeLight) {
    if (r < 0.01) {
        edgeLight = vec3(0.0);
        return sceneAt(samplePx);
    }
    vec3 c = 4.0 * sceneAt(samplePx);
    vec3 right = sceneAt(samplePx + vec2(r,0));
    vec3 left = sceneAt(samplePx - vec2(r,0));
    vec3 down = sceneAt(samplePx + vec2(0,r));
    vec3 up = sceneAt(samplePx - vec2(0,r));
    // Project local scene contrast onto the curved surface using existing taps.
    edgeLight = (right-left)*normal.x + (down-up)*normal.y;
    c += 2.0 * (right + left + down + up);
    c += sceneAt(samplePx + vec2(-r,-r)) + sceneAt(samplePx + vec2(r,-r))
       + sceneAt(samplePx + vec2(-r,r)) + sceneAt(samplePx + vec2(r,r));
    return c / 16.0;
}

void main() {
    vec2 pos = vec2(gl_FragCoord.x, u_screen.y - gl_FragCoord.y);
    vec2 halfSize = u_rect.zw * 0.5;
    vec2 p = pos - u_rect.xy - halfSize;
    float r = clamp(u_shape.x, 0.0, min(halfSize.x, halfSize.y));
    float sd = roundedSdf(p, halfSize, r);
    float inside = -sd;
    float aa = max(0.65, 0.65 * u_material.w);
    float mask = 1.0 - smoothstep(-aa, aa, sd);
    float shadowSd = roundedSdf(p - vec2(0.0,u_shadow.z), halfSize, r);
    float shadow = u_shadow.x * (1.0 - smoothstep(0.0,max(0.01,u_shadow.y),shadowSd));
    vec3 source = sceneAt(pos);
    vec3 background = source * (1.0 - shadow);
    if (u_pass == 0) {
        if (shadow <= 0.0 || mask >= 1.0) discard;
        out_color = vec4(mix(source,background,1.0-mask), 1.0);
        return;
    }
    if (mask <= 0.0) discard;

    // Bicovex pill, bevelMode = 0. Radius/depth clamp to physically fit
    // narrower rails/pills. Preserve the nominal 74 and 40 logical px.
    float z = max(0.001, min(u_shape.y, min(halfSize.x,halfSize.y)));
    float h = bevelHeight(inside,z);
    float e = 1.5 * u_material.w;
    vec2 grad = vec2(
       bevelHeight(-roundedSdf(p+vec2(e,0),halfSize,r),z) -
       bevelHeight(-roundedSdf(p-vec2(e,0),halfSize,r),z),
       bevelHeight(-roundedSdf(p+vec2(0,e),halfSize,r),z) -
       bevelHeight(-roundedSdf(p-vec2(0,e),halfSize,r),z)
    ) / (2.0*e);
    vec3 N = normalize(vec3(-grad,1.0));
    float depth = smoothstep(0.0,z,inside);
    float edge = 1.0-depth;
    // IOR 1.5; two surfaces and smooth flat-centre transition.
    vec2 refr = grad * (1.0/3.0) * (1.0+h/z) * u_shape.w * 26.0 * u_material.w;
    refr += (-p/max(halfSize,vec2(1.0))) * u_shape.w * 3.0 * depth * u_material.w;
    float cap = min(halfSize.x,halfSize.y)*0.9;
    refr *= min(1.0,cap/max(length(refr),0.001));

    // No chromatic aberration, noise, extra tint, saturation or specular.
    // Blur Amount stays 0.12; the bevel gets a slightly sharper sample.
    vec3 edgeLight;
    vec3 col = softScene(pos+refr,u_shape.z*(1.0-0.35*edge),N.xy,edgeLight);
    float fres = pow(clamp(1.0-N.z,0.0,1.0),u_material.y);
    // Signed contrast and a weak scene reflection vanish on a flat backdrop.
    col += u_material.x * (edge * edgeLight + fres * (source-col));
    // Opacity=1 means full glass-material coverage, NOT an opaque paint.
    // Composite directly over the backdrop; foreground controls are separate.
    out_color = vec4(mix(background,clamp(col,0.0,1.0),mask*u_material.z),1.0);
}
