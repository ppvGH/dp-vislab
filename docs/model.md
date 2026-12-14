# Physical model and simulation



The double pendulum consists of two rigid, massless rods. 
Each rod is 1 m long and has a 1 kg point mass at its end. 
The motion is planar and frictionless, with a gravitational acceleration of 9.81 m/s².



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



## Time to first full turn

A full turn occurs when either arm rotates through at least 2π radians in
one direction. The detector uses each arm's unwrapped angle and measures its
rotation from the initial sample or from its most recent reversal. A pause
keeps the current reference angle. Either direction counts.

The result is the time of the earliest sample at which either arm reaches
2π. Its resolution is the integration time step `dt`. If neither arm
completes a turn by `steps * dt`, the JSON stores `null` for that cell.

The grid samples the centers of cells spanning `[-π, π)` on both angle axes.
The initial angular velocities are zero. With zero-based indices,
`first_full_turn_s[j][i]` corresponds to `theta1_rad[i]` and `theta2_rad[j]`.

