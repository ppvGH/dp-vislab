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

