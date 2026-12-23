#version 330 core
uniform sampler2D previous_cover;
uniform sampler2D current_cover;
uniform vec3 paper;
uniform float opacity;
uniform float blend;
in vec2 coord;
in vec2 pos;
out vec4 color;
void main() {
    vec3 art = mix(texture(previous_cover,coord).rgb,texture(current_cover,coord).rgb,smoothstep(0.,1.,blend));
    vec2 center = pos - 0.5;
    art *= 1. - dot(center,center) * 0.3;
    float gray = dot(art,vec3(0.299,0.587,0.114));
    art = mix(vec3(gray),art,1.3);
    // Keep white lyrics readable as bright artwork passes underneath.
    // Roll off highlights only on the dark, high-opacity stage.
    if (opacity > 0.5 && gray > 0.4) {
        float excess = gray - 0.4;
        art *= (0.4 + excess / (1.0 + 6.0 * excess)) / gray;
    }
    color = vec4(mix(paper,art,opacity),1.);
}
