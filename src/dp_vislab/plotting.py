"""Desktop plots for dp-vislab."""

from time import monotonic

import numpy as np

from ._core import simulate


def show_first_turn_map(result: dict) -> None:
    """Open the desktop map and animate a selected initial condition."""
    from matplotlib import colormaps
    from matplotlib import pyplot as plt
    from matplotlib.backend_bases import MouseButton
    from matplotlib.patches import Patch

    theta1_grid = np.asarray(result["theta1_rad"])
    theta2_grid = np.asarray(result["theta2_rad"])
    times = np.ma.masked_invalid(
        np.asarray(result["first_full_turn_s"], dtype=float)
    )
    dt, steps = result["dt_s"], result["steps"]
    horizon = dt * steps
    no_turn_color = "#dfe4ec"

    fig, (map_ax, pendulum_ax) = plt.subplots(
        1, 2, figsize=(12, 6), layout="constrained"
    )
    image = map_ax.imshow(
        times,
        origin="lower",
        extent=(-np.pi, np.pi, -np.pi, np.pi),
        interpolation="nearest",
        cmap=colormaps["viridis_r"].with_extremes(bad=no_turn_color),
        vmin=0,
        vmax=horizon if horizon > 0 else 1,
    )
    map_ax.set(
        title="Time to first full turn",
        xlabel=r"Initial angle $\theta_1$ (rad)",
        ylabel=r"Initial angle $\theta_2$ (rad)",
    )
    if horizon > 0:
        fig.colorbar(image, ax=map_ax, label="Time (s)")
    map_ax.legend(
        handles=[Patch(color=no_turn_color, label=f"No full turn by {horizon:g} s")],
        loc="upper center", bbox_to_anchor=(0.5, -0.10), frameon=False,
    )
    marker, = map_ax.plot(
        [], [], marker="s", markersize=8, markerfacecolor="none",
        markeredgecolor="#ef4444", markeredgewidth=2, linestyle="none",
    )

    pendulum_ax.set(
        title="Click a cell to animate its pendulum",
        xlim=(-2.2, 2.2), ylim=(-2.2, 2.2), aspect="equal",
        xlabel="x (m)", ylabel="y (m)",
    )
    pendulum_ax.grid(alpha=0.25)
    rods, = pendulum_ax.plot([], [], "o-", color="#2563eb", linewidth=2)
    clock = pendulum_ax.text(0.03, 0.94, "", transform=pendulum_ax.transAxes)
    timer = fig.canvas.new_timer(interval=33)
    trajectory = None
    started_at = 0.0

    def draw_frame():
        sample_times, x, y = trajectory
        frame = np.searchsorted(sample_times, monotonic() - started_at, side="right") - 1
        rods.set_data(x[frame], y[frame])
        clock.set_text(f"t = {sample_times[frame]:.2f} s")
        fig.canvas.draw_idle()
        if frame == sample_times.size - 1:
            timer.stop()

    def select_cell(event):
        nonlocal trajectory, started_at
        if (
            event.inaxes is not map_ax
            or event.button != MouseButton.LEFT
            or fig.canvas.widgetlock.locked()
        ):
            return
        if abs(event.xdata) > np.pi or abs(event.ydata) > np.pi:
            return

        col = np.abs(theta1_grid - event.xdata).argmin()
        row = np.abs(theta2_grid - event.ydata).argmin()
        theta1, theta2 = theta1_grid[col], theta2_grid[row]
        omega1, omega2 = result["initial_angular_velocities_rad_per_s"]

        timer.stop()
        sample_times, states = simulate((theta1, theta2, omega1, omega2), dt, steps)
        pivot = np.zeros(sample_times.size)
        angles = states[:, :2]
        x = np.column_stack((pivot, np.sin(angles))).cumsum(axis=1)
        y = np.column_stack((pivot, -np.cos(angles))).cumsum(axis=1)
        trajectory = sample_times, x, y

        marker.set_data([theta1], [theta2])
        pendulum_ax.set_title(f"θ₁ = {theta1:.3f} rad, θ₂ = {theta2:.3f} rad")
        started_at = monotonic()
        draw_frame()
        if sample_times.size > 1:
            timer.start()

    timer.add_callback(draw_frame)
    fig.canvas.mpl_connect("button_press_event", select_cell)
    fig.canvas.mpl_connect("close_event", lambda event: timer.stop())
    plt.show(block=True)