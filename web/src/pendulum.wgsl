// The constants and RK4 stages match include/pendulum/simulation.hpp.
const PI: f32 = 3.141592653589793;
const TWO_PI: f32 = 2.0 * PI;

struct Parameters {
    width: u32,
    count: u32,
    first_cell: u32,
    start_step: u32,
    end_step: u32,
    dt: f32,
    capture: u32,
    padding: u32,
}

struct Pendulum {
    state: vec4f,
    start_angle: vec2f,
    direction: vec2i,
    first_flip: u32,
}

@group(0) @binding(0) var<uniform> settings: Parameters;
@group(0) @binding(1) var<storage, read_write> pendulums: array<Pendulum>;
@group(0) @binding(2) var<storage, read_write> first_flips: array<u32>;
@group(0) @binding(3) var<storage, read_write> trajectory: array<vec4f>;

fn derivative(state: vec4f) -> vec4f {
    let g = 9.81;
    let delta = state.x - state.y;
    let cos_delta = cos(delta);
    let sin_delta = sin(delta);
    let rhs1 = -2.0 * g * sin(state.x) - state.w * state.w * sin_delta;
    let rhs2 = -g * sin(state.y) + state.z * state.z * sin_delta;
    let alpha1 = (rhs1 - cos_delta * rhs2) / (2.0 - cos_delta * cos_delta);
    let alpha2 = rhs2 - cos_delta * alpha1;
    return vec4f(state.z, state.w, alpha1, alpha2);
}

fn rk4(state: vec4f, dt: f32) -> vec4f {
    let a = derivative(state);
    let b = derivative(state + (dt / 2.0) * a);
    let c = derivative(state + (dt / 2.0) * b);
    let d = derivative(state + dt * c);
    return state + (dt / 6.0) * (a + 2.0 * b + 2.0 * c + d);
}

fn initial_state(index: u32) -> Pendulum {
    let col = index % settings.width;
    let row = index / settings.width;
    let spacing = TWO_PI / f32(settings.width);
    let angles = vec2f(-PI) + (vec2f(f32(col), f32(row)) + vec2f(0.5)) * spacing;
    return Pendulum(vec4f(angles, 0.0, 0.0), angles, vec2i(0), 0u);
}

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    let index = id.x;
    if index >= settings.count {
        return;
    }

    var pendulum: Pendulum;
    if settings.start_step == 0u {
        pendulum = initial_state(settings.first_cell + index);
        if settings.capture != 0u {
            trajectory[0] = pendulum.state;
        }
    } else {
        pendulum = pendulums[index];
    }

    for (var step = settings.start_step; step < settings.end_step; step++) {
        let previous = pendulum.state.xy;
        pendulum.state = rk4(pendulum.state, settings.dt);
        if settings.capture != 0u {
            trajectory[step + 1u] = pendulum.state;
        }
        if pendulum.first_flip == 0u {
            for (var arm = 0u; arm < 2u; arm++) {
                let angle = pendulum.state[arm];
                let direction = i32(sign(angle - previous[arm]));
                if direction == 0 {
                    continue;
                }
                if pendulum.direction[arm] != 0 && pendulum.direction[arm] != direction {
                    pendulum.start_angle[arm] = previous[arm];
                }
                pendulum.direction[arm] = direction;
                if abs(angle - pendulum.start_angle[arm]) >= TWO_PI {
                    pendulum.first_flip = step + 1u;
                    break;
                }
            }
        }
    }
    pendulums[index] = pendulum;
    first_flips[index] = pendulum.first_flip;
}
