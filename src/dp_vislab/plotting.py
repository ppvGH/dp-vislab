"""Desktop plots for dp-vislab."""

from concurrent.futures import ThreadPoolExecutor
from math import ceil, log10
from time import monotonic

import numpy as np

from ._core import _simulate_with_flip
from .maps import DEFAULT_PRECISION, map_turn_times
from .models import model_from_metadata


def show_first_turn_map(result: dict, *, frames=None, on_complete=None) -> None:
    """Display a finished map or reveal first flips as simulated time advances."""
    from matplotlib import colormaps
    from matplotlib import pyplot as plt
    from matplotlib.backend_bases import MouseButton
    from matplotlib.patches import Patch

    theta1_grid = np.asarray(result["theta1_rad"])
    theta2_grid = np.asarray(result["theta2_rad"])
    if frames is None:
        times = np.asarray(result["first_flip_s"], dtype=float)
        times[np.isnan(times)] = -1
    else:
        times = np.full((theta2_grid.size, theta1_grid.size), np.nan)
    dt, steps = result["dt_s"], result["steps"]
    precision = result.get("precision", DEFAULT_PRECISION)
    model = model_from_metadata(result)
    lengths = np.array([rod.length for rod in model])
    mass_rods = np.flatnonzero([rod.point_mass > 0 for rod in model])
    mass_positions = np.array([model[arm].position for arm in mass_rods])
    time_digits = min(9, max(2, ceil(-log10(dt))))
    horizon = dt * steps
    no_turn_color = "#dfe4ec"
    pending_color = "#ffffff"

    fig, (map_ax, pendulum_ax) = plt.subplots(
        1, 2, figsize=(12, 6), layout="constrained"
    )
    image = map_ax.imshow(
        times,
        origin="lower",
        extent=(-np.pi, np.pi, -np.pi, np.pi),
        interpolation="nearest",
        cmap=colormaps["viridis_r"].with_extremes(bad=pending_color, under=no_turn_color),
        vmin=0,
        vmax=horizon if horizon > 0 else 1,
    )
    map_ax.set(
        title=f"Time to first flip · {precision} · Δt {dt:g} s",
        xlabel=r"Initial angle $\theta_1$ (rad)",
        ylabel=r"Initial angle $\theta_2$ (rad)",
    )
    if horizon > 0:
        fig.colorbar(image, ax=map_ax, label="Time (s)")
    legend = [Patch(color=no_turn_color, label=f"No flip by {horizon:g} s")]
    if frames is not None:
        legend.append(Patch(facecolor=pending_color, edgecolor="#a0aab8", label="Pending"))
    map_ax.legend(
        handles=legend,
        loc="upper center", bbox_to_anchor=(0.5, -0.10), frameon=False,
    )
    marker, = map_ax.plot(
        [], [], marker="s", markersize=8, markerfacecolor="none",
        markeredgecolor="#ef4444", markeredgewidth=2, linestyle="none",
    )

    extent = 1.1 * sum(lengths)
    pendulum_ax.set(
        title="Click a cell to animate its pendulum",
        xlim=(-extent, extent), ylim=(-extent, extent), aspect="equal",
        xlabel="x (m)", ylabel="y (m)",
    )
    pendulum_ax.grid(alpha=0.25)
    before_flip = "#2563eb"
    after_flip = "#c2410c"
    rods, = pendulum_ax.plot([], [], "o-", color=before_flip, linewidth=2, markersize=3)
    masses, = pendulum_ax.plot([], [], "o", color=before_flip, markersize=6)
    clock = pendulum_ax.text(0.03, 0.94, "", transform=pendulum_ax.transAxes)
    timer = fig.canvas.new_timer(interval=33)
    trajectory = None
    started_at = 0.0

    def draw_frame():
        sample_times, x, y, flip_sample = trajectory
        frame = np.searchsorted(sample_times, monotonic() - started_at, side="right") - 1
        rods.set_data(x[frame], y[frame])
        start_x, start_y = x[frame, mass_rods], y[frame, mass_rods]
        masses.set_data(
            start_x + mass_positions * (x[frame, mass_rods + 1] - start_x),
            start_y + mass_positions * (y[frame, mass_rods + 1] - start_y),
        )
        color = after_flip if 0 <= flip_sample <= frame else before_flip
        rods.set_color(color)
        masses.set_color(color)
        clock.set_text(f"t = {sample_times[frame]:.{time_digits}f} s")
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
        if np.isnan(times[row, col]):
            return
        theta1, theta2 = theta1_grid[col], theta2_grid[row]
        omega1, omega2 = result["initial_angular_velocities_rad_per_s"]

        timer.stop()
        sample_times, states, flip_sample = _simulate_with_flip(
            (theta1, theta2, omega1, omega2), dt, steps, precision=precision, model=model,
        )
        pivot = np.zeros(sample_times.size)
        angles = states[:, :2]
        x = np.column_stack((pivot, lengths * np.sin(angles))).cumsum(axis=1)
        y = np.column_stack((pivot, -lengths * np.cos(angles))).cumsum(axis=1)
        trajectory = sample_times, x, y, flip_sample

        marker.set_data([theta1], [theta2])
        pendulum_ax.set_title(f"θ₁ = {theta1:.3f} rad, θ₂ = {theta2:.3f} rad")
        started_at = monotonic()
        draw_frame()
        if sample_times.size > 1:
            timer.start()

    timer.add_callback(draw_frame)
    fig.canvas.mpl_connect("button_press_event", select_cell)
    fig.canvas.mpl_connect("close_event", lambda event: timer.stop())
    if frames is None:
        plt.show(block=True)
        return

    failure = None
    generation_started = monotonic()
    status = fig.suptitle(f"Simulated time 0 / {horizon:g} s")
    progress_timer = fig.canvas.new_timer(interval=20)

    with ThreadPoolExecutor(max_workers=1) as worker:
        pending = worker.submit(next, frames)

        def display_ready_rows():
            nonlocal pending, failure
            if not pending.done():
                return

            try:
                step, samples = pending.result()
                finished = step == steps
                times[:] = np.where(samples >= 0, samples * dt, -1 if finished else np.nan)
                image.set_data(times)
                label = f"Simulated time {step * dt:.{time_digits}f} / {horizon:g} s"
                if 0 < step < steps:
                    remaining = round((monotonic() - generation_started) * (steps - step) / step)
                    minutes, seconds = divmod(remaining, 60)
                    label += f" · ETA {minutes:d}m {seconds:02d}s"
                status.set_text(label)
                if finished:
                    progress_timer.stop()
                    if on_complete is not None:
                        on_complete({**result, "first_flip_s": map_turn_times(samples, dt)})
                else:
                    pending = worker.submit(next, frames)
                fig.canvas.draw_idle()
            except Exception as exc:
                failure = exc
                progress_timer.stop()
                plt.close(fig)

        progress_timer.add_callback(display_ready_rows)
        progress_timer.start()
        try:
            plt.show(block=True)
        finally:
            progress_timer.stop()
            pending.cancel()

    frames.close()
    if failure is not None:
        raise failure
