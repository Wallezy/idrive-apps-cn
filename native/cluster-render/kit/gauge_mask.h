/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <string>

namespace crk {

/* Fit the map inside the panel. The contour stays in panel coordinates so
 * that the gauge cutouts do not move with the decoded frame's aspect. */
constexpr const char *kGaugeVertexShader = R"(#version 100
attribute vec2 a_position;
uniform mat4 u_mvp;
uniform highp vec2 u_size;
varying vec2 v_panel;
varying vec2 v_uv;
void main() {
    v_panel = vec2(a_position.x, 1.0 - a_position.y);
    vec2 scale = vec2(1920.0, 720.0) / u_size;
    v_uv = (v_panel - 0.5) * (scale / min(scale.x, scale.y)) + 0.5;
    gl_Position = u_mvp * vec4(a_position, 0.0, 1.0);
})";

/* ID7 contour in panel pixels. The central 560x500 guidance area and
 * the side curves follow the FullView dials geometry. Keep the OEM
 * speed readout clear on both packed and atlas video paths. */
inline std::string gauge_video_shader(const char *source)
{
    const char *mask = R"(
uniform float u_gauge_mask;
varying vec2 v_panel;
float gauge_alpha(vec2 uv, vec3 color) {
    if (u_gauge_mask < 0.5) return 1.0;
    if (any(greaterThan(abs(v_uv - 0.5), vec2(0.5)))) return 0.0;
    vec2 panel = uv * vec2(1920.0, 720.0);
    float x = abs(panel.x - 960.0);
    float t = min(x / 560.0, 1.4);
    float top = 86.0 + 26.0 * t * t;
    float bottom = 606.0 - 8.0 * min(t * t, 1.0);
    if (panel.y <= top || panel.y >= bottom) return 0.0;
    float u = max(360.0 - panel.y, 0.0) / 237.0;
    float v = max(panel.y - 360.0, 0.0) / 239.0;
    float halfWidth = 808.0 - u * (42.11 + u * (230.84 - u * (172.68 - 157.64 * u)))
                            - v * (30.44 + v * (144.06 - 18.44 * v));
    float day = smoothstep(0.60, 0.90, dot(color, vec3(0.299, 0.587, 0.114)));
    float side = smoothstep(0.0, 52.0 + 18.2 * day, halfWidth - x);
    float band = smoothstep(0.0, 44.2 + 13.0 * day, panel.y - top)
               * smoothstep(0.0, 44.2, bottom - panel.y);
    vec2 speed = abs(uv * vec2(1088.0, 480.0) - vec2(275.0, 251.0)) - vec2(96.0, 23.0);
    float speed_d = length(max(speed, vec2(0.0))) + min(max(speed.x, speed.y), 0.0) - 12.0;
    return side * band * smoothstep(-5.0, 8.0, speed_d);
}
)";
    std::string shader(source);
    const size_t main = shader.find("void main()");
    if (main == std::string::npos)
        return {};
    shader.insert(main, mask);
    const size_t alpha = shader.rfind(", u_opacity);");
    if (alpha == std::string::npos)
        return {};
    shader.insert(alpha + std::string(", u_opacity);").size(),
                  "\n    gl_FragColor.a *= gauge_alpha(v_panel, gl_FragColor.rgb);");
    return shader;
}

}  // namespace crk
