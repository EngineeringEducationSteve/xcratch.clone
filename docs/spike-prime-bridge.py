# Paste into a SPIKE Python project and download it to a free hub slot.
import time
import hub
import motor
from hub import port

PORTS = (port.A, port.B, port.C, port.D, port.E, port.F)
SIGNATURE = b"FSP1"
TIMEOUT_MS = 1200

tunnel = hub.config["module_tunnel"]
latest = None


def receive(data):
    global latest
    if len(data) == 10 and data[:4] == SIGNATURE and all(value <= 200 for value in data[4:]):
        latest = (time.ticks_ms(), tuple(value - 100 for value in data[4:]))


tunnel.callback(receive)
last_message = None
running = [0] * len(PORTS)

try:
    while True:
        message = latest
        now = time.ticks_ms()
        if message is not None:
            received_at, requested = message
            for i, output in enumerate(PORTS):
                speed = requested[i] if time.ticks_diff(now, received_at) < TIMEOUT_MS else 0
                if speed != running[i]:
                    try:
                        if speed:
                            motor.run(output, speed * 10)
                        else:
                            motor.stop(output)
                        running[i] = speed
                    except (OSError, ValueError):
                        # The port can be empty or connected to a sensor.
                        pass

            if message is not last_message:
                last_message = message
                try:
                    tunnel.send(SIGNATURE + b"\x01")
                except OSError:
                    pass
        time.sleep_ms(20)
finally:
    for i, output in enumerate(PORTS):
        if running[i]:
            try:
                motor.stop(output)
            except (OSError, ValueError):
                pass
