# Physical model and simulation



The default **Point masses** model uses two massless 1 m rods and a 1 kg
point mass at each tip. **Uniform rods** uses two 1 m rods with uniform mass
of 1 kg each. The motion is planar and frictionless with gravitational
acceleration of 9.81 m/s².

Each rigid rod has length `l`, uniform mass `mu`, an additional point mass
`m`, and a fraction `p` measured from its own pivot to the point mass.
The joint between the rods is at the tip of the first rod. With `r = p*l`,
the total mass is `M = mu + m`, first moment is `S = mu*l/2 + m*r`,
and inertia about the pivot is `J = mu*l*l/3 + m*r*r`.
C++ callers can use `model_coefficients(first, second)` to validate two rods
and pass the coefficients to `simulate`. RK4 solves the two coupled angular
accelerations with the same model at each stage. The inertia matrix must
be invertible for all angles, including when the rods are aligned.



## State and units



A state contains four values in this order: `theta1`, `theta2`, `omega1`, `omega2`.
Both angles are measured in radians from the downward vertical.
Each angular velocity is measured in rad/s.



## Simulation



The function `simulate(initial, dt, steps)` takes a finite initial state, a finite positive time step `dt` in seconds, and a non-negative integer number of steps.


It returns `steps + 1` states. The first is exactly the supplied initial state at time zero. 
The state at index `i` corresponds to time `i * dt`.
A simulation with zero steps returns just the initial state. 
Invalid inputs raise `std::invalid_argument` in C++.



The solver uses fourth-order Runge–Kutta (RK4) with a fixed time step.
Check numerical convergence by reducing `dt` when interpreting a trajectory.



## Time to first flip

We use [Heyl's convention](https://www.famaf.unc.edu.ar/~vmarconi/fiscomp/Double.pdf#page=3).
A flip is the first time either arm crosses the upward vertical in either
direction. The angles are measured from the downward vertical, so the
upward positions are the odd multiples of π.

The map samples the cell centers on both angle axes in `[-π, π)`, with
both arms initially at rest. The first sample beyond either boundary
`-π` or `π` supplies the reported time. Touching a boundary and returning
to the same side does not count as a crossing. Cells with no crossing by
`steps * dt` store `null`.

The JSON declares `flip_criterion: "upright-crossing"`. With zero-based
indices, `first_flip_s[j][i]` is the event time for `theta1_rad[i]` and
`theta2_rad[j]`. Tiled exports store the same event as an integer sample
index and use zero for cells without an event.

Map generation stops at the recorded crossing. A selected pendulum
continues to the time horizon, with an orange color from its first
crossing onward.
