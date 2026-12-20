"""Contract and numerical checks for the installed Python package."""

from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import redirect_stderr, redirect_stdout
import gzip
from importlib.util import find_spec
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

import numpy as np

from dp_vislab import POINT_MASSES, UNIFORM_RODS, Rod, simulate
from dp_vislab._core import _simulate_with_flip
from dp_vislab.cli import main
from dp_vislab.maps import (
    first_turn_map, iter_row_samples, iter_turn_frames, map_metadata, map_turn_times,
)
from dp_vislab.models import model_from_metadata
from dp_vislab.plotting import show_first_turn_map
from dp_vislab.tiles import export_tiles


class SimulateTests(unittest.TestCase):
    def test_times_match_the_requested_step(self):
        """A fixed-step integration returns the expected time grid."""
        times, _ = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        np.testing.assert_allclose(times, np.arange(101) * 0.001, rtol=0, atol=1e-14)

    def test_states_have_one_row_per_sample(self):
        """The result has one four-component state for each sample."""
        _, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        self.assertEqual(states.shape, (101, 4))

    def test_arrays_use_double_precision(self):
        """The Python API returns Float64 arrays for time and state."""
        times, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=1)
        self.assertEqual(times.dtype, np.dtype("float64"))
        self.assertEqual(states.dtype, np.dtype("float64"))

    def test_simulate_uses_the_selected_precision(self):
        """Keep float64 time labels and preserve the requested state dtype."""
        initial = [0.2, 0.0, 0.0, 0.0]
        times, states = simulate(initial, dt=0.001, steps=12, precision="float32")
        self.assertEqual(states.dtype, np.dtype("float32"))
        self.assertEqual(times.dtype, np.dtype("float64"))
        np.testing.assert_array_equal(times, np.arange(13) * 0.001)
        with self.assertRaises(ValueError):
            simulate(initial, dt=0.01, steps=1, precision="float16")

    def test_first_row_preserves_the_initial_state(self):
        """The initial sample preserves the values and the column order."""
        initial = [0.2, -0.1, 0.3, -0.4]
        _, states = simulate(initial, dt=0.001, steps=5)
        np.testing.assert_array_equal(states[0], initial)

    def test_zero_steps_returns_only_the_initial_sample(self):
        """With zero steps, the only sample is the initial one at t = 0."""
        initial = [0.2, -0.1, 0.3, -0.4]
        times, states = simulate(initial, dt=0.001, steps=0)
        np.testing.assert_array_equal(times, [0.0])
        np.testing.assert_array_equal(states, [initial])

    def test_rejects_invalid_time_step(self):
        """The integration step must be positive and finite."""
        for dt in (0.0, -0.001, float("inf"), float("nan")):
            with self.subTest(dt=dt):
                with self.assertRaises(ValueError):
                    simulate([0.0] * 4, dt=dt, steps=1)

    def test_rejects_negative_step_count(self):
        """A negative step count is rejected by the public API."""
        with self.assertRaises(ValueError):
            simulate([0.0] * 4, dt=0.001, steps=-1)

    def test_rejects_nonfinite_initial_state(self):
        """A nonfinite state component is rejected before integration."""
        with self.assertRaises(ValueError):
            simulate([float("nan"), 0.0, 0.0, 0.0], dt=0.001, steps=1)

    def test_rejects_an_initial_state_of_the_wrong_size(self):
        """The binding requires exactly four state components."""
        with self.assertRaises(TypeError):
            simulate([0.0] * 3, dt=0.001, steps=1)

    def test_displaced_first_arm_starts_swinging_toward_vertical(self):
        """A small positive displacement produces motion toward equilibrium."""
        _, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        self.assertLess(states[-1, 0], states[0, 0])

    def test_energy_drift_stays_small_over_a_short_trajectory(self):
        """The frictionless model approximately conserves energy over 2 s."""
        _, states = simulate([0.4, 0.1, 0.0, 0.0], dt=0.001, steps=2000)
        theta1, theta2, omega1, omega2 = states.T
        kinetic = omega1**2 + 0.5 * omega2**2 + omega1 * omega2 * np.cos(theta1 - theta2)
        potential = -9.81 * (2 * np.cos(theta1) + np.cos(theta2))
        energy = kinetic + potential
        self.assertLess(float(np.max(np.abs(energy - energy[0]))), 1e-8)

class FirstFlipMapTests(unittest.TestCase):
    def test_map_rejects_invalid_settings(self):
        """Reject invalid grid or solver settings before generating any samples."""
        cases = (
            ({"size": 0}, "Grid size must be positive"),
            ({"dt": 0}, "dt must be finite and positive"),
            ({"dt": float("inf")}, "dt must be finite and positive"),
            ({"steps": -1}, "Steps must be between"),
            ({"steps": 2**31}, "Steps must be between"),
            ({"precision": "float16"}, "Precision must be float64 or float32"),
            ({"backend": "invalid"}, "Unknown backend"),
        )
        for overrides, message in cases:
            with self.subTest(settings=overrides), self.assertRaisesRegex(ValueError, message):
                first_turn_map(**({"size": 16, "dt": 0.01, "steps": 10} | overrides))

    def test_old_map_without_model_or_precision_uses_original_defaults(self):
        """Replay maps saved before the model and precision were written to their metadata."""
        result = first_turn_map(16, 0.01, 50)
        legacy = {key: value for key, value in result.items() if key not in ("model", "precision")}
        _, samples = list(iter_turn_frames(legacy))[-1]
        self.assertEqual(map_turn_times(samples, legacy["dt_s"]), result["first_flip_s"])

    def test_map_iterators_reject_unsupported_precision_from_metadata(self):
        """A map with invalid precision must not silently run in a different precision."""
        metadata = {**map_metadata(16, 0.01, 50), "precision": "float16"}
        for generate in (iter_turn_frames, iter_row_samples):
            with self.subTest(iterator=generate.__name__):
                with self.assertRaisesRegex(ValueError, "Precision must be float64 or float32"):
                    next(generate(metadata))

    def test_detects_upright_crossings_on_either_arm(self):
        """Record both crossing directions, including a flip before a reversal."""
        dt = 0.01
        result = first_turn_map(size=96, dt=dt, steps=1000)
        self.assertEqual(result["flip_criterion"], "upright-crossing")
        flip_times = result["first_flip_s"]

        for row, column, expected in ((14, 63, 5.56), (88, 94, 0.31), (0, 49, 0.23)):
            with self.subTest(row=row, column=column):
                actual = flip_times[row][column]
                self.assertIsNotNone(actual, "An arm crosses the upward vertical within 10 seconds")
                self.assertAlmostEqual(actual, expected, delta=dt)


    def test_map_precision_and_time_step_match_playback(self):
        """Read the same crossing from the map and trajectory for each setting."""
        row, col = 88, 94
        for precision in ("float32", "float64"):
            for dt in (0.1, 0.01, 0.001):
                with self.subTest(precision=precision, dt=dt):
                    steps = round(0.6 / dt)
                    result = first_turn_map(96, dt, steps, precision=precision)
                    self.assertEqual((result["precision"], result["dt_s"]), (precision, dt))
                    initial = (result["theta1_rad"][col], result["theta2_rad"][row], 0, 0)
                    times, states, sample = _simulate_with_flip(initial, dt, steps, precision=precision)
                    self.assertGreater(sample, 0)
                    self.assertEqual(result["first_flip_s"][row][col], times[sample])
                    self.assertEqual(states.dtype, np.dtype(precision))

    def test_selected_trajectory_continues_after_the_first_flip(self):
        """Keep the first flip sample and every subsequent state for animation."""
        dt = 0.01
        steps = 1000
        spacing = 2 * np.pi / 96
        initial = (-np.pi + (94 + 0.5) * spacing, -np.pi + (88 + 0.5) * spacing, 0.0, 0.0)
        times, states, first_flip = _simulate_with_flip(initial, dt, steps)

        self.assertAlmostEqual(first_flip * dt, 0.31, delta=dt)
        self.assertEqual(len(states), steps + 1)
        self.assertEqual(times[-1], steps * dt)
        self.assertFalse(np.array_equal(states[first_flip], states[-1]))


class LocalModelTests(unittest.TestCase):
    def test_presets_change_the_trajectory_and_preserve_the_default(self):
        """The implicit model matches Point masses, while Uniform rods changes the motion."""
        initial = (0.4, 0.1, 0.0, 0.0)
        for precision in ("float32", "float64"):
            with self.subTest(precision=precision):
                _, default = simulate(initial, 0.01, 100, precision=precision)
                _, points = simulate(initial, 0.01, 100, precision=precision, model=POINT_MASSES)
                _, rods = simulate(initial, 0.01, 100, precision=precision, model=UNIFORM_RODS)
                np.testing.assert_array_equal(default, points)
                self.assertFalse(np.allclose(rods[-1], points[-1]))

    def test_custom_map_matches_progressive_generation_and_playback(self):
        """Keep the chosen model through metadata, both map paths, and single playback."""
        model = (Rod(1.5, 0.25, 1.2, 0.5), Rod(0.75, 0.5, 0.8, 1))
        result = first_turn_map(32, 0.01, 100, model=model)
        self.assertEqual(model_from_metadata(result), model)
        _, samples = list(iter_turn_frames(result))[-1]
        points = first_turn_map(32, 0.01, 100)
        self.assertNotEqual(result["first_flip_s"], points["first_flip_s"])

        for row, col in ((31, 31), (0, 31), (16, 16)):
            with self.subTest(row=row, col=col):
                initial = (result["theta1_rad"][col], result["theta2_rad"][row], 0, 0)
                times, _, flip = _simulate_with_flip(initial, 0.01, 100, model=model)
                self.assertEqual(samples[row, col], flip)
                expected_time = times[flip] if flip >= 0 else None
                self.assertEqual(result["first_flip_s"][row][col], expected_time)

    def test_rejects_degenerate_models(self):
        """Reject rods whose aligned configuration has a singular inertia matrix."""
        model = (Rod(), Rod(position=0))
        with self.assertRaisesRegex(ValueError, "inertia matrix"):
            simulate((0.2, 0, 0, 0), 0.01, 1, model=model)
        with self.assertRaisesRegex(ValueError, "inertia matrix"):
            first_turn_map(16, 0.01, 1, model=model)


class CudaFlipMapTests(unittest.TestCase):
    def test_cpu_wheel_reports_that_cuda_is_unavailable(self):
        """An explicit CUDA request should explain what is missing on a CPU-only install."""
        if find_spec("dp_vislab._cuda") is not None:
            self.skipTest("This case applies to the CPU wheel")
        with self.assertRaisesRegex(RuntimeError, r"CUDA backend unavailable.*DP_VISLAB_ENABLE_CUDA=ON"):
            first_turn_map(16, 0.01, 1, backend="cuda")

    def test_batched_export_matches_progressive_samples(self):
        """Keep exact first-flip samples after several device-only dispatches."""
        try:
            from dp_vislab._cuda import MapProgress, MapProgress32
        except ImportError:
            self.skipTest("The optional CUDA extension is not installed")
        try:
            progress = MapProgress(96, 0, 96, 0.01)
        except RuntimeError as error:
            if "CUDA state allocation failed" in str(error):
                self.skipTest(str(error))
            raise

        for precision, map_type in (("float64", MapProgress), ("float32", MapProgress32)):
            with self.subTest(precision=precision):
                progressive = progress if precision == "float64" else map_type(96, 0, 96, 0.01)
                progressive.advance(0)
                progressive.advance(400)
                expected = progressive.advance(600)
                batched = map_type(96, 0, 96, 0.01)
                np.testing.assert_array_equal(batched.advance_batched(1000, 71), expected)
                metadata = map_metadata(96, 0.01, 1000, precision=precision)
                rows = [samples for _, samples in iter_row_samples(metadata, "cuda")]
                np.testing.assert_array_equal(np.concatenate(rows), expected)
                self.assertEqual(expected[88, 94], 31)

                model = (Rod(1.5, 0.25, 1.2, 0.5), Rod(0.75, 0.5, 0.8, 1))
                options = {"precision": precision, "model": model}
                metadata = map_metadata(32, 0.01, 100, **options)
                custom = np.concatenate([samples for _, samples in iter_row_samples(metadata, "cuda")])
                _, cpu = list(iter_turn_frames(metadata))[-1]
                np.testing.assert_array_equal(custom, cpu)

                previous = np.full((32, 32), -1, dtype=np.int32)
                for step, samples in iter_turn_frames(metadata, "cuda"):
                    reported = previous >= 0
                    np.testing.assert_array_equal(samples[reported], previous[reported])
                    self.assertLessEqual(int(samples.max()), step)
                    previous = samples.copy()
                self.assertEqual(step, metadata["steps"])
                np.testing.assert_array_equal(previous, custom)


class FirstFlipTileTests(unittest.TestCase):
    def test_tiled_export_rejects_unsupported_grid_sizes(self):
        """Reject grids that cannot form complete tile levels without creating a folder."""
        with TemporaryDirectory() as work:
            output = Path(work) / "tiles"
            for size in (128, 384):
                with self.subTest(size=size):
                    with self.assertRaisesRegex(ValueError, "power-of-two size of at least 256"):
                        export_tiles(size, 0.01, 1, "cpu", output, lambda *_: None)
                    self.assertFalse(output.exists())

    def test_tiled_export_preserves_an_existing_directory(self):
        """A second export to the same folder leaves the existing map untouched."""
        with TemporaryDirectory() as work:
            output = Path(work) / "tiles"
            output.mkdir()
            manifest = output / "manifest.json"
            manifest.write_bytes(b'{"size": 256}\n')
            with self.assertRaisesRegex(FileExistsError, "Tile directory already exists"):
                export_tiles(256, 0.01, 1, "cpu", output, lambda *_: None)
            self.assertEqual(manifest.read_bytes(), b'{"size": 256}\n')
            self.assertEqual(list(output.iterdir()), [manifest])

    def test_tile_levels_preserve_sample_coordinates(self):
        """Keep exact cell indices at full size and representative cells in the overview."""
        samples = np.zeros((512, 512), dtype=np.int32)
        samples[1, 1] = 15
        samples[257, 259] = 123
        with TemporaryDirectory() as work:
            output = Path(work) / "tiles"
            with patch("dp_vislab.tiles.iter_row_samples", return_value=[(0, samples)]):
                export_tiles(512, 0.01, 7000, "cpu", output, lambda *_: None, model=UNIFORM_RODS)

            manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual((manifest["size"], manifest["steps"]), (512, 7000))
            self.assertEqual((manifest["version"], manifest["flip_criterion"]), (3, "upright-crossing"))
            self.assertEqual((manifest["precision"], manifest["sample_bytes"]), ("float64", 2))
            self.assertEqual(model_from_metadata(manifest), UNIFORM_RODS)

            def read_tile(level, row, col):
                data = gzip.decompress((output / str(level) / f"{row}-{col}.bin.gz").read_bytes())
                return np.frombuffer(data, dtype="<u2").reshape(256, 256)

            overview = read_tile(256, 0, 0)
            full = read_tile(512, 1, 1)
            self.assertEqual(overview[0, 0], 15)
            self.assertEqual(overview[128, 129], 123)
            self.assertEqual(full[1, 3], 123)
            self.assertEqual(full[1, 4], 0)


    def test_fine_step_export_preserves_indices_above_uint16(self):
        """Keep a late flip in a 70-second run with 0.001-second steps."""
        samples = np.zeros((256, 256), dtype=np.int32)
        samples[0, 0] = 69999
        with TemporaryDirectory() as work:
            output = Path(work) / "tiles"
            with patch("dp_vislab.tiles.iter_row_samples", return_value=[(0, samples)]):
                export_tiles(256, 0.001, 70000, "cpu", output, lambda *_: None, precision="float32")
            manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual((manifest["precision"], manifest["sample_bytes"]), ("float32", 4))
            data = gzip.decompress((output / "256" / "0-0.bin.gz").read_bytes())
            self.assertEqual(len(data), 256 * 256 * 4)
            self.assertEqual(np.frombuffer(data, dtype="<u4")[0], 69999)


class MapCommandTests(unittest.TestCase):
    def test_json_export_uses_selected_model_precision_and_duration(self):
        """The map command forwards its settings and writes the resulting grid as JSON."""
        with TemporaryDirectory() as work:
            output = Path(work) / "results" / "map.json"
            args = [
                "dp-vislab", "map", "--size", "16", "--dt", "0.01", "--seconds", "0.404",
                "--model", "uniform-rods", "--precision", "float32", "--output", str(output),
            ]
            with patch("sys.argv", args), redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                main()
            actual = json.loads(output.read_text(encoding="utf-8"))

        expected = first_turn_map(16, 0.01, 40, precision="float32", model=UNIFORM_RODS)
        self.assertEqual(actual, expected)

    def test_tiled_export_preserves_the_custom_model_and_flip_samples(self):
        """Open the manifest and native tile written by the public map command."""
        model = (Rod(1.5, 0.25, 1.2, 0.5), Rod(0.75, 0.5, 0.8, 1))
        with TemporaryDirectory() as work:
            output = Path(work) / "tiles"
            args = [
                "dp-vislab", "map", "--size", "256", "--dt", "0.1", "--steps", "4",
                "--model", "custom", "--rod1", *map(str, model[0]), "--rod2", *map(str, model[1]),
                "--precision", "float32", "--tiles", str(output),
            ]
            with patch("sys.argv", args), redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                main()
            manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            data = gzip.decompress((output / "256" / "0-0.bin.gz").read_bytes())

        self.assertEqual(model_from_metadata(manifest), model)
        self.assertEqual((manifest["size"], manifest["dt_s"], manifest["steps"]), (256, 0.1, 4))
        self.assertEqual((manifest["precision"], manifest["sample_bytes"]), ("float32", 2))
        metadata = map_metadata(256, 0.1, 4, precision="float32", model=model)
        _, samples = list(iter_turn_frames(metadata))[-1]
        np.testing.assert_array_equal(
            np.frombuffer(data, dtype="<u2").reshape(256, 256), np.maximum(samples, 0),
        )

    def test_invalid_map_options_leave_no_export(self):
        """Explain invalid options before creating a JSON file or a tile directory."""
        cases = (
            ("--output", ("--model", "custom", "--rod1", "1", "0", "1", "1"), "custom requires both"),
            ("--output", ("--rod2", "1", "0", "1", "1"), "require --model custom"),
            ("--output", ("--seconds", "nan"), "Duration and time step must be finite and positive"),
            ("--output", ("--seconds", "1", "--dt", "0"), "Duration and time step must be finite and positive"),
            ("--tiles", ("--show",), "--show expects JSON output"),
        )
        with TemporaryDirectory() as work:
            output = Path(work) / "map"
            for output_flag, options, message in cases:
                with (
                    self.subTest(options=options),
                    patch("sys.argv", ["dp-vislab", "map", *options, output_flag, str(output)]),
                    redirect_stderr(StringIO()) as stderr,
                ):
                    with self.assertRaises(SystemExit) as error:
                        main()
                    self.assertEqual(error.exception.code, 2)
                    self.assertIn(message, stderr.getvalue())
                    self.assertFalse(output.exists())

    def test_failed_json_write_preserves_the_previous_map(self):
        """A partial serialization must neither replace an existing map nor leave a temp file."""
        def partial_write(result, stream, **options):
            stream.write('{"first_flip_s": [')
            raise OSError("simulated write failure")

        with TemporaryDirectory() as work:
            output = Path(work) / "map.json"
            original = b'{"first_flip_s": [[null]]}\n'
            output.write_bytes(original)
            args = ["dp-vislab", "map", "--size", "4", "--steps", "1", "--output", str(output)]
            with (
                patch("sys.argv", args),
                patch("dp_vislab.cli.json.dump", side_effect=partial_write),
                redirect_stderr(StringIO()) as stderr,
            ):
                with self.assertRaises(SystemExit) as error:
                    main()
            self.assertEqual(error.exception.code, 2)
            self.assertIn("simulated write failure", stderr.getvalue())
            self.assertEqual(output.read_bytes(), original)
            self.assertEqual(list(Path(work).iterdir()), [output])


class MapPlaybackTests(unittest.TestCase):
    def test_clicked_pendulum_changes_color_at_first_flip_and_keeps_moving(self):
        """Click a real map cell and advance playback without a GUI or a wall-clock wait."""
        import matplotlib

        matplotlib.use("Agg")
        from matplotlib import pyplot as plt
        from matplotlib.backend_bases import MouseButton, MouseEvent, TimerBase
        from matplotlib.backends.backend_agg import FigureCanvasAgg

        model = (Rod(1.5, 0.25, 1.2, 0.5), Rod(0.75, 0.5, 0.8, 1))
        dt, steps = 0.01, 100
        result = first_turn_map(16, dt, steps, model=model)
        row, col = 15, 14
        theta1, theta2 = result["theta1_rad"][col], result["theta2_rad"][row]
        flip = result["first_flip_s"][row][col]
        self.assertIsNotNone(flip)
        self.assertLess(flip, dt * steps)

        timer = Mock(spec=TimerBase)
        with (
            patch.object(FigureCanvasAgg, "new_timer", return_value=timer),
            patch.object(plt, "show"),
            patch("dp_vislab.plotting.monotonic", return_value=0.0) as clock,
        ):
            show_first_turn_map(result)
            fig = plt.gcf()
            self.addCleanup(plt.close, fig)
            map_ax, pendulum_ax = fig.axes[:2]
            fig.canvas.draw()
            x, y = map_ax.transData.transform((theta1, theta2))
            right_click = MouseEvent("button_press_event", fig.canvas, x, y, button=MouseButton.RIGHT)
            fig.canvas.callbacks.process(right_click.name, right_click)
            map_ax.set_xlim(-4.0, 4.0)
            outside_x, outside_y = map_ax.transData.transform((3.5, 0.0))
            outside = MouseEvent("button_press_event", fig.canvas, outside_x, outside_y, button=MouseButton.LEFT)
            fig.canvas.callbacks.process(outside.name, outside)
            timer.start.assert_not_called()

            map_ax.set_xlim(-np.pi, np.pi)
            fig.canvas.draw()
            x, y = map_ax.transData.transform((theta1, theta2))
            click = MouseEvent("button_press_event", fig.canvas, x, y, button=MouseButton.LEFT)
            fig.canvas.callbacks.process(click.name, click)
            timer.start.assert_called_once()

            draw_frame = timer.add_callback.call_args.args[0]
            rods = pendulum_ax.lines[0]
            before_flip = rods.get_color()
            clock.return_value = flip - dt / 2
            draw_frame()
            self.assertEqual(rods.get_color(), before_flip)

            clock.return_value = flip
            draw_frame()
            after_flip = rods.get_color()
            self.assertNotEqual(after_flip, before_flip)
            flip_positions = rods.get_xydata().copy()
            timer.stop.reset_mock()

            clock.return_value = dt * steps
            draw_frame()
            self.assertEqual(rods.get_color(), after_flip)
            self.assertFalse(np.allclose(rods.get_xydata(), flip_positions))
            timer.stop.assert_called_once()

        _, states = simulate((theta1, theta2, 0.0, 0.0), dt, steps, model=model)
        angles = states[-1, :2]
        lengths = np.array([rod.length for rod in model])
        segments = lengths[:, None] * np.column_stack((np.sin(angles), -np.cos(angles)))
        expected = np.vstack(((0.0, 0.0), segments.cumsum(axis=0)))
        np.testing.assert_allclose(rods.get_xydata(), expected, atol=1e-12)


class ProgressiveMapTests(unittest.TestCase):
    def _drive_plot(self, on_show):
        """Drive only the GUI timer manually and let the real worker compute each frame."""
        import matplotlib

        matplotlib.use("Agg")
        from matplotlib import pyplot as plt
        from matplotlib.backend_bases import TimerBase
        from matplotlib.backends.backend_agg import FigureCanvasAgg

        executor = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(executor.shutdown)
        submit = executor.submit
        submitted = []
        playback, progress = Mock(spec=TimerBase), Mock(spec=TimerBase)

        def remember_future(function, *args):
            future = submit(function, *args)
            submitted.append(future)
            return future

        def tick(*, wait_for_frame=True):
            if wait_for_frame:
                ready, _ = wait([submitted[-1]], timeout=5)
                self.assertTrue(ready, "The map worker did not produce its next frame")
            progress.add_callback.call_args.args[0]()

        def show(*, block):
            fig = plt.gcf()
            self.addCleanup(plt.close, fig)
            on_show(fig, tick, playback)

        self.enterContext(patch.object(executor, "submit", side_effect=remember_future))
        self.enterContext(patch("dp_vislab.plotting.ThreadPoolExecutor", return_value=executor))
        self.enterContext(patch.object(FigureCanvasAgg, "new_timer", side_effect=[playback, progress]))
        self.enterContext(patch.object(plt, "show", side_effect=show))

    def test_progress_timer_does_not_wait_for_an_unfinished_frame(self):
        """Keep the plot responsive while the worker is still calculating a frame."""
        release_frame = Event()
        metadata = map_metadata(4, 0.01, 1)
        completed = Mock()

        def frames():
            if not release_frame.wait(timeout=5):
                raise TimeoutError("The progress timer waited for the map worker")
            yield 1, np.full((4, 4), -1, dtype=np.int32)

        def on_show(fig, tick, _playback):
            try:
                tick(wait_for_frame=False)
                completed.assert_not_called()
                self.assertTrue(np.ma.getmaskarray(fig.axes[0].images[0].get_array()).all())
            finally:
                release_frame.set()
            tick()

        self._drive_plot(on_show)
        show_first_turn_map(metadata, frames=frames(), on_complete=completed)
        completed.assert_called_once_with({**metadata, "first_flip_s": [[None] * 4 for _ in range(4)]})

    def test_show_exports_only_the_completed_progressive_map(self):
        """Pending cells cannot play, then the last frame saves the same map as a batch export."""
        from matplotlib.backend_bases import MouseButton, MouseEvent

        with TemporaryDirectory() as work:
            output = Path(work) / "map.json"
            size, dt, steps = 16, 0.1, 4

            def on_show(fig, tick, playback):
                map_ax = fig.axes[0]
                image = map_ax.images[0]
                self.assertTrue(np.ma.getmaskarray(image.get_array()).all())
                tick()
                self.assertTrue(np.ma.getmaskarray(image.get_array())[size // 2, size // 2])
                self.assertFalse(output.exists())
                x, y = map_ax.transData.transform((0.0, 0.0))
                click = MouseEvent("button_press_event", fig.canvas, x, y, button=MouseButton.LEFT)
                fig.canvas.callbacks.process(click.name, click)
                playback.start.assert_not_called()

                for _ in range(steps - 1):
                    tick()
                self.assertFalse(np.ma.getmaskarray(image.get_array()).any())
                self.assertEqual(image.get_array()[size // 2, size // 2], -1)

            self._drive_plot(on_show)
            args = [
                "dp-vislab", "map", "--show", "--size", str(size), "--dt", str(dt), "--steps", str(steps),
                "--model", "uniform-rods", "--precision", "float32", "--output", str(output),
            ]
            with patch("sys.argv", args), redirect_stdout(StringIO()):
                main()
            actual = json.loads(output.read_text(encoding="utf-8"))

        expected = first_turn_map(size, dt, steps, precision="float32", model=UNIFORM_RODS)
        self.assertEqual(actual, expected)

    def test_closing_progressive_view_preserves_the_previous_export(self):
        """Closing the plot before the final frame leaves the previous JSON export intact."""
        def close_after_first_frame(_fig, tick, _playback):
            tick()

        self._drive_plot(close_after_first_frame)
        with TemporaryDirectory() as work:
            output = Path(work) / "map.json"
            original = b'{"first_flip_s": [[null]]}\n'
            output.write_bytes(original)
            args = ["dp-vislab", "map", "--show", "--size", "16", "--steps", "4", "--output", str(output)]
            with patch("sys.argv", args), redirect_stdout(StringIO()):
                main()
            self.assertEqual(output.read_bytes(), original)

    def test_progressive_worker_error_reaches_the_cli_without_saving(self):
        """An invalid physical model reported by the worker cannot produce an export."""
        def show_worker_error(_fig, tick, _playback):
            tick()

        self._drive_plot(show_worker_error)
        with TemporaryDirectory() as work:
            output = Path(work) / "map.json"
            args = [
                "dp-vislab", "map", "--show", "--size", "16", "--steps", "4", "--model", "custom",
                "--rod1", "1", "0", "1", "1", "--rod2", "1", "0", "1", "0", "--output", str(output),
            ]
            with patch("sys.argv", args), redirect_stderr(StringIO()) as stderr:
                with self.assertRaises(SystemExit) as error:
                    main()
            self.assertEqual(error.exception.code, 2)
            self.assertIn("inertia matrix", stderr.getvalue())
            self.assertFalse(output.exists())
