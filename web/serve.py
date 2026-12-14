"""Serve the local browser demo and its CPU simulation."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from dp_vislab import simulate


def main():
    web = Path(__file__).resolve().parent
    map_file = web.parent / "build" / "first-turn-map.json"
    if not map_file.is_file():
        raise SystemExit("Run dp-vislab map --output build/first-turn-map.json first.")
    if not (web / "dist" / "index.html").is_file():
        raise SystemExit("Run npm --prefix web run build first.")

    map_data = json.loads(map_file.read_text(encoding="utf-8"))

    class DemoHandler(SimpleHTTPRequestHandler):
        def send_json(self, data):
            body = json.dumps(data, allow_nan=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            request = urlsplit(self.path)
            if request.path == "/api/map":
                self.send_json(map_data)
            elif request.path == "/api/trajectory":
                self.send_trajectory(parse_qs(request.query))
            else:
                super().do_GET()

        def send_trajectory(self, params):
            theta1, theta2 = map_data["theta1_rad"], map_data["theta2_rad"]
            try:
                row, col = int(params["row"][0]), int(params["col"][0])
            except (KeyError, ValueError):
                self.send_error(400, "Provide integer row and col")
                return

            if not (0 <= row < len(theta2) and 0 <= col < len(theta1)):
                self.send_error(400, "Cell is outside the map")
                return

            omega1, omega2 = map_data["initial_angular_velocities_rad_per_s"]
            times, states = simulate(
                (theta1[col], theta2[row], omega1, omega2),
                map_data["dt_s"],
                map_data["steps"],
            )
            self.send_json({"times": times.tolist(), "states": states.tolist()})

    handler = partial(DemoHandler, directory=str(web / "dist"))
    with ThreadingHTTPServer(("127.0.0.1", 8000), handler) as server:
        print("Open http://127.0.0.1:8000", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()