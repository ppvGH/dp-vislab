const PI: f32 = 3.141592653589793;
const TWO_PI: f32 = 2.0 * PI;
const NONFINITE: u32 = 0xffffffffu;

struct Parameters {
    width: u32,
    count: u32,
    first_cell: u32,
    start_step: u32,
    end_step: u32,
    dt: f32,
    capture: u32,
    dispatch_width: u32,
    view_width: u32,
    sample_stride: u32, // Cell spacing for maps, step spacing for trajectory capture.
    capture_end: u32,
    a: f32,
    b: f32,
    c: f32,
    g1: f32,
    g2: f32,
}

@group(0) @binding(0) var<uniform> settings: Parameters;
@group(0) @binding(1) var<storage, read_write> pendulums: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> first_flips: array<u32>;
@group(0) @binding(3) var<storage, read_write> trajectory: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> preview_flips: array<u32>;
@group(0) @binding(5) var<storage, read> selected_cells: array<u32>;
@group(0) @binding(6) var<storage, read_write> captured_angles: array<vec2f>;

fn derivative(state: vec4f) -> vec4f {
    let delta = state.x - state.y;
    let cos_delta = cos(delta);
    let sin_delta = sin(delta);
    let coupling = settings.c * cos_delta;
    let rhs1 = -settings.g1 * sin(state.x) - settings.c * (state.w * state.w) * sin_delta;
    let rhs2 = -settings.g2 * sin(state.y) + settings.c * (state.z * state.z) * sin_delta;
    let alpha1 = (settings.b * rhs1 - coupling * rhs2)
        / (settings.a * settings.b - coupling * coupling);
    let alpha2 = (rhs2 - coupling * alpha1) / settings.b;
    return vec4f(state.z, state.w, alpha1, alpha2);
}

fn rk4(state: vec4f, dt: f32) -> vec4f {
    let a = derivative(state);
    let b = derivative(state + (dt / 2.0) * a);
    let c = derivative(state + (dt / 2.0) * b);
    let d = derivative(state + dt * c);
    return state + (dt / 6.0) * (a + 2.0 * b + 2.0 * c + d);
}

fn nonfinite(state: vec4f) -> bool {
    // Both infinity and NaN have an all-ones exponent.
    let mask = vec4u(0x7f800000u);
    return any((bitcast<vec4u>(state) & mask) == mask);
}

fn initial_state(index: u32) -> vec4f {
    let col = index % settings.width;
    let row = index / settings.width;
    let spacing = TWO_PI / f32(settings.width);
    let angles = vec2f(-PI) + (vec2f(f32(col), f32(row)) + vec2f(0.5)) * spacing;
    return vec4f(angles, 0.0, 0.0);
}

fn map_cell(index: u32) -> u32 {
    let stride = settings.sample_stride;
    if stride <= 1u {
        return settings.first_cell + index;
    }
    let width = settings.width / stride;
    let row = index / width * stride + stride / 2u;
    let col = index % width * stride + stride / 2u;
    return row * settings.width + col;
}

fn store_flip(index: u32, sample: u32) {
    first_flips[index] = sample;
    if settings.view_width == 0u {
        return;
    }
    let stride = settings.width / settings.view_width;
    let x = index % settings.width;
    let y = index / settings.width;
    if x % stride == stride / 2u && y % stride == stride / 2u {
        preview_flips[(y / stride) * settings.view_width + x / stride] = sample;
    }
}

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    let index = id.x + id.y * settings.dispatch_width;
    if index >= settings.count {
        return;
    }

    let capture = settings.capture != 0u;
    let previous = first_flips[index];
    var flipped = previous != 0u;
    if previous == NONFINITE || (flipped && !capture) {
        return;
    }

    var state: vec4f;
    if settings.start_step == 0u {
        state = initial_state(map_cell(index));
        if capture {
            trajectory[0] = state;
        }
    } else {
        state = pendulums[index];
    }

    for (var step = settings.start_step; step < settings.end_step; step++) {
        state = rk4(state, settings.dt);
        if nonfinite(state) {
            store_flip(index, NONFINITE);
            return;
        }
        if capture {
            trajectory[step + 1u] = state;
        }
        if !flipped && any(abs(state.xy) > vec2f(PI)) {
            store_flip(index, step + 1u);
            if !capture {
                return;
            }
            flipped = true;
        }
    }
    pendulums[index] = state;
}

@compute @workgroup_size(64)
fn capture_many(@builtin(global_invocation_id) id: vec3u) {
    let index = id.x;
    if index >= settings.count {
        return;
    }

    var state: vec4f;
    if settings.start_step == 0u {
        state = initial_state(selected_cells[index]);
        captured_angles[index] = state.xy;
    } else {
        state = pendulums[index];
    }
    var flip = first_flips[index];
    if flip == NONFINITE {
        return;
    }
    let stride = settings.sample_stride;
    for (var step = settings.start_step + 1u; step <= settings.end_step; step++) {
        state = rk4(state, settings.dt);
        if nonfinite(state) {
            first_flips[index] = NONFINITE;
            return;
        }
        if flip == 0u && any(abs(state.xy) > vec2f(PI)) {
            flip = step;
        }
        if step % stride == 0u || step == settings.capture_end {
            let frame = (step + stride - 1u) / stride;
            captured_angles[frame * settings.count + index] = state.xy;
        }
    }
    first_flips[index] = flip;
    pendulums[index] = state;
}
